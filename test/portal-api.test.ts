import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SignJWT, UnsecuredJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWK } from 'jose';
import { handleApiRequest, SendLimiter, type ApiDeps } from '../lib/portal/api';
import { ResendBoardMailer, type BoardMessage } from '../lib/portal/mailer';
import { createTokenVerifier } from '../lib/portal/auth';
import { FileSheetSource } from '../lib/portal/file-sheet';
import { parseSheet, type SheetValues } from '../lib/portal/sheet';

const SEED = join(__dirname, '..', 'dev', 'fake-sheet.json');
const PROJECT_ID = 'test-project';
const ISSUER = `https://securetoken.google.com/${PROJECT_ID}`;

let privateKey: CryptoKey;
let jwk: JWK;
let workingFile: string;
let deps: ApiDeps;

/**
 * Signs a Firebase-style ID token with the test key.
 * @param email the token's email
 * @param overrides claims to change (e.g. a different audience)
 * @returns the "Bearer ..." header value
 */
async function bearer(email: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const token = await new SignJWT({ email, email_verified: true, ...overrides })
    .setProtectedHeader({ alg: 'RS256', kid: 'test' })
    .setIssuer((overrides.iss as string) ?? ISSUER)
    .setAudience((overrides.aud as string) ?? PROJECT_ID)
    .setSubject(`sub-${email}`)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(privateKey);
  return `Bearer ${token}`;
}

/**
 * Calls the API as someone.
 * @param method HTTP method
 * @param path the API path
 * @param email who is signed in (undefined = no token)
 * @param body JSON body
 * @returns the API response
 */
async function call(method: string, path: string, email?: string, body?: unknown): Promise<{ status: number; body: any }> {
  return handleApiRequest(
    { method, path, authorization: email ? await bearer(email) : undefined, body: body === undefined ? undefined : JSON.stringify(body) },
    deps,
  ) as Promise<{ status: number; body: any }>;
}

/**
 * Reads the working fake sheet file back, to check what the API wrote.
 * @returns the raw rows
 */
function sheetOnDisk(): SheetValues {
  return JSON.parse(readFileSync(workingFile, 'utf8')) as SheetValues;
}

describe('portal API', () => {
  beforeAll(async () => {
    const pair = await generateKeyPair('RS256', { extractable: true });
    privateKey = pair.privateKey;
    jwk = { ...(await exportJWK(pair.publicKey)), kid: 'test', alg: 'RS256' };
  });

  beforeEach(() => {
    workingFile = join(mkdtempSync(join(tmpdir(), 'portal-')), 'sheet.json');
    deps = {
      source: new FileSheetSource(workingFile, SEED),
      verifier: createTokenVerifier({ projectId: PROJECT_ID, requireVerifiedEmail: true, keys: createLocalJWKSet({ keys: [jwk] }) }),
      now: () => new Date('2026-11-22T15:00:00Z'),
    };
  });

  it('should refuse a call with no token, a token for another app, or an unverified email', async () => {
    expect((await call('GET', '/api/me')).status).toBe(401);
    const otherApp = await bearer('owner@example.com', { aud: 'someone-else' });
    expect((await handleApiRequest({ method: 'GET', path: '/api/me', authorization: otherApp }, deps)).status).toBe(401);
    const unverified = await bearer('owner@example.com', { email_verified: false });
    expect((await handleApiRequest({ method: 'GET', path: '/api/me', authorization: unverified }, deps)).status).toBe(401);
    const forged = (await bearer('owner@example.com')).slice(0, -4) + 'AAAA';
    expect((await handleApiRequest({ method: 'GET', path: '/api/me', authorization: forged }, deps)).status).toBe(401);
    const otherIssuer = await bearer('owner@example.com', { iss: 'https://securetoken.google.com/another-project' });
    expect((await handleApiRequest({ method: 'GET', path: '/api/me', authorization: otherIssuer }, deps)).status).toBe(401);
  });

  it('should refuse an unsigned emulator token unless the verifier is in local emulator mode', async () => {
    const unsigned = `Bearer ${new UnsecuredJWT({ email: 'owner@example.com', email_verified: true }).setIssuer(ISSUER).setAudience(PROJECT_ID).setSubject('u1').setIssuedAt().setExpirationTime('1h').encode()}`;
    expect((await handleApiRequest({ method: 'GET', path: '/api/me', authorization: unsigned }, deps)).status).toBe(401);
    const demo = 'demo-test';
    const emulatorDeps = { ...deps, verifier: createTokenVerifier({ projectId: demo, requireVerifiedEmail: true, emulator: true }) };
    const emulatorToken = (exp: number | string) =>
      `Bearer ${new UnsecuredJWT({ email: 'owner@example.com', email_verified: true }).setIssuer(`https://securetoken.google.com/${demo}`).setAudience(demo).setSubject('u1').setExpirationTime(exp).encode()}`;
    expect((await handleApiRequest({ method: 'GET', path: '/api/me', authorization: emulatorToken('1h') }, emulatorDeps)).status).toBe(200);
    expect((await handleApiRequest({ method: 'GET', path: '/api/me', authorization: emulatorToken(Math.floor(Date.now() / 1000) - 60) }, emulatorDeps)).status).toBe(401);
    // A token for the real project is refused even in emulator mode.
    expect((await handleApiRequest({ method: 'GET', path: '/api/me', authorization: unsigned }, emulatorDeps)).status).toBe(401);
  });

  it('should refuse to build an emulator-mode verifier for anything but a demo- project', () => {
    expect(() => createTokenVerifier({ projectId: 'sandstone-point-hoa', requireVerifiedEmail: true, emulator: true })).toThrow('only allowed for a demo- project');
  });

  it('should show an owner their lots, balance worked out from the payments, and gate code', async () => {
    const { status, body } = await call('GET', '/api/me', 'Owner@Example.com');
    expect(status).toBe(200);
    expect(body.kind).toBe('member');
    expect(body.name).toBe('Pat Owner');
    expect(body.gateCode).toBe('2222');
    expect(body.lots.map((lot: { lot: string }) => lot.lot)).toEqual(['2', '3']);
    expect(body.lots[0]).toMatchObject({ balance: 80, owners: ['Pat Owner', 'Sam Owner'] });
    expect(body.lots[1]).toMatchObject({ balance: 200 });
    expect(body.lots[0]).toMatchObject({ taxMap: '003-50-01-002.00', street: 'Example Trail', houseNumber: '12', assessedValue: 245000 });
    expect(body.lots[1]).toMatchObject({ houseNumber: '', assessedValue: 30000 });
    expect(body.totalOwed).toBe(280);
    expect(body.ledger).toHaveLength(3);
    expect(body.allLots).toBeUndefined();
  });

  it('should show an admin every lot with owners, balances and gate codes', async () => {
    const { body } = await call('GET', '/api/me', 'admin@example.com');
    expect(body.role).toBe('Admin');
    expect(body.allLots).toHaveLength(6);
    expect(body.allLots[1]).toMatchObject({ lot: '2', balance: 80, gateCodes: ['2222', '3333'], hasLogin: true });
    expect(body.allLots[3]).toMatchObject({ lot: '4', gateCodes: ['4444'], hasLogin: false });
  });

  it('should list people and tax-record names separately, so a company appears only by its tax name', async () => {
    const { body } = await call('GET', '/api/me', 'admin@example.com');
    const byLot = new Map(body.allLots.map((lot: { lot: string }) => [lot.lot, lot]));
    expect(byLot.get('2')).toMatchObject({ owners: ['Pat Owner', 'Sam Owner'], taxNames: ['OWNER PAT & SAM', 'OWNER SAM'] });
    const company = body.allLots.find((lot: { taxNames: string[] }) => lot.taxNames.includes('SAMPLE HOLDINGS LLC'));
    expect(company).toBeDefined();
    expect(company.owners).toEqual([]);
    expect(company.people).toEqual([{ id: 'O-004', name: '', taxName: 'SAMPLE HOLDINGS LLC' }]);
  });

  it('should show nothing private to an Inactive owner or a stranger, only their request status', async () => {
    const former = await call('GET', '/api/me', 'former@example.com');
    expect(former.body).toEqual({ kind: 'visitor', email: 'former@example.com', request: null, boardEmail: 'sandstone-point-hoa@googlegroups.com' });
    const pending = await call('GET', '/api/me', 'pending@example.com');
    expect(pending.body.request).toEqual({ status: 'Pending', submitted: '2026-11-20' });
  });

  it('should record a stranger\'s request once, as plain text, and refuse a second while pending', async () => {
    const first = await call('POST', '/api/requests', 'new@example.com', { name: '=IMPORTXML("http://x")', phone: '', lots: '6' });
    expect(first.status).toBe(201);
    expect(sheetOnDisk().requests.at(-1)).toEqual(['2026-11-22', '=IMPORTXML("http://x")', 'new@example.com', '', '6', 'Pending', '', '', '']);
    expect((await call('POST', '/api/requests', 'new@example.com', { name: 'Again', lots: '6' })).status).toBe(409);
    expect((await call('POST', '/api/requests', 'owner@example.com', { name: 'Pat', lots: '2' })).status).toBe(409);
    expect((await call('POST', '/api/requests', 'blank@example.com', { name: '', lots: '6' })).status).toBe(400);
    expect((await call('POST', '/api/requests', 'long@example.com', { name: 'x'.repeat(500), lots: '6' })).status).toBe(400);
  });

  it('should let only admins list and review requests', async () => {
    expect((await call('GET', '/api/admin/requests', 'owner@example.com')).status).toBe(403);
    expect((await call('POST', '/api/admin/requests/approve', 'owner@example.com', { email: 'pending@example.com', ownerId: 'O-004' })).status).toBe(403);
    const { status, body } = await call('GET', '/api/admin/requests', 'admin@example.com');
    expect(status).toBe(200);
    expect(body.requests).toEqual([expect.objectContaining({ email: 'pending@example.com', suggestedOwnerIds: ['O-004'] })]);
    expect(body.owners.map((owner: { id: string }) => owner.id)).toEqual(['O-002', 'O-003', 'O-004']);
  });

  it('should refuse to approve anyone onto an admin record, and never suggest one', async () => {
    await call('POST', '/api/requests', 'sneaky@example.com', { name: 'Sneaky', lots: '1' });
    const { body } = await call('GET', '/api/admin/requests', 'admin@example.com');
    expect(body.requests.find((request: { email: string }) => request.email === 'sneaky@example.com').suggestedOwnerIds).toEqual([]);
    const approved = await call('POST', '/api/admin/requests/approve', 'admin@example.com', { email: 'sneaky@example.com', ownerId: 'O-001' });
    expect(approved.status).toBe(400);
    expect(sheetOnDisk().owners[0][4]).toBe('admin@example.com');
  });

  it('should show someone on two owner records the lots and gate codes of both', async () => {
    await call('GET', '/api/me', 'owner@example.com');
    const sheet = sheetOnDisk();
    sheet.owners[3][4] = 'owner@example.com';
    writeFileSync(workingFile, JSON.stringify(sheet));
    const { body } = await call('GET', '/api/me', 'owner@example.com');
    expect(body.lots.map((lot: { lot: string }) => lot.lot)).toEqual(['2', '3', '4']);
    expect(body).toMatchObject({ name: 'Pat Owner', gateCode: '2222, 4444', totalOwed: 480 });
  });

  it('should give an admin every owner record with email, phone and mailing address, and refuse an owner', async () => {
    const { status, body } = await call('GET', '/api/admin/owners', 'admin@example.com');
    expect(status).toBe(200);
    expect(body.owners).toHaveLength(5);
    expect(body.owners[3]).toEqual({
      id: 'O-004',
      name: '',
      taxName: 'SAMPLE HOLDINGS LLC',
      emails: [],
      phone: '',
      mailingAddress: '4 Example Rd, Nowhere, KY 00000',
      role: 'Owner',
      active: true,
      lots: ['4'],
    });
    expect((await call('GET', '/api/admin/owners', 'owner@example.com')).status).toBe(403);
    expect((await call('POST', '/api/admin/owners/contact', 'owner@example.com', { ownerId: 'O-003', phone: '1' })).status).toBe(403);
  });

  it('should save an owner contact into Email, Phone and Mailing address, after which that email can sign in', async () => {
    const saved = await call('POST', '/api/admin/owners/contact', 'admin@example.com', {
      ownerId: 'O-003',
      emails: ' Sam@Example.com, sam@example.com; work@example.com ',
      phone: ' 555-0199 ',
      mailingAddress: 'PO Box 9, Monticello, KY',
      previous: { emails: [], phone: '', mailingAddress: '2 Example Rd, Nowhere, KY 00000' },
    });
    expect(saved).toEqual({
      status: 200,
      body: { ok: true, emails: ['sam@example.com', 'work@example.com'], phone: '555-0199', mailingAddress: 'PO Box 9, Monticello, KY' },
    });
    expect(sheetOnDisk().owners[2].slice(4, 7)).toEqual(['sam@example.com, work@example.com', '555-0199', 'PO Box 9, Monticello, KY']);
    const me = await call('GET', '/api/me', 'work@example.com');
    expect(me.body).toMatchObject({ kind: 'member', gateCode: '3333' });
  });

  it('should show an admin an owner’s page exactly as that owner’s own sign-in does, without admin tools', async () => {
    deps.mailer = { send: async () => undefined };
    const preview = await call('POST', '/api/admin/view-as', 'admin@example.com', { ownerId: 'O-002' });
    const own = await call('GET', '/api/me', 'owner@example.com');
    expect(preview.status).toBe(200);
    const { previewOf, ...page } = preview.body;
    expect(page).toEqual(own.body);
    expect(page.canMessageBoard).toBe(true);
    expect(previewOf).toEqual({ ownerId: 'O-002', name: 'Pat Owner', email: 'owner@example.com', otherEmails: [], active: true });
    const adminPreview = await call('POST', '/api/admin/view-as', 'admin@example.com', { ownerId: 'O-001' });
    expect(adminPreview.body.allLots).toBeUndefined();
    expect(adminPreview.body.lots.map((lot: { lot: string }) => lot.lot)).toEqual(['1']);
  });

  it('should preview a record with no email as that record alone, and an Inactive record as the visitor page', async () => {
    const noEmail = await call('POST', '/api/admin/view-as', 'admin@example.com', { ownerId: 'O-004' });
    expect(noEmail.body).toMatchObject({ kind: 'member', email: '', gateCode: '4444', previewOf: { ownerId: 'O-004', email: '' } });
    expect(noEmail.body.lots.map((lot: { lot: string }) => lot.lot)).toEqual(['4']);
    const inactive = await call('POST', '/api/admin/view-as', 'admin@example.com', { ownerId: 'O-005' });
    expect(inactive.body).toMatchObject({ kind: 'visitor', request: null, previewOf: { ownerId: 'O-005', active: false } });
    expect(inactive.body.lots).toBeUndefined();
    expect(inactive.body.gateCode).toBeUndefined();
  });

  it('should preview an Inactive record the way its email signs in: another active record’s lots, or a pending request', async () => {
    const values = JSON.parse(readFileSync(SEED, 'utf8')) as SheetValues;
    values.owners.push(['O-006', 'FORMER LLC', '', '', 'former@example.com', '', '', 'Owner', '6666', 'Active', '']);
    values.lots[5][1] = 'O-006';
    writeFileSync(workingFile, JSON.stringify(values));
    const stillOwns = await call('POST', '/api/admin/view-as', 'admin@example.com', { ownerId: 'O-005' });
    const ownSignIn = await call('GET', '/api/me', 'former@example.com');
    const { previewOf, ...page } = stillOwns.body;
    expect(page).toEqual(ownSignIn.body);
    expect(page).toMatchObject({ kind: 'member', gateCode: '6666' });
    expect(previewOf).toMatchObject({ ownerId: 'O-005', active: false });

    values.owners.pop();
    values.requests.push(['2026-11-21', 'Frankie', 'former@example.com', '', '5', 'Pending', '', '', '']);
    writeFileSync(workingFile, JSON.stringify(values));
    const pending = await call('POST', '/api/admin/view-as', 'admin@example.com', { ownerId: 'O-005' });
    expect(pending.body).toMatchObject({ kind: 'visitor', request: { status: 'Pending', submitted: '2026-11-21' } });
  });

  it('should refuse a page preview to owners, strangers and unknown records', async () => {
    expect((await call('POST', '/api/admin/view-as', 'owner@example.com', { ownerId: 'O-001' })).status).toBe(403);
    expect((await call('POST', '/api/admin/view-as', 'stranger@example.com', { ownerId: 'O-002' })).status).toBe(403);
    expect((await call('POST', '/api/admin/view-as', 'former@example.com', { ownerId: 'O-002' })).status).toBe(403);
    expect((await call('POST', '/api/admin/view-as', undefined, { ownerId: 'O-002' })).status).toBe(401);
    expect((await call('POST', '/api/admin/view-as', 'admin@example.com', { ownerId: 'O-999' })).status).toBe(404);
  });

  it('should save a lot status into Lots E and an address into J and K, after which the owner sees them on their lot', async () => {
    const saved = await call('POST', '/api/admin/lots/update', 'admin@example.com', {
      lot: '3',
      status: 'Under construction',
      houseNumber: ' 14A ',
      street: 'Example Trail',
      previous: { status: 'Vacant lot', houseNumber: '', street: 'Example Trail' },
    });
    expect(saved).toEqual({ status: 200, body: { ok: true, lot: '3', status: 'Under construction', houseNumber: '14A', street: 'Example Trail' } });
    const row = sheetOnDisk().lots[2];
    expect([row[4], row[9], row[10]]).toEqual(['Under construction', 'Example Trail', '14A']);
    const me = await call('GET', '/api/me', 'owner@example.com');
    expect(me.body.lots[1]).toMatchObject({ lot: '3', status: 'Under construction', houseNumber: '14A', street: 'Example Trail' });
  });

  it('should refuse a lot save from an owner, for an unknown lot, with an unknown status or odd characters, or after the sheet changed', async () => {
    await call('GET', '/api/me', 'admin@example.com');
    const before = JSON.stringify(sheetOnDisk().lots);
    const was = { status: 'House built', houseNumber: '12', street: 'Example Trail' };
    const lot2 = { lot: '2', ...was, houseNumber: '13', previous: was };
    expect((await call('POST', '/api/admin/lots/update', 'owner@example.com', lot2)).status).toBe(403);
    expect((await call('POST', '/api/admin/lots/update', 'admin@example.com', { ...lot2, lot: '999' })).status).toBe(404);
    expect((await call('POST', '/api/admin/lots/update', 'admin@example.com', { ...lot2, status: 'Mansion' })).status).toBe(400);
    expect((await call('POST', '/api/admin/lots/update', 'admin@example.com', { ...lot2, status: '' })).status).toBe(400);
    expect((await call('POST', '/api/admin/lots/update', 'admin@example.com', { ...lot2, houseNumber: '13 <b>' })).status).toBe(400);
    expect((await call('POST', '/api/admin/lots/update', 'admin@example.com', { ...lot2, street: '=IMPORTXML("x")' })).status).toBe(400);
    expect((await call('POST', '/api/admin/lots/update', 'admin@example.com', { ...lot2, houseNumber: '12345678901' })).status).toBe(400);
    expect((await call('POST', '/api/admin/lots/update', 'admin@example.com', { ...lot2, previous: { ...was, status: 'Vacant lot' } })).status).toBe(409);
    expect((await call('POST', '/api/admin/lots/update', 'admin@example.com', { ...lot2, previous: { ...was, houseNumber: '' } })).status).toBe(409);
    expect((await call('POST', '/api/admin/lots/update', 'admin@example.com', { ...lot2, previous: undefined })).status).toBe(409);
    expect(JSON.stringify(sheetOnDisk().lots)).toBe(before);
  });

  it('should save a house number for a lot whose street and status were typed in the sheet with words the form refuses', async () => {
    await call('GET', '/api/me', 'admin@example.com');
    const values = sheetOnDisk();
    values.lots[3][4] = 'Cabin';
    values.lots[3][9] = 'Cove Rd & Main';
    writeFileSync(workingFile, JSON.stringify(values));
    const saved = await call('POST', '/api/admin/lots/update', 'admin@example.com', {
      lot: '4',
      status: 'Cabin',
      houseNumber: '9',
      street: 'Cove Rd & Main',
      previous: { status: 'Cabin', houseNumber: '', street: 'Cove Rd & Main' },
    });
    expect(saved.status).toBe(200);
    const row = sheetOnDisk().lots[3];
    expect([row[4], row[9], row[10]]).toEqual(['Cabin', 'Cove Rd & Main', '9']);
  });

  it('should refuse a contact save with a bad email, an unknown owner, or a changed admin email', async () => {
    await call('GET', '/api/me', 'admin@example.com');
    const before = JSON.stringify(sheetOnDisk().owners);
    const sam = { emails: [], phone: '', mailingAddress: '2 Example Rd, Nowhere, KY 00000' };
    const bad = await call('POST', '/api/admin/owners/contact', 'admin@example.com', { ownerId: 'O-003', emails: 'not-an-email', previous: sam });
    expect(bad).toEqual({ status: 400, body: { error: '"not-an-email" doesn\'t look like an email address.' } });
    const query = await call('POST', '/api/admin/owners/contact', 'admin@example.com', { ownerId: 'O-003', emails: 'a@x.com?subject=hi', previous: sam });
    expect(query.status).toBe(400);
    expect((await call('POST', '/api/admin/owners/contact', 'admin@example.com', { ownerId: 'O-999', emails: '' })).status).toBe(404);
    const alex = { emails: ['admin@example.com'], phone: '555-0101', mailingAddress: '1 Example Rd, Nowhere, KY 00000' };
    const adminEmail = await call('POST', '/api/admin/owners/contact', 'admin@example.com', { ownerId: 'O-001', emails: 'thief@example.com', previous: alex });
    expect(adminEmail.status).toBe(400);
    const frankie = { emails: ['former@example.com'], phone: '', mailingAddress: '5 Example Rd, Nowhere, KY 00000' };
    const inactive = await call('POST', '/api/admin/owners/contact', 'admin@example.com', { ownerId: 'O-005', emails: 'new@example.com', previous: frankie });
    expect(inactive.status).toBe(400);
    expect(JSON.stringify(sheetOnDisk().owners)).toBe(before);
    const adminPhone = await call('POST', '/api/admin/owners/contact', 'admin@example.com', {
      ownerId: 'O-001',
      emails: 'ADMIN@example.com',
      phone: '555-0000',
      mailingAddress: alex.mailingAddress,
      previous: alex,
    });
    expect(adminPhone.status).toBe(200);
    expect(sheetOnDisk().owners[0].slice(4, 6)).toEqual(['admin@example.com', '555-0000']);
  });

  it('should refuse a contact save when the sheet changed after the page loaded, so a removed email stays removed', async () => {
    await call('GET', '/api/me', 'admin@example.com');
    const sheet = sheetOnDisk();
    sheet.owners[1][4] = ''; // the board takes the email off in the sheet
    writeFileSync(workingFile, JSON.stringify(sheet));
    const stale = await call('POST', '/api/admin/owners/contact', 'admin@example.com', {
      ownerId: 'O-002',
      emails: 'owner@example.com',
      phone: '555-9999',
      mailingAddress: '2 Example Rd, Nowhere, KY 00000',
      previous: { emails: ['owner@example.com'], phone: '555-0102', mailingAddress: '2 Example Rd, Nowhere, KY 00000' },
    });
    expect(stale.status).toBe(409);
    expect(sheetOnDisk().owners[1].slice(4, 6)).toEqual(['', '555-0102']);
    expect((await call('POST', '/api/admin/owners/contact', 'admin@example.com', { ownerId: 'O-002', phone: '1' })).status).toBe(409);
  });

  it('should leave the Email cell untouched, notes and all, when only the phone changes', async () => {
    await call('GET', '/api/me', 'admin@example.com');
    const sheet = sheetOnDisk();
    sheet.owners[1][4] = 'owner@example.com (work), owner@example.com';
    writeFileSync(workingFile, JSON.stringify(sheet));
    const saved = await call('POST', '/api/admin/owners/contact', 'admin@example.com', {
      ownerId: 'O-002',
      emails: 'owner@example.com',
      phone: '555-1234',
      mailingAddress: '2 Example Rd, Nowhere, KY 00000',
      previous: { emails: ['owner@example.com', 'owner@example.com'], phone: '555-0102', mailingAddress: '2 Example Rd, Nowhere, KY 00000' },
    });
    expect(saved.status).toBe(200);
    expect(sheetOnDisk().owners[1].slice(4, 6)).toEqual(['owner@example.com (work), owner@example.com', '555-1234']);
  });

  it('should refuse a request from an email holding a comma, semicolon or space', async () => {
    expect((await call('POST', '/api/requests', 'a,b@example.com', { name: 'A', lots: '6' })).status).toBe(400);
  });

  it('should approve by adding the email to the chosen owner, after which that person sees their lot', async () => {
    expect((await call('POST', '/api/admin/requests/approve', 'admin@example.com', { email: 'pending@example.com' })).status).toBe(400);
    const approved = await call('POST', '/api/admin/requests/approve', 'admin@example.com', { email: 'pending@example.com', ownerId: 'O-004' });
    expect(approved.status).toBe(200);
    const sheet = sheetOnDisk();
    expect(sheet.owners[3][4]).toBe('pending@example.com');
    expect(sheet.requests[0].slice(5, 8)).toEqual(['Approved', 'admin@example.com', '2026-11-22']);
    const me = await call('GET', '/api/me', 'pending@example.com');
    expect(me.body).toMatchObject({ kind: 'member', name: 'SAMPLE HOLDINGS LLC', gateCode: '4444', totalOwed: 200 });
    expect((await call('POST', '/api/admin/requests/approve', 'admin@example.com', { email: 'pending@example.com', ownerId: 'O-004' })).status).toBe(404);
  });

  it('should add a second email to an owner who already has one, and reject without touching Owners', async () => {
    await call('POST', '/api/requests', 'spouse@example.com', { name: 'Spouse', lots: '2' });
    await call('POST', '/api/admin/requests/approve', 'admin@example.com', { email: 'spouse@example.com', ownerId: 'O-002' });
    expect(sheetOnDisk().owners[1][4]).toBe('owner@example.com, spouse@example.com');
    expect((await call('GET', '/api/me', 'owner@example.com')).body.kind).toBe('member');

    const before = JSON.stringify(sheetOnDisk().owners);
    expect((await call('POST', '/api/admin/requests/reject', 'admin@example.com', { email: 'pending@example.com' })).status).toBe(200);
    expect(JSON.stringify(sheetOnDisk().owners)).toBe(before);
    expect((await call('GET', '/api/me', 'pending@example.com')).body.request.status).toBe('Rejected');
  });

  it('should answer 404 for an unknown path and 400 for a body that is not JSON', async () => {
    expect((await call('GET', '/api/nope', 'owner@example.com')).status).toBe(404);
    const bad = await handleApiRequest({ method: 'POST', path: '/api/requests', authorization: await bearer('x@example.com'), body: '{oops' }, deps);
    expect(bad.status).toBe(400);
  });

  it('should email an owner’s message to the board with Reply-To set to the owner', async () => {
    const sent: BoardMessage[] = [];
    deps.mailer = { send: async (message) => void sent.push(message) };
    deps.messageLimiter = new SendLimiter();
    expect((await call('GET', '/api/me', 'owner@example.com')).body.canMessageBoard).toBe(true);
    expect((await call('GET', '/api/me', 'owner@example.com')).body.boardEmail).toBe('sandstone-point-hoa@googlegroups.com');
    const response = await call('POST', '/api/messages', 'owner@example.com', { subject: 'Gate\r\nBcc: x@evil.test', message: 'The gate is stuck.\nThanks!' });
    expect(response).toEqual({ status: 202, body: { ok: true } });
    expect(sent).toHaveLength(1);
    expect(sent[0].replyTo).toBe('owner@example.com');
    expect(sent[0].subject).toBe('Owner message: Gate Bcc: x@evil.test (from Pat Owner)');
    expect(sent[0].text).toContain('The gate is stuck.\nThanks!');
    expect(sent[0].text).toContain('From: Pat Owner (owner@example.com)');
    expect(sent[0].text).toContain('Lots: 2, 3');
  });

  it('should refuse board messages from non-owners, empty messages, and anyone sending too often', async () => {
    const sent: BoardMessage[] = [];
    deps.mailer = { send: async (message) => void sent.push(message) };
    deps.messageLimiter = new SendLimiter(2, 60_000);
    expect((await call('POST', '/api/messages', 'newcomer@example.com', { message: 'Hi' })).status).toBe(403);
    expect((await call('POST', '/api/messages', 'former@example.com', { message: 'Hi' })).status).toBe(403);
    expect(await call('POST', '/api/messages', 'owner@example.com', { message: '   ' })).toEqual({ status: 400, body: { error: 'Message is required.' } });
    expect((await call('POST', '/api/messages', 'owner@example.com', { message: 'x'.repeat(4001) })).status).toBe(400);
    expect((await call('POST', '/api/messages', 'owner@example.com', { message: 'one' })).status).toBe(202);
    expect((await call('POST', '/api/messages', 'owner@example.com', { message: 'two' })).status).toBe(202);
    expect((await call('POST', '/api/messages', 'owner@example.com', { message: 'three' })).status).toBe(429);
    expect(sent.map((message) => message.text.split('\n')[0])).toEqual(['one', 'two']);
  });

  it('should not count a board message against the owner’s limit when the email fails', async () => {
    let failing = true;
    const sent: BoardMessage[] = [];
    deps.mailer = { send: async (message) => { if (failing) { throw new Error('Resend said no'); } sent.push(message); } };
    deps.messageLimiter = new SendLimiter(1, 60_000);
    expect((await call('POST', '/api/messages', 'owner@example.com', { message: 'first try' })).status).toBe(500);
    failing = false;
    expect((await call('POST', '/api/messages', 'owner@example.com', { message: 'second try' })).status).toBe(202);
    expect((await call('POST', '/api/messages', 'owner@example.com', { message: 'third' })).status).toBe(429);
    expect(sent).toHaveLength(1);
  });

  it('should hide the board form and refuse messages when no mailer is set up', async () => {
    expect((await call('GET', '/api/me', 'owner@example.com')).body.canMessageBoard).toBe(false);
    expect((await call('POST', '/api/messages', 'owner@example.com', { message: 'Hi' })).status).toBe(503);
  });
});

describe('SendLimiter', () => {
  it('should allow a few sends per window and forget them once the window passes', () => {
    const limiter = new SendLimiter(2, 1000);
    expect(limiter.tryUse('a', 0)).toBe(true);
    expect(limiter.tryUse('a', 10)).toBe(true);
    expect(limiter.tryUse('a', 20)).toBe(false);
    expect(limiter.tryUse('b', 20)).toBe(true);
    expect(limiter.tryUse('a', 1001)).toBe(true);
  });

  it('should give back a refunded send so the sender can try again', () => {
    const limiter = new SendLimiter(1, 1000);
    expect(limiter.tryUse('a', 0)).toBe(true);
    limiter.refund('a', 0);
    expect(limiter.tryUse('a', 5)).toBe(true);
    expect(limiter.tryUse('a', 6)).toBe(false);
  });
});

describe('ResendBoardMailer', () => {
  const config = { from: 'Site <web@example.org>', to: 'board@example.org', apiKey: 're_test' };

  it('should send plain text from the HOA address to the list, with Reply-To set to the owner', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ id: 'msg-1' }), { status: 200 });
    }) as unknown as typeof fetch;
    await new ResendBoardMailer(config, fetchFn).send({ subject: 'S', text: 'T', replyTo: 'owner@example.com' });
    expect(calls[0].url).toBe('https://api.resend.com/emails');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer re_test');
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ from: 'Site <web@example.org>', to: ['board@example.org'], reply_to: 'owner@example.com', subject: 'S', text: 'T' });
  });

  it('should fail when Resend refuses the message or answers without a message id', async () => {
    const refusing = (async () => new Response(JSON.stringify({ message: 'domain not verified' }), { status: 403 })) as unknown as typeof fetch;
    await expect(new ResendBoardMailer(config, refusing).send({ subject: 'S', text: 'T', replyTo: 'o@example.com' })).rejects.toThrow('403 domain not verified');
    const idless = (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;
    await expect(new ResendBoardMailer(config, idless).send({ subject: 'S', text: 'T', replyTo: 'o@example.com' })).rejects.toThrow('Resend refused');
  });
});

describe('parseSheet', () => {
  it('should treat only the word Active as active, and read request statuses whatever their case', () => {
    const owner = (id: string, status: string) => [id, '', 'A', 'B', `${id}@example.com`, '', '', 'Owner', '', status, ''];
    const data = parseSheet({
      owners: [owner('O-1', 'Active'), owner('O-2', 'active'), owner('O-3', ''), owner('O-4', 'Sold'), owner('O-5', 'Inactve')],
      lots: [],
      payments: [],
      requests: [['2026-11-01', 'A', 'a@example.com', '', '1', 'approved', '', '', ''], ['2026-11-01', 'B', 'b@example.com', '', '1', '', '', '', '']],
    });
    expect(data.owners.map((parsed) => parsed.active)).toEqual([true, true, false, false, false]);
    expect(data.requests.map((request) => request.status)).toEqual(['Approved', 'Pending']);
  });

  it('should read lot status and dues from after the two owner-name columns, and the tax record columns after Notes', () => {
    const data = parseSheet({
      owners: [],
      lots: [
        [7, 'O-1, O-2', 'Pat Owner, Sam Owner', 'OWNER PAT, OWNER SAM', 'Vacant lot', 200, 0, '', '003-50-01-007.00', 'Example Trail', 41, '$98,500'],
        [8, 'O-3', '', '', 'Vacant lot', 200, 0, '', '003-50-01-008.00', 'Example Trail'],
      ],
      payments: [],
      requests: [],
    });
    expect(data.lots).toEqual([
      { row: 2, lot: '7', ownerIds: ['O-1', 'O-2'], status: 'Vacant lot', annualDues: 200, taxMap: '003-50-01-007.00', street: 'Example Trail', houseNumber: '41', assessedValue: 98500 },
      { row: 3, lot: '8', ownerIds: ['O-3'], status: 'Vacant lot', annualDues: 200, taxMap: '003-50-01-008.00', street: 'Example Trail', houseNumber: '', assessedValue: 0 },
    ]);
  });
});
