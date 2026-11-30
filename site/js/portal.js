// The owner portal: what the signed-in person owns and owes, and (for admins) every lot and the
// sign-up requests. All text from the sheet is inserted with textContent, never as HTML.
import { api, goToLogin, isSignedIn, signOut } from './auth.js';
import { showLotMap } from './lot-map.js';
import { propertyLinks, TAX_SEARCH_URL } from './property-links.js';
import { wireColumnTips } from './column-tips.js';

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const wholeDollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
/**
 * Whether owners see what they owe (the "You owe" box, the Balance column, charges and payments).
 * Off until the board settles who owes what; admins still see balances on the Admin tab.
 */
const SHOW_BALANCES = false;
/** Every lot, for the admin table (replaced after each approval). */
let adminLots = [];
let filterWired = false;
/** Every owner record with contact details, by owner ID (admins only). */
let ownerContacts = new Map();
/** The owner record open in the contact window. */
let openOwnerId = '';
/** The lot open in the address window, as the page loaded it (admins only). */
let openLot = null;
/** The board's email (from /api/me, so it never sits in the published HTML). */
let boardEmail = '';

/**
 * Loads the account and shows the right view.
 */
async function main() {
  if (!(await isSignedIn().catch(() => false))) {
    goToLogin();
    return;
  }
  wireColumnTips();
  document.getElementById('sign-out').addEventListener('click', async () => {
    await signOut();
    location.assign('/');
  });
  try {
    const previewId = new URLSearchParams(location.search).get('view-as');
    if (previewId) {
      showPreview(await api('/api/admin/view-as', { method: 'POST', body: { ownerId: previewId } }));
      return;
    }
    const me = await api('/api/me');
    document.getElementById('signed-in-as').textContent = `Signed in as ${me.email}`;
    boardEmail = me.boardEmail || '';
    document.querySelectorAll('a[data-board-email]').forEach(linkToBoard);
    if (me.kind === 'member') {
      showMember(me);
      if (me.allLots) {
        showAdmin(me.allLots);
        showTabs();
        wireOwnerDialog();
        await Promise.all([loadRequests(), loadOwners()]);
      }
    } else {
      showVisitor(me);
    }
  } catch (error) {
    document.getElementById('greeting').textContent = 'My account';
    showMessage(error.message);
  }
}

/**
 * Draws an owner's page for an admin, as that owner sees it, under a banner saying so. The
 * server leaves out the admin tools and switches the board form off; the request form a
 * visitor page would show is drawn but can't be sent. Sign out is hidden, since it would sign
 * the admin out.
 * @param {any} page the /api/admin/view-as answer: the owner's page plus `previewOf`
 */
function showPreview(page) {
  const who = page.previewOf;
  document.title = `${who.name}'s page (preview) · Sandstone Point`;
  document.getElementById('sign-out').hidden = true;
  document.getElementById('signed-in-as').textContent = who.email ? `Their sign-in: ${who.email}` : 'No email on file, so they can’t sign in yet';
  let note = `Preview: this is the page ${who.name} sees after signing in with ${who.email}. Nothing here can be sent or changed.`;
  if (!who.active && page.kind === 'visitor') {
    note = `Preview: ${who.name}'s record is Inactive, so signing in shows them the page for people not on the owner list. Nothing here can be sent.`;
  } else if (!who.active) {
    note = `Preview: ${who.name}'s record is Inactive, but ${who.email} is still on another active record, so signing in shows these lots. Nothing here can be sent or changed.`;
  } else if (!who.email) {
    note = `Preview: ${who.name} has no email on file, so they can’t sign in yet. This is the page they’ll see once one is added.`;
  }
  if (who.otherEmails?.length) {
    note += ` Signing in with ${who.otherEmails.join(' or ')} can show more lots if that email is also on another record.`;
  }
  const banner = document.getElementById('preview-banner');
  banner.textContent = `${note} `;
  // Sign-in lasts only for this browser tab, so the preview opens in the admin's own tab.
  banner.append(el('a', { href: '/portal.html#admin' }, 'Back to the admin page'));
  banner.hidden = false;
  boardEmail = page.boardEmail || '';
  document.querySelectorAll('a[data-board-email]').forEach(linkToBoard);
  if (page.kind === 'member') {
    showMember(page, true);
  } else {
    showVisitor(page, true);
  }
}

/**
 * Points an "Ask the board" link at an email to the board, with its `data-subject` as the subject.
 * Without the address the link stays plain text.
 * @param {HTMLAnchorElement} link
 */
function linkToBoard(link) {
  if (!boardEmail) {
    return;
  }
  const subject = link.dataset.subject;
  link.href = `mailto:${boardEmail}${subject ? `?subject=${encodeURIComponent(subject)}` : ''}`;
}

/**
 * Makes an "Ask the board" email link.
 * @param {string} text the link text
 * @param {string} subject the email's subject
 * @returns {HTMLAnchorElement}
 */
function boardLink(text, subject) {
  const link = el('a', { 'data-board-email': '', 'data-subject': subject }, text);
  linkToBoard(link);
  return link;
}

/**
 * Fills in the owner view.
 * @param {any} me the /api/me answer
 * @param {boolean} [preview] an admin's preview: forms show but can't be sent
 */
function showMember(me, preview = false) {
  document.getElementById('greeting').textContent = `Hello, ${me.name}`;
  const gate = document.getElementById('gate-code');
  if (me.gateCode) {
    gate.textContent = me.gateCode;
  } else {
    gate.replaceChildren(boardLink('Ask the board', 'Gate code'));
  }
  const owed = document.getElementById('total-owed');
  owed.textContent = me.totalOwed > 0 ? money.format(me.totalOwed) : me.totalOwed < 0 ? `${money.format(-me.totalOwed)} credit` : 'Nothing';
  owed.classList.toggle('ok', me.totalOwed <= 0);
  document.getElementById('lot-count').textContent = me.lots.length ? me.lots.map((lot) => lot.lot).join(', ') : 'None on record';
  const mapSlot = document.getElementById('lot-map');
  showLotMap(mapSlot, me.lots.map((lot) => lot.lot)).catch((error) => {
    mapSlot.replaceChildren(el('p', { class: 'muted' }, error.message));
  });
  fillMyLots(me.lots, null);
  loadLotShapes().then((shapes) => fillMyLots(me.lots, shapes));
  if (SHOW_BALANCES) {
    document.querySelectorAll('#member [data-balance]').forEach((part) => {
      part.hidden = false;
    });
  }
  fillRows(
    'ledger',
    me.ledger.map((entry) => [
      entry.date,
      entry.lot,
      entry.description,
      num(entry.charge ? money.format(entry.charge) : ''),
      num(entry.payment ? money.format(entry.payment) : ''),
      entry.method,
    ]),
  );
  document.getElementById('ledger-empty').hidden = me.ledger.length > 0;
  document.getElementById('ledger-wrap').hidden = me.ledger.length === 0;
  if (me.canMessageBoard && preview) {
    // An admin's preview: the owner would see this form, so show it, but it can't be sent.
    document.getElementById('board-reply-to').textContent = me.email;
    for (const field of document.getElementById('board-form').elements) {
      field.disabled = true;
    }
    document.getElementById('board-message').hidden = false;
  } else if (me.canMessageBoard) {
    wireBoardForm(me.email);
  }
  document.getElementById('member').hidden = false;
}

/**
 * Fills the "Your lots" table. It is drawn once straight away and again when the lot shapes
 * arrive, so the Zillow links can frame each lot.
 * @param {any[]} lots the member's lots from /api/me
 * @param {{lots: Record<string, [number, number][]>, aerial: any} | null} shapes the traced lots, or null
 */
function fillMyLots(lots, shapes) {
  fillRows(
    'my-lots',
    lots.map((lot) => {
      const row = [lot.lot, lot.status || '—', lot.owners.join(', ') || '—', lot.taxNames.join('; ') || '—', num(money.format(lot.annualDues))];
      if (SHOW_BALANCES) {
        row.push(num(money.format(lot.balance)));
      }
      row.push(num(lot.assessedValue > 0 ? wholeDollars.format(lot.assessedValue) : '—'), lookUpLinks(lot, shapes));
      return row;
    }),
  );
}

/**
 * Loads the traced lot shapes (the same file the lot map uses, so the browser fetches it once).
 * @returns {Promise<{lots: Record<string, [number, number][]>, aerial: any} | null>} null when it can't be read
 */
async function loadLotShapes() {
  try {
    const response = await fetch('/data/lot-map.json');
    const map = response.ok ? await response.json() : null;
    return map && map.lots && map.aerial ? map : null;
  } catch {
    return null;
  }
}

/**
 * Builds a lot's "Look it up" cell: Zillow, Realtor.com and the county tax bill, each opening in
 * a new tab, with the tax map number to search by.
 * @param {{lot: string, street: string, houseNumber: string, taxMap: string}} lot
 * @param {{lots: Record<string, [number, number][]>, aerial: any} | null} shapes the traced lots, or null
 * @returns {Node}
 */
function lookUpLinks(lot, shapes) {
  const shape = shapes && Object.hasOwn(shapes.lots, lot.lot) ? shapes.lots[lot.lot] : undefined;
  const links = propertyLinks(lot, shape, shapes?.aerial);
  if (links.length === 0) {
    return document.createTextNode('—');
  }
  const cell = el('span', { class: 'look-up' });
  links.forEach((link, index) => {
    if (index > 0) {
      cell.append(' · ');
    }
    const anchor = el('a', { href: link.href, title: link.title, target: '_blank', rel: 'noopener noreferrer' }, link.label);
    if (link.mapNumber) {
      anchor.addEventListener('click', (event) => {
        event.preventDefault();
        showTaxHelp(link.mapNumber);
      });
    }
    cell.append(anchor);
  });
  if (lot.taxMap) {
    cell.append(el('small', { class: 'muted' }, `Map ${lot.taxMap}`));
  }
  return cell;
}

/**
 * The county's tax site can't open a bill from a link, so the "Tax bill" link copies the lot's
 * map number and explains where to paste it. If the browser refuses the copy, the number is
 * still shown, selected on click, to copy by hand.
 * @param {string} mapNumber the lot's tax map number
 */
async function showTaxHelp(mapNumber) {
  const dialog = document.getElementById('tax-dialog');
  if (!dialog.dataset.wired) {
    dialog.dataset.wired = 'yes';
    dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
    document.getElementById('tax-open').addEventListener('click', () => {
      window.open(TAX_SEARCH_URL, '_blank', 'noopener');
      dialog.close();
    });
  }
  document.getElementById('tax-map').textContent = mapNumber;
  // Wrapped so a browser without the clipboard API (or a refusal) lands in the same fallback.
  const copied = await Promise.resolve()
    .then(() => navigator.clipboard.writeText(mapNumber))
    .then(
    () => true,
    () => false,
  );
  document.getElementById('tax-copied').textContent = copied ? 'Your map number is copied:' : 'Copy your map number:';
  dialog.showModal();
}

/**
 * Shows the "Message the board" form and sends it through the API.
 * @param {string} email the owner's email, which the board replies to
 */
function wireBoardForm(email) {
  document.getElementById('board-reply-to').textContent = email;
  document.getElementById('board-form').addEventListener('submit', sendBoardMessage);
  document.getElementById('board-message').hidden = false;
}

/**
 * Sends the board form, then clears it and says so (or shows why it couldn't be sent).
 * @param {SubmitEvent} event the form's submit event
 */
async function sendBoardMessage(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type=submit]');
  const status = document.getElementById('board-status');
  const fields = form.elements;
  button.disabled = true;
  status.hidden = true;
  try {
    await api('/api/messages', { method: 'POST', body: { subject: fields.namedItem('subject').value, message: fields.namedItem('message').value } });
    form.reset();
    status.className = 'sent';
    status.textContent = 'Sent. The board will reply by email.';
  } catch (error) {
    status.className = 'failed';
    status.textContent = error.message;
  } finally {
    status.hidden = false;
    button.disabled = false;
  }
}

/**
 * Fills in the admin table of every lot, with a filter box.
 * @param {any[]} lots every lot
 */
function showAdmin(lots) {
  adminLots = lots;
  if (!filterWired) {
    document.getElementById('lot-filter').addEventListener('input', renderAllLots);
    filterWired = true;
  }
  renderAllLots();
  const total = lots.reduce((sum, lot) => sum + Math.max(lot.balance, 0), 0);
  document.getElementById('all-total').textContent = `${lots.length} lots · ${money.format(total)} owed in total`;
}

/**
 * Shows admins the Owner / Admin tabs, starting on the Owner page so it looks the same as every
 * other owner's. The admin tools stay out of sight until the Admin tab is picked.
 */
function showTabs() {
  const tabs = document.getElementById('view-tabs');
  for (const tab of tabs.querySelectorAll('[role="tab"]')) {
    tab.addEventListener('click', () => selectTab(tab.dataset.view));
  }
  tabs.hidden = false;
  // "#admin" (the preview's way back) reopens the Admin tab; otherwise start on the owner page.
  selectTab(location.hash === '#admin' ? 'admin' : 'member');
}

/**
 * Shows one view (the owner page or the admin tools) and marks its tab as picked.
 * @param {string} view the id of the section to show: "member" or "admin"
 */
function selectTab(view) {
  for (const tab of document.querySelectorAll('#view-tabs [role="tab"]')) {
    const picked = tab.dataset.view === view;
    tab.setAttribute('aria-selected', String(picked));
    document.getElementById(tab.dataset.view).hidden = !picked;
  }
}

/**
 * Draws the all-lots table, keeping only rows that match the filter box (lot number or owner name).
 */
function renderAllLots() {
  const query = document.getElementById('lot-filter').value.trim().toLowerCase();
  const shown = adminLots.filter(
    (lot) => !query || lot.lot === query || [...lot.owners, ...lot.taxNames, addressOf(lot)].join(' ').toLowerCase().includes(query),
  );
  fillRows(
    'all-lots',
    shown.map((lot) => [
      lot.lot,
      addressButton(lot),
      ownerLinks(lot.people, 'name'),
      ownerLinks(lot.people, 'taxName'),
      statusButton(lot),
      num(money.format(lot.balance)),
      lot.gateCodes.join(', ') || '—',
      lot.hasLogin ? 'Yes' : 'No',
    ]),
  );
}

/**
 * A lot's address as one line, e.g. "143 Sunset Cove Trail".
 * @param {{houseNumber: string, street: string}} lot
 * @returns {string} the address, or "" when neither part is known
 */
function addressOf(lot) {
  return [lot.houseNumber, lot.street].filter((part) => part).join(' ');
}

/**
 * The admin table's address cell: the address as a button that opens the address window, or
 * "Add house number" when the lot has only a street (or "Add address" with neither).
 * @param {any} lot the admin row
 * @returns {Node}
 */
function addressButton(lot) {
  const box = document.createDocumentFragment();
  if (lot.houseNumber) {
    box.append(addressLink(lot, addressOf(lot)));
  } else {
    if (lot.street) {
      box.append(el('span', {}, lot.street));
    }
    box.append(addressLink(lot, lot.street ? 'Add house number' : 'Add address'));
  }
  return box;
}

/**
 * One button that opens the lot window for a lot.
 * @param {any} lot the admin row
 * @param {string} label the button text
 * @param {'status'|'houseNumber'|'street'} focus the field to start in
 * @returns {HTMLButtonElement}
 */
function addressLink(lot, label, focus = lot.street ? 'houseNumber' : 'street') {
  const button = el('button', { type: 'button', class: 'link', title: `Edit lot ${lot.lot}` }, label);
  button.addEventListener('click', () => openLotDetails(lot.lot, focus));
  return button;
}

/**
 * The admin table's status cell: the status as a button that opens the lot window.
 * @param {any} lot the admin row
 * @returns {HTMLButtonElement}
 */
function statusButton(lot) {
  return addressLink(lot, lot.status || 'Set status', 'status');
}

/**
 * Opens the lot window (status and address), filled with what the sheet has.
 * @param {string} lotNumber the lot
 * @param {'status'|'houseNumber'|'street'} focus the field to start in
 */
function openLotDetails(lotNumber, focus) {
  const dialog = document.getElementById('lot-dialog');
  const form = document.getElementById('lot-form');
  if (!dialog.dataset.wired) {
    dialog.dataset.wired = 'yes';
    dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
    form.addEventListener('submit', saveLotDetails);
  }
  openLot = adminLots.find((lot) => lot.lot === lotNumber);
  if (!openLot) {
    showMessage('That lot is no longer in the sheet. Refresh the page.');
    return;
  }
  document.getElementById('lot-title').textContent = `Lot ${openLot.lot}`;
  document.getElementById('lot-message').hidden = true;
  const status = form.elements.namedItem('status');
  status.querySelectorAll('[data-typed]').forEach((option) => option.remove());
  // "Not set" is offered only while the lot has no status; once set, a lot is always one of the three.
  status.querySelector('[data-unset]').hidden = Boolean(openLot.status);
  status.value = openLot.status;
  if (status.value !== openLot.status) {
    // A word typed into the sheet by hand that isn't one of the three: show it so a save keeps it.
    status.append(el('option', { 'data-typed': '' }, openLot.status));
    status.value = openLot.status;
  }
  form.elements.namedItem('houseNumber').value = openLot.houseNumber;
  form.elements.namedItem('street').value = openLot.street;
  dialog.showModal();
  form.elements.namedItem(focus).focus();
}

/**
 * Saves the lot window to the sheet, then redraws both lot tables (the admin's own lots
 * may be among them) and closes the window.
 * @param {SubmitEvent} event the form's submit
 */
async function saveLotDetails(event) {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('button[type=submit]');
  const note = document.getElementById('lot-message');
  button.disabled = true;
  try {
    await api('/api/admin/lots/update', {
      method: 'POST',
      body: {
        lot: openLot.lot,
        status: form.elements.namedItem('status').value,
        houseNumber: form.elements.namedItem('houseNumber').value,
        street: form.elements.namedItem('street').value,
        // What this page showed, so the server can refuse if the sheet changed since.
        previous: { status: openLot.status, houseNumber: openLot.houseNumber, street: openLot.street },
      },
    });
    const me = await api('/api/me');
    showAdmin(me.allLots);
    fillMyLots(me.lots, await loadLotShapes());
    document.getElementById('lot-dialog').close();
    showMessage(`Saved lot ${openLot.lot}.`, 'info');
  } catch (error) {
    note.textContent = error.message;
    note.className = 'message error';
    note.hidden = false;
  } finally {
    button.disabled = false;
  }
}

/**
 * Builds a table cell's worth of name links, one per owner record, that open the contact window.
 * A name shared by two records (one tax name for a couple) is shown once.
 * @param {Array<{id: string, name: string, taxName: string}>} people the lot's owner records
 * @param {'name'|'taxName'} key which name to show
 * @returns {Node} the links, or a dash when there are none
 */
function ownerLinks(people, key) {
  const seen = new Set();
  const box = document.createDocumentFragment();
  for (const person of people) {
    const label = person[key];
    if (!label || seen.has(label)) {
      continue;
    }
    seen.add(label);
    const link = el('button', { type: 'button', class: 'link', title: 'Contact details' }, label);
    link.addEventListener('click', () => openOwner(person.id));
    box.append(link);
  }
  return box.childNodes.length ? box : document.createTextNode('—');
}

/**
 * Loads every owner record's contact details for the contact window.
 */
async function loadOwners() {
  const { owners } = await api('/api/admin/owners');
  ownerContacts = new Map(owners.map((owner) => [owner.id, owner]));
}

/**
 * Wires the contact window's buttons and form once.
 */
function wireOwnerDialog() {
  const dialog = document.getElementById('owner-dialog');
  for (const button of dialog.querySelectorAll('[data-close]')) {
    button.addEventListener('click', () => dialog.close());
  }
  document.getElementById('owner-edit').addEventListener('click', showOwnerForm);
  document.getElementById('owner-form').addEventListener('submit', saveOwner);
}

/**
 * Opens the contact window for one owner record: the details when there are any, otherwise
 * straight to the form so they can be filled in.
 * @param {string} id the owner ID
 */
async function openOwner(id) {
  if (!ownerContacts.has(id)) {
    // Not loaded yet, or the first load failed: try once more and say why if it fails again.
    try {
      await loadOwners();
    } catch (error) {
      showMessage(`Couldn't load the owner records: ${error.message}`);
      return;
    }
  }
  const owner = ownerContacts.get(id);
  if (!owner) {
    showMessage('That owner record is no longer in the sheet. Refresh the page.');
    return;
  }
  openOwnerId = id;
  document.getElementById('owner-title').textContent = owner.name || owner.taxName || owner.id;
  document.getElementById('owner-preview').href = `/portal.html?view-as=${encodeURIComponent(id)}`;
  const facts = [
    owner.name && owner.taxName ? `Tax record: ${owner.taxName}` : '',
    owner.lots.length ? `Lot ${owner.lots.join(', ')}` : 'No lots',
    owner.role === 'Admin' ? 'Board admin' : '',
    owner.active ? '' : 'Inactive (no longer an owner)',
  ];
  document.getElementById('owner-summary').textContent = facts.filter((fact) => fact).join(' · ');
  document.getElementById('owner-message').hidden = true;
  const hasAny = owner.emails.length > 0 || owner.phone || owner.mailingAddress;
  if (hasAny) {
    showOwnerView(owner);
  } else {
    showOwnerForm();
  }
  document.getElementById('owner-dialog').showModal();
}

/**
 * Shows an owner's details, with email and phone as links that start an email or a call.
 * @param {any} owner the owner record
 */
function showOwnerView(owner) {
  const details = document.getElementById('owner-details');
  details.replaceChildren();
  const emails = document.createDocumentFragment();
  owner.emails.forEach((email, index) => {
    emails.append(index ? ', ' : '', el('a', { href: `mailto:${encodeURIComponent(email)}` }, email));
  });
  const phone = owner.phone ? el('a', { href: `tel:${owner.phone.replace(/[^\d+]/g, '')}` }, owner.phone) : '—';
  for (const [label, value] of [
    ['Email', owner.emails.length ? emails : '—'],
    ['Phone', phone],
    ['Mailing address', owner.mailingAddress || '—'],
  ]) {
    const dd = el('dd');
    dd.append(value);
    details.append(el('dt', {}, label), dd);
  }
  document.getElementById('owner-form').hidden = true;
  document.getElementById('owner-view').hidden = false;
}

/**
 * Switches the contact window to the form, filled with what is on record.
 */
function showOwnerForm() {
  const owner = ownerContacts.get(openOwnerId);
  const form = document.getElementById('owner-form');
  const fields = form.elements;
  fields.namedItem('emails').value = owner.emails.join(', ');
  fields.namedItem('phone').value = owner.phone;
  fields.namedItem('mailingAddress').value = owner.mailingAddress;
  // An admin's email decides who is an admin, and an Inactive record's would gain a login the
  // day it's set back to Active, so both are only changed in the sheet itself.
  const isAdmin = owner.role === 'Admin';
  const emailLocked = isAdmin || !owner.active;
  fields.namedItem('emails').readOnly = emailLocked;
  let note = 'Each email here can sign in and see this owner’s lots and gate code. Separate several with commas.';
  if (isAdmin) {
    note = 'Board admin emails can only be changed in the sheet itself.';
  } else if (!owner.active) {
    note = 'This record is Inactive, so its emails can only be changed in the sheet itself.';
  }
  document.getElementById('owner-email-note').textContent = note;
  document.getElementById('owner-view').hidden = true;
  form.hidden = false;
  fields.namedItem(emailLocked ? 'phone' : 'emails').focus();
}

/**
 * Saves the contact form to the sheet, then refreshes the owner records and the lot table
 * (a new email changes the Login column).
 * @param {SubmitEvent} event the form's submit
 */
async function saveOwner(event) {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('button[type=submit]');
  const fields = form.elements;
  const loaded = ownerContacts.get(openOwnerId);
  button.disabled = true;
  try {
    await api('/api/admin/owners/contact', {
      method: 'POST',
      body: {
        ownerId: openOwnerId,
        emails: fields.namedItem('emails').value,
        phone: fields.namedItem('phone').value,
        mailingAddress: fields.namedItem('mailingAddress').value,
        // What this page showed, so the server can refuse if the sheet changed since.
        previous: { emails: loaded.emails, phone: loaded.phone, mailingAddress: loaded.mailingAddress },
      },
    });
    const [me] = await Promise.all([api('/api/me'), loadOwners()]);
    showAdmin(me.allLots);
    showOwnerView(ownerContacts.get(openOwnerId));
    const note = document.getElementById('owner-message');
    note.textContent = 'Saved to the owner records.';
    note.className = 'message info';
    note.hidden = false;
  } catch (error) {
    const note = document.getElementById('owner-message');
    note.textContent = error.message;
    note.className = 'message error';
    note.hidden = false;
    // If the sheet changed underneath us, reopening the name should show the latest.
    loadOwners().catch(() => {});
  } finally {
    button.disabled = false;
  }
}

/**
 * Loads and shows pending sign-up requests, each with an owner picker and Approve / Reject.
 */
async function loadRequests() {
  const { requests, owners } = await api('/api/admin/requests');
  const list = document.getElementById('requests');
  list.replaceChildren();
  document.getElementById('requests-empty').hidden = requests.length > 0;
  const count = document.getElementById('request-count');
  count.textContent = String(requests.length);
  count.hidden = requests.length === 0;
  count.title = `${requests.length} sign-up ${requests.length === 1 ? 'request' : 'requests'} waiting`;
  for (const request of requests) {
    list.append(requestCard(request, owners));
  }
}

/**
 * Builds one request card.
 * @param {any} request the pending request
 * @param {any[]} owners every active owner record
 * @returns {HTMLElement}
 */
function requestCard(request, owners) {
  const card = el('div', { class: 'card request' });
  const details = el('dl');
  for (const [label, value] of [
    ['Name', request.name],
    ['Email', request.email],
    ['Phone', request.phone || '—'],
    ['Says they own', request.lotsClaimed],
    ['Asked on', request.submitted],
  ]) {
    details.append(el('dt', {}, label), el('dd', {}, value));
  }
  const select = el('select', { 'aria-label': `Owner record for ${request.email}` });
  select.append(el('option', { value: '' }, 'Choose the owner record…'));
  const suggested = new Set(request.suggestedOwnerIds);
  const ordered = [...owners.filter((owner) => suggested.has(owner.id)), ...owners.filter((owner) => !suggested.has(owner.id))];
  for (const owner of ordered) {
    const lots = owner.lots.length ? `lot ${owner.lots.join(', ')}` : 'no lots';
    const label = `${suggested.has(owner.id) ? '★ ' : ''}${owner.name} (${lots})${owner.hasEmail ? ' · has a login' : ''}`;
    select.append(el('option', { value: owner.id }, label));
  }
  const approve = el('button', { type: 'button' }, 'Approve');
  const reject = el('button', { type: 'button', class: 'danger' }, 'Reject');
  approve.addEventListener('click', () => {
    if (!select.value) {
      showMessage('Choose which owner record this person belongs to first.');
      select.focus();
      return;
    }
    review(card, 'approve', { email: request.email, ownerId: select.value });
  });
  reject.addEventListener('click', () => {
    if (confirm(`Reject the request from ${request.email}?`)) {
      review(card, 'reject', { email: request.email });
    }
  });
  const picker = el('label', {}, 'Link to owner record');
  picker.append(select);
  const actions = el('div', { class: 'actions' });
  actions.append(picker, approve, reject);
  card.append(details, actions);
  return card;
}

/**
 * Sends an approve/reject decision, then reloads the page data.
 * @param {HTMLElement} card the request's card (its buttons are disabled meanwhile)
 * @param {'approve'|'reject'} decision
 * @param {object} body what to send
 */
async function review(card, decision, body) {
  for (const button of card.querySelectorAll('button')) {
    button.disabled = true;
  }
  try {
    await api(`/api/admin/requests/${decision}`, { method: 'POST', body });
    showMessage(decision === 'approve' ? `Approved. ${body.email} can now see their account.` : `Rejected the request from ${body.email}.`, 'info');
    const me = await api('/api/me');
    showAdmin(me.allLots);
    await Promise.all([loadRequests(), loadOwners()]);
  } catch (error) {
    showMessage(error.message);
    for (const button of card.querySelectorAll('button')) {
      button.disabled = false;
    }
  }
}

/**
 * Shows the "not on the owner list yet" view: the request status, or the request form.
 * @param {any} me the /api/me answer
 * @param {boolean} [preview] an admin's preview: the form shows but can't be sent
 */
function showVisitor(me, preview = false) {
  document.getElementById('greeting').textContent = 'Welcome';
  const status = document.getElementById('request-status');
  const form = document.getElementById('request-form');
  if (me.request?.status === 'Pending') {
    status.append(
      el('h2', { style: 'margin-top:0' }, 'Your request is with the board'),
      el('p', {}, `You asked on ${me.request.submitted}. Once a board member checks the county records, this page will show your lots and gate code.`),
    );
  } else {
    if (me.request?.status === 'Rejected') {
      const note = el('p', { class: 'message info' }, 'The board couldn’t match your last request to a lot. Check the details and try again, or ');
      note.append(boardLink('talk to a board member', 'My sign-up request'), '.');
      status.append(note);
    }
    form.hidden = false;
    if (preview) {
      // An admin's preview: show the form as the owner would see it, but it can't be sent.
      for (const field of form.elements) {
        field.disabled = true;
      }
      document.getElementById('visitor').hidden = false;
      return;
    }
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const button = form.querySelector('button');
      button.disabled = true;
      try {
        const fields = form.elements;
        await api('/api/requests', { method: 'POST', body: { name: fields.namedItem('name').value, lots: fields.namedItem('lots').value, phone: fields.namedItem('phone').value } });
        location.reload();
      } catch (error) {
        showMessage(error.message);
        button.disabled = false;
      }
    });
  }
  document.getElementById('visitor').hidden = false;
}

/**
 * Replaces a table body's rows. A cell is text, a DOM node (e.g. links), or {text, num: true}
 * for a right-aligned number.
 * @param {string} id the tbody id
 * @param {Array<Array<string|Node|{text: string, num: boolean}>>} rows
 */
function fillRows(id, rows) {
  const body = document.getElementById(id);
  body.replaceChildren(
    ...rows.map((cells) => {
      const row = el('tr');
      for (const cell of cells) {
        if (cell instanceof Node) {
          const td = el('td');
          td.append(cell);
          row.append(td);
        } else {
          row.append(typeof cell === 'object' ? el('td', { class: 'num' }, cell.text) : el('td', {}, String(cell ?? '')));
        }
      }
      return row;
    }),
  );
}

/**
 * Marks a cell as a right-aligned number.
 * @param {string} text
 * @returns {{text: string, num: boolean}}
 */
function num(text) {
  return { text, num: true };
}

/**
 * Creates an element with attributes and text.
 * @param {string} tag
 * @param {Record<string, string>} [attrs]
 * @param {string} [text]
 * @returns {HTMLElement}
 */
function el(tag, attrs = {}, text) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    node.setAttribute(name, value);
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

/**
 * Shows a message at the top of the page.
 * @param {string} text
 * @param {'error'|'info'} [kind]
 */
function showMessage(text, kind = 'error') {
  const box = document.getElementById('message');
  box.textContent = text;
  box.className = `message ${kind}`;
  box.hidden = false;
  box.scrollIntoView({ block: 'nearest' });
}

main();
