import { describe, it, expect } from 'vitest';
// @ts-expect-error plain browser module without type declarations
import { propertyLinks, TAX_SEARCH_URL } from '../site/js/property-links.js';

describe('propertyLinks', () => {
  it('should point Zillow and Realtor.com at the house when the house number is known', () => {
    const links = propertyLinks({ street: 'Sunset Cove Trail', houseNumber: '143', taxMap: '003-50-01-051.00' });
    expect(links.map((link: { label: string }) => link.label)).toEqual(['Zillow', 'Realtor.com', 'Tax bill']);
    expect(links[0].href).toBe('https://www.zillow.com/homes/143-Sunset-Cove-Trail,-Monticello,-KY-42633_rb/');
    expect(links[1].href).toBe('https://www.realtor.com/realestateandhomes-search/143-Sunset-Cove-Trail_Monticello_KY_42633');
    expect(links[2]).toMatchObject({ href: TAX_SEARCH_URL, mapNumber: '003-50-01-051.00' });
    expect(links[0].mapNumber).toBeUndefined();
  });

  it('should point at the street when the house number is blank', () => {
    const links = propertyLinks({ street: ' Sandstone Point Trail ', houseNumber: '', taxMap: '003-50-01-001.00' });
    expect(links[0].href).toBe('https://www.zillow.com/homes/Sandstone-Point-Trail,-Monticello,-KY-42633_rb/');
    expect(links[1].href).toBe('https://www.realtor.com/realestateandhomes-search/Sandstone-Point-Trail_Monticello_KY_42633');
  });

  it('should drop characters that would break out of the link, and give no links for a lot with no records', () => {
    const [zillow] = propertyLinks({ street: 'Oak/../"Trail"?x=1', houseNumber: '7', taxMap: '' });
    expect(zillow.href).toBe('https://www.zillow.com/homes/7-OakTrailx1,-Monticello,-KY-42633_rb/');
    expect(propertyLinks({ street: '', houseNumber: '', taxMap: '' })).toEqual([]);
  });
});
