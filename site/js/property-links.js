// Links from an owner's lot to Zillow, Realtor.com and the county tax-bill search. Kept apart
// from portal.js so the tests can build them without a page.

/** Every lot is in Monticello, Kentucky. */
const CITY = 'Monticello';
const STATE = 'KY';
const ZIP = '42633';
/** Wayne County's tax-bill search. It has no link-to-a-bill, so owners search by map number. */
export const TAX_SEARCH_URL = 'https://view.properlytaxes.com/taxbillsearch/site/20';

/** Zillow's region id for Monticello, KY 42633 (from a Zillow search Ryan saved). */
const ZILLOW_REGION = { regionId: 76402, regionType: 7 };
/** Longitude a Zillow map shows across a desktop window at zoom 19, measured from that saved search. */
const ZILLOW_WIDTH_AT_19 = 0.0029;
/** Room left around a lot on Zillow's map, as a share of the lot's own width. */
const LOT_MARGIN = 1.3;

/**
 * Builds the links for one lot. Zillow opens its map on the lot's traced shape, or on the
 * neighborhood when the lot isn't traced yet. Realtor.com searches the address: the house
 * with a house number, the street without one.
 * @param {{street: string, houseNumber: string, taxMap: string}} lot
 * @param {[number, number][]} [shape] the lot's corners as [latitude, longitude], when traced
 * @param {{west: number, east: number, south: number, north: number}} [neighborhood] the area to show otherwise
 * @returns {{label: string, href: string, title: string, mapNumber?: string}[]} the links (the tax link carries
 *   the map number to copy), or none when the lot has no records
 */
export function propertyLinks(lot, shape, neighborhood) {
  const street = (lot.street || '').trim();
  const line = [lot.houseNumber, street].filter((part) => part && part.trim()).join(' ');
  const links = [];
  const area = shape && shape.length > 0 ? boundsOf(shape) : neighborhood;
  if (area) {
    const where = shape && shape.length > 0 ? 'your lot' : 'the neighborhood';
    links.push({ label: 'Zillow', href: zillowMapUrl(area, Boolean(shape && shape.length)), title: `Zillow's map of ${where}` });
  } else if (street) {
    links.push({ label: 'Zillow', href: zillowUrl(line), title: `${line} on Zillow` });
  }
  if (street) {
    links.push({ label: 'Realtor.com', href: realtorUrl(line), title: `${line} on Realtor.com` });
  }
  if (lot.taxMap) {
    links.push({ label: 'Tax bill', href: TAX_SEARCH_URL, title: `Wayne County tax bills. Search map number ${lot.taxMap}`, mapNumber: lot.taxMap });
  }
  return links;
}

/**
 * The box around a lot's corners.
 * @param {[number, number][]} shape corners as [latitude, longitude]
 * @returns {{west: number, east: number, south: number, north: number}}
 */
function boundsOf(shape) {
  const lats = shape.map(([lat]) => lat);
  const lons = shape.map(([, lon]) => lon);
  return { west: Math.min(...lons), east: Math.max(...lons), south: Math.min(...lats), north: Math.max(...lats) };
}

/**
 * Zillow's Monticello search with the map framed on an area, the same shape of link Zillow
 * makes when you pan its map. A lot gets a margin around it; zoom 19 unless that won't fit.
 * @param {{west: number, east: number, south: number, north: number}} area
 * @param {boolean} isLot true for one lot (add a margin), false for the whole neighborhood
 * @returns {string}
 */
function zillowMapUrl(area, isLot) {
  const centerLat = (area.south + area.north) / 2;
  const centerLon = (area.west + area.east) / 2;
  const width = Math.max((area.east - area.west) * (isLot ? LOT_MARGIN : 1), ZILLOW_WIDTH_AT_19);
  const zoom = Math.max(15, Math.min(19, Math.floor(19 - Math.log2(width / ZILLOW_WIDTH_AT_19))));
  // Zillow redraws the edges for the window it opens in; the centre and zoom are what matter.
  const shown = ZILLOW_WIDTH_AT_19 * 2 ** (19 - zoom);
  const height = Math.max(area.north - area.south, shown / 2);
  const state = {
    pagination: {},
    isMapVisible: true,
    mapBounds: { west: centerLon - shown / 2, east: centerLon + shown / 2, south: centerLat - height / 2, north: centerLat + height / 2 },
    regionSelection: [ZILLOW_REGION],
    filterState: { sort: { value: 'globalrelevanceex' } },
    isListVisible: true,
    mapZoom: zoom,
  };
  return `https://www.zillow.com/monticello-ky-${ZIP}/?searchQueryState=${encodeURIComponent(JSON.stringify(state))}`;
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
