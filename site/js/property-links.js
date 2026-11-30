// Links from an owner's lot to Zillow, Realtor.com and the county tax-bill search. Kept apart
// from portal.js so the tests can build them without a page.

/** Every lot is in Monticello, Kentucky. */
const CITY = 'Monticello';
const STATE = 'KY';
const ZIP = '42633';
/** Wayne County's tax-bill search. It has no link-to-a-bill, so owners search by map number. */
export const TAX_SEARCH_URL = 'https://view.properlytaxes.com/taxbillsearch/site/20';

/**
 * Builds the links for one lot. With a house number they point at the house; without one,
 * at the street, where the owner picks out their lot.
 * @param {{street: string, houseNumber: string, taxMap: string}} lot
 * @returns {{label: string, href: string, title: string, mapNumber?: string}[]} the links (the tax link carries
 *   the map number to copy), or none when the lot has no records
 */
export function propertyLinks(lot) {
  const street = (lot.street || '').trim();
  const links = [];
  if (street) {
    const line = [lot.houseNumber, street].filter((part) => part && part.trim()).join(' ');
    links.push(
      { label: 'Zillow', href: zillowUrl(line), title: `${line} on Zillow` },
      { label: 'Realtor.com', href: realtorUrl(line), title: `${line} on Realtor.com` },
    );
  }
  if (lot.taxMap) {
    links.push({ label: 'Tax bill', href: TAX_SEARCH_URL, title: `Wayne County tax bills. Search map number ${lot.taxMap}`, mapNumber: lot.taxMap });
  }
  return links;
}

/**
 * Zillow's address search: words joined by hyphens, then "_rb".
 * @param {string} line house number (if known) and street
 * @returns {string}
 */
function zillowUrl(line) {
  return `https://www.zillow.com/homes/${slug(`${line}, ${CITY}, ${STATE} ${ZIP}`)}_rb/`;
}

/**
 * Realtor.com's search page: the address in hyphens, then city, state and ZIP joined by underscores.
 * @param {string} line house number (if known) and street
 * @returns {string}
 */
function realtorUrl(line) {
  return `https://www.realtor.com/realestateandhomes-search/${slug(line)}_${CITY}_${STATE}_${ZIP}`;
}

/**
 * Turns words into a URL piece: spaces become hyphens; anything but letters, digits, commas
 * and hyphens is dropped.
 * @param {string} text
 * @returns {string}
 */
function slug(text) {
  return text
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9,-]/g, '');
}
