import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./ninja.js', () => ({ getNinjaExchangeOverview: vi.fn() }));

import { getNinjaExchangeOverview } from './ninja.js';
import {
  TradeRateLimiter,
  buildTradeQuery,
  cleanTradeText,
  clearTradeCaches,
  getChaosValues,
  normalizeStatText,
  parseTradeListing,
  resolveTradeStat,
  searchTrade,
  searchTradeStats,
  type TradeStat,
} from './trade.js';

const STATS: TradeStat[] = [
  { id: 'pseudo.pseudo_total_life', text: '+# total maximum Life', type: 'pseudo' },
  {
    id: 'pseudo.pseudo_total_cold_resistance',
    text: '+#% total to Cold Resistance',
    type: 'pseudo',
  },
  { id: 'explicit.life', text: '# to maximum Life', type: 'explicit' },
  { id: 'explicit.life_pct', text: '#% increased maximum Life', type: 'explicit' },
  { id: 'explicit.armour', text: '# to Armour', type: 'explicit' },
  { id: 'explicit.armour_local', text: '# to Armour (Local)', type: 'explicit' },
  { id: 'explicit.as', text: '#% increased Attack Speed', type: 'explicit' },
  { id: 'explicit.as_local', text: '#% increased Attack Speed (Local)', type: 'explicit' },
  { id: 'explicit.crit_a', text: '#% increased Critical Hit Chance', type: 'explicit' },
  { id: 'explicit.crit_b', text: '#% increased Critical Hit Chance', type: 'explicit' },
  { id: 'rune.bonded', text: 'Bonded: # to Spirit', type: 'rune' },
];

beforeEach(() => {
  vi.clearAllMocks();
  clearTradeCaches();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('normalizeStatText', () => {
  it.each([
    ['+#% total to Cold Resistance', 'cold resistance'],
    ['+30% to Cold Resistance', 'cold resistance'],
    ['cold res', 'cold resistance'],
    ['Life', 'maximum life'],
    ['Leech 6.07% of Physical Attack Damage as Mana', 'leech of physical attack damage as mana'],
  ])('reduces "%s" to "%s"', (input, expected) => {
    expect(normalizeStatText(input)).toBe(expected);
  });
});

describe('resolveTradeStat', () => {
  it('passes stat IDs through', () => {
    expect(resolveTradeStat(STATS, 'explicit.life')).toEqual(['explicit.life']);
  });

  it('prefers pseudo totals over explicit mods', () => {
    expect(resolveTradeStat(STATS, '+80 to maximum Life')).toEqual(['pseudo.pseudo_total_life']);
  });

  it('keeps "increased" mods separate from flat ones', () => {
    expect(resolveTradeStat(STATS, '10% increased maximum life')).toEqual(['explicit.life_pct']);
  });

  it.each([
    ['armour', 'armour.helmet', 'explicit.armour_local'],
    ['armour', 'accessory.belt', 'explicit.armour'],
    ['attack speed', 'weapon.twosword', 'explicit.as_local'],
    ['attack speed', 'armour.gloves', 'explicit.as'],
    ['armour', undefined, 'explicit.armour'],
  ])('resolves "%s" on %s to %s', (stat, category, expected) => {
    expect(resolveTradeStat(STATS, stat, category)).toEqual([expected]);
  });

  it('returns every ID when the site lists identical text twice', () => {
    expect(resolveTradeStat(STATS, 'increased critical hit chance')).toEqual([
      'explicit.crit_a',
      'explicit.crit_b',
    ]);
  });

  it('lists close matches when nothing matches exactly', () => {
    expect(() => resolveTradeStat(STATS, 'bonded spirit')).toThrow('Bonded: # to Spirit');
    expect(() => resolveTradeStat(STATS, 'xyzzy')).toThrow('poe2_trade_stats');
  });
});

describe('searchTradeStats', () => {
  it('requires every word and respects the limit', () => {
    expect(searchTradeStats(STATS, 'critical chance').map((s) => s.id)).toEqual([
      'explicit.crit_a',
      'explicit.crit_b',
    ]);
    expect(searchTradeStats(STATS, 'increased', 2)).toHaveLength(2);
    expect(searchTradeStats(STATS, '+#%')).toEqual([]);
  });
});

describe('getChaosValues', () => {
  it('derives chaos value per unit from divine-based rates and caches it', async () => {
    vi.mocked(getNinjaExchangeOverview).mockResolvedValue({
      core: {
        items: [],
        rates: { exalted: 200, chaos: 20 },
        primary: 'divine',
        secondary: 'chaos',
      },
      lines: [],
    });

    expect(await getChaosValues('L')).toEqual({ divine: 20, chaos: 1, exalted: 0.1 });
    await getChaosValues('L');
    expect(getNinjaExchangeOverview).toHaveBeenCalledTimes(1);
  });
});

describe('buildTradeQuery', () => {
  it('builds filters and omits unset bounds', () => {
    const body = buildTradeQuery({
      category: 'armour.helmet',
      baseType: 'Fierce Greathelm',
      rarity: 'rare',
      stats: [
        { ids: ['a'], min: 80 },
        { ids: ['b', 'c'], min: 1, max: 5 },
      ],
      equipment: { ar: 400, ev: undefined },
      maxLevel: 78,
      price: { max: 90 },
    });

    expect(body).toEqual({
      query: {
        status: { option: 'securable' },
        type: 'Fierce Greathelm',
        stats: [
          { type: 'and', filters: [{ id: 'a', value: { min: 80 } }] },
          {
            type: 'count',
            value: { min: 1 },
            filters: [
              { id: 'b', value: { min: 1, max: 5 } },
              { id: 'c', value: { min: 1, max: 5 } },
            ],
          },
        ],
        filters: {
          type_filters: {
            filters: { category: { option: 'armour.helmet' }, rarity: { option: 'rare' } },
          },
          equipment_filters: { filters: { ar: { min: 400 } } },
          req_filters: { filters: { lvl: { max: 78 } } },
          trade_filters: { filters: { price: { max: 90 } } },
        },
      },
      sort: { price: 'asc' },
    });
  });

  it('sorts properties descending and can include in-person listings', () => {
    const body = buildTradeQuery({ category: 'weapon', sort: 'dps', instantBuyout: false });
    expect(body).toMatchObject({
      query: { status: { option: 'available' } },
      sort: { dps: 'desc' },
    });
  });
});

const rawListing = {
  listing: {
    indexed: '2026-12-17T07:10:41Z',
    price: { type: '~b/o', amount: 1, currency: 'chaos' },
    account: { name: 'Seller#1234' },
  },
  item: {
    name: 'Corruption Shelter',
    typeLine: 'Magus Tiara',
    baseType: 'Magus Tiara',
    rarity: 'Rare',
    ilvl: 76,
    note: '~b/o 1 chaos',
    requirements: [{ name: 'Level', values: [['61', 0]] as Array<[string, number]> }],
    runeMods: ['+13% to [Resistances|Chaos Resistance]'],
    explicitMods: [{ description: '+135 to maximum Life', mods: [{ tier: 'P3' }] }],
    extended: { es: 181, es_aug: true },
  },
};

describe('parseTradeListing', () => {
  it('normalizes mods, properties and price without seller details', () => {
    const listing = parseTradeListing(rawListing);

    expect(listing).toEqual({
      name: 'Corruption Shelter',
      baseType: 'Magus Tiara',
      rarity: 'Rare',
      itemLevel: 76,
      requiredLevel: 61,
      corrupted: false,
      price: { amount: 1, currency: 'chaos' },
      listedAt: '2026-12-17T07:10:41Z',
      properties: { es: 181 },
      mods: [
        { text: '+13% to Chaos Resistance', kind: 'rune', tier: null },
        { text: '+135 to maximum Life', kind: 'explicit', tier: 'P3' },
      ],
    });
    expect(JSON.stringify(listing)).not.toContain('Seller');
  });

  it('cleans both markup forms', () => {
    expect(cleanTradeText('[Gain] 5 [ItemRarity|Rarity of Items]')).toBe('Gain 5 Rarity of Items');
  });
});

describe('searchTrade', () => {
  const json = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), init);

  it('searches, fetches the first listings, and caches the search', async () => {
    const fetchFn = vi.fn(async (url: string) =>
      url.includes('/search/')
        ? json({ id: 'Q1', total: 3, result: ['x', 'y', 'z'] })
        : json({ result: [rawListing, null] }),
    );
    vi.stubGlobal('fetch', fetchFn);

    const result = await searchTrade('My League', { category: 'armour.helmet' }, 2);
    await searchTrade('My League', { category: 'armour.helmet' }, 2);

    expect(result.total).toBe(3);
    expect(result.url).toBe('https://www.pathofexile.com/trade2/search/poe2/My%20League/Q1');
    expect(result.listings).toHaveLength(1);
    const urls = fetchFn.mock.calls.map(([url]) => url);
    expect(urls.filter((u) => u.includes('/search/'))).toHaveLength(1);
    expect(urls[1]).toBe('https://www.pathofexile.com/api/trade2/fetch/x,y?query=Q1&realm=poe2');
  });

  it('skips the fetch when nothing matches', async () => {
    const fetchFn = vi.fn(async () => json({ id: 'Q2', total: 0, result: [] }));
    vi.stubGlobal('fetch', fetchFn);

    expect((await searchTrade('L', {})).listings).toEqual([]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('surfaces the API error message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({ error: { code: 2, message: 'Unknown item base type' } }, { status: 400 }),
      ),
    );
    await expect(searchTrade('L', { baseType: 'Nope' })).rejects.toThrow('Unknown item base type');
  });
});

describe('TradeRateLimiter', () => {
  const response = (headers: Record<string, string>, status = 200) => ({
    status,
    headers: new Headers(headers),
  });

  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('waits for a slot when the wait is short', async () => {
    const limiter = new TradeRateLimiter('2:10:60');
    await limiter.acquire();
    await limiter.acquire();

    let done = false;
    const third = limiter.acquire().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(9_000);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1_500);
    await third;
    expect(done).toBe(true);
  });

  it('throws instead of hanging when the wait is long', async () => {
    const limiter = new TradeRateLimiter('1:300:1800');
    await limiter.acquire();
    await expect(limiter.acquire()).rejects.toThrow('Try again in 301 seconds');
  });

  it('counts usage by other clients reported in headers', async () => {
    const limiter = new TradeRateLimiter('30:300:1800');
    await limiter.acquire();
    limiter.update(
      response({
        'x-rate-limit-rules': 'Ip',
        'x-rate-limit-ip': '30:300:1800',
        'x-rate-limit-ip-state': '30:300:0',
      }),
    );
    await expect(limiter.acquire()).rejects.toThrow('rate limit');
  });

  it('adopts limits changed by the server', async () => {
    const limiter = new TradeRateLimiter('30:300:1800');
    await limiter.acquire();
    limiter.update(
      response({
        'x-rate-limit-rules': 'Ip',
        'x-rate-limit-ip': '1:600:1800',
        'x-rate-limit-ip-state': '1:600:0',
      }),
    );
    await expect(limiter.acquire()).rejects.toThrow('rate limit');
  });

  it('honours Retry-After on 429 and recovers afterwards', async () => {
    const limiter = new TradeRateLimiter('5:10:60');
    limiter.update(response({ 'retry-after': '120' }, 429));
    await expect(limiter.acquire()).rejects.toThrow('Try again in 120 seconds');

    await vi.advanceTimersByTimeAsync(121_000);
    await expect(limiter.acquire()).resolves.toBeUndefined();
  });
});
