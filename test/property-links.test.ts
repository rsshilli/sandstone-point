import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error plain browser module without type declarations
import { propertyLinks, TAX_SEARCH_URL } from '../site/js/property-links.js';

const MAP = JSON.parse(readFileSync(join(__dirname, '..', 'site', 'data', 'lot-map.json'), 'utf8'));
const LOT_51 = { street: 'Sunset Cove Trail', houseNumber: '143', taxMap: '003-50-01-051.00' };

/**
 * Reads the map state back out of a Zillow link.
 * @param href the link
 * @returns the decoded searchQueryState
 */
function zillowState(href: string): { mapBounds: Record<string, number>; mapZoom: number; regionSelection: unknown[] } {
  return JSON.parse(new URL(href).searchParams.get('searchQueryState') ?? 'null');
}

describe('propertyLinks', () => {
  it('should open Zillow on the traced lot, centred where Ryan\'s saved Zillow search for lot 51 is', () => {
    const links = propertyLinks(LOT_51, MAP.lots['51'], MAP.aerial);
    expect(links.map((link: { label: string }) => link.label)).toEqual(['Zillow', 'Realtor.com', 'Tax bill']);
    expect(links[0].href.startsWith('https://www.zillow.com/monticello-ky-42633/?searchQueryState=')).toBe(true);
    const state = zillowState(links[0].href);
    expect(state.mapZoom).toBe(19);
    expect(state.regionSelection).toEqual([{ regionId: 76402, regionType: 7 }]);
    // Ryan's link for lot 51: west -85.009409, east -85.006480, south 36.872605, north 36.874152.
    const centerLon = (state.mapBounds.west + state.mapBounds.east) / 2;
    const centerLat = (state.mapBounds.south + state.mapBounds.north) / 2;
    expect(Math.abs(centerLon - -85.007944)).toBeLessThan(0.0005);
    expect(Math.abs(centerLat - 36.873379)).toBeLessThan(0.0005);
    expect(state.mapBounds.west).toBeLessThan(Math.min(...MAP.lots['51'].map((corner: number[]) => corner[1])));
    expect(state.mapBounds.east).toBeGreaterThan(Math.max(...MAP.lots['51'].map((corner: number[]) => corner[1])));
  });

  it('should zoom out for the widest traced lot so it still fits', () => {
    const state = zillowState(propertyLinks(LOT_51, MAP.lots['49'], MAP.aerial)[0].href);
    expect(state.mapZoom).toBe(18);
  });

  it('should open Zillow on the whole neighborhood when the lot is not traced', () => {
    const [zillow] = propertyLinks({ street: 'Sandstone Point Trail', houseNumber: '', taxMap: '003-50-01-120.00' }, undefined, MAP.aerial);
    const state = zillowState(zillow.href);
    expect(state.mapZoom).toBe(16);
    expect(zillow.title).toContain('neighborhood');
  });

  it('should send Realtor.com to the house with a house number, the street without, and the tax link the map number', () => {
    const withNumber = propertyLinks(LOT_51, MAP.lots['51'], MAP.aerial);
    expect(withNumber[1].href).toBe('https://www.realtor.com/realestateandhomes-search/143-Sunset-Cove-Trail_Monticello_KY_42633');
    expect(withNumber[2]).toMatchObject({ href: TAX_SEARCH_URL, mapNumber: '003-50-01-051.00' });
    expect(withNumber[0].mapNumber).toBeUndefined();
    const street = propertyLinks({ street: ' Sandstone Point Trail ', houseNumber: '', taxMap: '' }, undefined, MAP.aerial);
    expect(street[1].href).toBe('https://www.realtor.com/realestateandhomes-search/Sandstone-Point-Trail_Monticello_KY_42633');
  });

  it('should fall back to Zillow\'s address search before the shapes load, dropping characters that would break the link', () => {
    const [zillow] = propertyLinks({ street: 'Oak/../"Trail"?x=1', houseNumber: '7', taxMap: '' });
    expect(zillow.href).toBe('https://www.zillow.com/homes/7-OakTrailx1,-Monticello,-KY-42633_rb/');
    expect(propertyLinks({ street: '', houseNumber: '', taxMap: '' })).toEqual([]);
  });
});
