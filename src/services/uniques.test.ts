import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  searchUniquePrices,
  lookupUniquePrice,
  mapItemClassToUniqueCategory,
  getNinjaUniqueOverview,
  clearUniquePriceCache,
} from './uniques.js';

const overview = {
  core: { rates: { exalted: 220, chaos: 20 }, primary: 'divine', secondary: 'chaos' },
  lines: [
    { name: 'Blood Price', baseType: 'Fierce Greathelm', primaryValue: 0.5, listingCount: 4000 },
    {
      name: 'Blood Price',
      baseType: 'Runemastered Fierce Greathelm',
      primaryValue: 2,
      listingCount: 90,
    },
    { name: 'Constricting Command', baseType: 'Viper Cap', primaryValue: 0.25, listingCount: 2600 },
    {
      name: 'Constricting Command',
      baseType: 'Viper Cap',
      primaryValue: 9,
      listingCount: 5000,
      corrupted: true,
    },
  ],
};

function stubFetch(body: unknown = overview) {
  const fn = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(body) });
  vi.stubGlobal('fetch', fn);
  return fn;
}

beforeEach(() => {
  vi.restoreAllMocks();
  clearUniquePriceCache();
});

describe('getNinjaUniqueOverview', () => {
  it('requests the poe.ninja stash overview for the mapped type', async () => {
    const fetchFn = stubFetch();

    await getNinjaUniqueOverview('accessory', 'Conquerors of Wraeclast');

    expect(fetchFn).toHaveBeenCalledWith(
      'https://poe.ninja/poe2/api/economy/stash/current/item/overview?league=Conquerors%20of%20Wraeclast&type=UniqueAccessories',
      expect.any(Object),
    );
  });

  it('caches responses per league and type', async () => {
    const fetchFn = stubFetch();

    await getNinjaUniqueOverview('armour', 'L');
    await getNinjaUniqueOverview('armour', 'L');
    await getNinjaUniqueOverview('weapon', 'L');

    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});

describe('searchUniquePrices', () => {
  it('matches by partial name and converts divine values to chaos', async () => {
    stubFetch();

    const results = await searchUniquePrices('armour', 'blood', 'L');

    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      name: 'Blood Price',
      baseType: 'Fierce Greathelm',
      chaos: 10,
      volume: 4000,
      category: 'armour',
    });
    expect(results[1]!.chaos).toBe(40);
  });

  it('matches by base type', async () => {
    stubFetch();
    const results = await searchUniquePrices('armour', 'viper', 'L');
    expect(results.every((r) => r.name === 'Constricting Command')).toBe(true);
  });

  it('returns an empty list for unknown categories without fetching', async () => {
    const fetchFn = stubFetch();
    expect(await searchUniquePrices('nonsense', 'x', 'L')).toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('uses values as-is when chaos is the primary currency', async () => {
    stubFetch({
      core: { rates: {}, primary: 'chaos', secondary: 'divine' },
      lines: [{ name: 'X', baseType: 'Y', primaryValue: 7, listingCount: 1 }],
    });
    const [r] = await searchUniquePrices('jewel', 'x', 'L');
    expect(r!.chaos).toBe(7);
  });
});

describe('lookupUniquePrice', () => {
  it('picks the most-listed non-corrupted variant', async () => {
    stubFetch();

    expect(await lookupUniquePrice('Blood Price', 'Helmets', 'L')).toEqual({
      chaos: 10,
      volume: 4000,
    });
    expect(await lookupUniquePrice('constricting command', 'Helmets', 'L')).toEqual({
      chaos: 5,
      volume: 2600,
    });
  });

  it('returns null for unknown names and unmapped classes', async () => {
    stubFetch();
    expect(await lookupUniquePrice('Nope', 'Helmets', 'L')).toBeNull();
    expect(await lookupUniquePrice('Blood Price', 'Stackable Currency', 'L')).toBeNull();
  });

  it('returns null when the request fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, text: () => '' }));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await lookupUniquePrice('Blood Price', 'Helmets', 'L')).toBeNull();
  });
});

describe('mapItemClassToUniqueCategory', () => {
  it.each([
    ['Helmets', 'armour'],
    ['Body Armours', 'armour'],
    ['Bucklers', 'armour'],
    ['Foci', 'armour'],
    ['Focus', 'armour'],
    ['Two Hand Swords', 'weapon'],
    ['Talismans', 'weapon'],
    ['Rings', 'accessory'],
    ['Belts', 'accessory'],
    ['Jewels', 'jewel'],
    ['Life Flasks', 'flask'],
    ['Charms', 'charm'],
    ['Stackable Currency', null],
  ])('maps "%s" to %s', (itemClass, expected) => {
    expect(mapItemClassToUniqueCategory(itemClass)).toBe(expected);
  });
});
