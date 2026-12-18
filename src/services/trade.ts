/**
 * Client for the official PoE2 trade site API (pathofexile.com/api/trade2).
 *
 * This API needs no login but is not part of GGG's documented developer API, so it may
 * change without notice. Its per-IP limits are strict and exceeding them causes lockouts
 * of up to an hour, so every request goes through a limiter that follows the
 * X-Rate-Limit-* response headers. Read-only: this module only searches listings.
 */

import { USER_AGENT } from './http.js';
import { getNinjaExchangeOverview } from './ninja.js';

const TRADE_API = 'https://www.pathofexile.com/api/trade2';
const TRADE_SITE = 'https://www.pathofexile.com/trade2/search/poe2';

/** The fetch endpoint accepts at most 10 listing IDs per request. */
export const MAX_FETCH_IDS = 10;

const STATS_TTL_MS = 24 * 60 * 60 * 1000;
const SEARCH_TTL_MS = 5 * 60 * 1000;
const RATES_TTL_MS = 15 * 60 * 1000;

// ─── Rate limiting ────────────────────────────────────────────────────

interface LimitWindow {
  max: number;
  periodMs: number;
  hits: number[];
}

/** Parse "5:10:60,15:60:300" into numeric triples. */
function parseTriples(header: string | null): number[][] {
  if (!header) return [];
  return header
    .split(',')
    .map((part) => part.split(':').map(Number))
    .filter((t) => t.length === 3 && t.every(Number.isFinite));
}

/**
 * Multi-window limiter that starts from known limits and then follows the server's headers,
 * including usage by other clients on the same IP (e.g. the trade site in a browser).
 * Short waits are slept through; long ones throw, so a tool call never hangs.
 */
export class TradeRateLimiter {
  private windows: LimitWindow[];
  private blockedUntil = 0;
  private queue: Promise<void> = Promise.resolve();

  /**
   * @param policy - Initial limits in header format: "max:periodSeconds:penaltySeconds,..."
   * @param maxWaitMs - Throw instead of sleeping when the wait would be longer than this
   */
  constructor(
    policy: string,
    private maxWaitMs = 15_000,
  ) {
    this.windows = parseTriples(policy).map(([max, period]) => ({
      max: max!,
      periodMs: period! * 1000,
      hits: [],
    }));
  }

  /** Milliseconds until another request is allowed. */
  private delay(now: number): number {
    let wait = Math.max(0, this.blockedUntil - now);
    for (const w of this.windows) {
      w.hits = w.hits.filter((t) => now - t < w.periodMs);
      if (w.hits.length >= w.max) {
        const mustExpire = w.hits[w.hits.length - w.max]!;
        wait = Math.max(wait, mustExpire + w.periodMs - now + 250);
      }
    }
    return wait;
  }

  /** Reserve a request slot, waiting briefly if needed. Calls are served in order. */
  acquire(): Promise<void> {
    const run = this.queue.then(async () => {
      const wait = this.delay(Date.now());
      if (wait > this.maxWaitMs) {
        throw new Error(
          `Trade API rate limit reached. Try again in ${Math.ceil(wait / 1000)} seconds.`,
        );
      }
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const now = Date.now();
      for (const w of this.windows) w.hits.push(now);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Update limits and usage from response headers. */
  update(res: { status: number; headers: Headers }): void {
    const now = Date.now();
    const rules = (res.headers.get('x-rate-limit-rules') ?? '').split(',').filter(Boolean);
    const next: LimitWindow[] = [];

    for (const rule of rules) {
      const name = `x-rate-limit-${rule.trim().toLowerCase()}`;
      const states = parseTriples(res.headers.get(`${name}-state`));
      for (const [max, period] of parseTriples(res.headers.get(name))) {
        const periodMs = period! * 1000;
        const known = this.windows.find((w) => w.periodMs === periodMs);
        const hits = known ? known.hits.filter((t) => now - t < periodMs) : [];
        const state = states.find((s) => s[1] === period);
        while (state && hits.length < Math.min(state[0]!, max!)) hits.push(now);
        if (state && state[2]! > 0) {
          this.blockedUntil = Math.max(this.blockedUntil, now + state[2]! * 1000);
        }
        next.push({ max: max!, periodMs, hits });
      }
    }
    if (next.length > 0) this.windows = next;

    if (res.status === 429) {
      const retryAfter = Number(res.headers.get('retry-after')) || 60;
      this.blockedUntil = Math.max(this.blockedUntil, now + retryAfter * 1000);
    }
  }
}

// Limits observed from the API on 2026-12-18; response headers override them.
const searchLimiter = new TradeRateLimiter('5:10:60,15:60:300,30:300:1800,600:21600:3600');
const fetchLimiter = new TradeRateLimiter('12:4:10,16:12:300,50:300:300,1000:21600:1800');

async function tradeRequest<T>(
  url: string,
  limiter: TradeRateLimiter | null,
  body?: unknown,
): Promise<T> {
  if (limiter) await limiter.acquire();
  const res = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  limiter?.update(res);

  if (res.status === 429) {
    const seconds = res.headers.get('retry-after') ?? '60';
    throw new Error(`Trade API rate limit reached. Try again in ${seconds} seconds.`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let message = text.slice(0, 200);
    try {
      message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message;
    } catch {
      // Not JSON; keep the excerpt
    }
    throw new Error(`Trade API returned HTTP ${res.status}: ${message}`);
  }
  return res.json() as Promise<T>;
}

// ─── Stat lookup ──────────────────────────────────────────────────────

/** A searchable stat on the trade site. */
export interface TradeStat {
  id: string;
  text: string;
  type: string;
}

let statsCache: { at: number; stats: TradeStat[] } | null = null;
const searchCache = new Map<string, { at: number; data: TradeSearchResponse }>();
const ratesCache = new Map<string, { at: number; rates: Record<string, number> }>();

/** Clear all in-memory trade caches (for tests). */
export function clearTradeCaches(): void {
  statsCache = null;
  searchCache.clear();
  ratesCache.clear();
}

/** Fetch all searchable stats (cached for a day). */
export async function getTradeStats(): Promise<TradeStat[]> {
  if (statsCache && Date.now() - statsCache.at < STATS_TTL_MS) return statsCache.stats;
  const data = await tradeRequest<{ result: Array<{ entries: TradeStat[] }> }>(
    `${TRADE_API}/data/stats`,
    null,
  );
  const stats = data.result.flatMap((group) => group.entries);
  statsCache = { at: Date.now(), stats };
  return stats;
}

const STAT_ALIASES: Record<string, string> = {
  life: 'maximum life',
  mana: 'maximum mana',
  'energy shield': 'maximum energy shield',
  'all resistance': 'all elemental resistances',
  'all resistances': 'all elemental resistances',
  'movement speed': 'increased movement speed',
  'attack speed': 'increased attack speed',
};

/** Reduce stat text to a comparable form: "+#% total to Cold Resistance" → "cold resistance". */
export function normalizeStatText(text: string): string {
  const base = text
    .toLowerCase()
    .replace(/[+-]?\d+(?:\.\d+)?/g, ' ')
    .replace(/[+#%]/g, ' ')
    .replace(/\btotal\b/g, ' ')
    .replace(/\bres\b/g, 'resistance')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^to /, '');
  return STAT_ALIASES[base] ?? base;
}

const LOCAL_SUFFIX = ' (local)';

/** Whether a stat is local (modifies the item itself) on the given trade category. */
function isLocalStat(normalized: string, category?: string): boolean {
  if (category?.startsWith('weapon')) return /attack speed|accuracy/.test(normalized);
  if (category?.startsWith('armour') && category !== 'armour.quiver') {
    return /armour|evasion|energy shield|block/.test(normalized);
  }
  return false;
}

/** List stats whose text contains every word of the query, shortest first. */
export function searchTradeStats(stats: TradeStat[], query: string, limit = 15): TradeStat[] {
  const words = normalizeStatText(query).split(' ').filter(Boolean);
  if (words.length === 0) return [];
  return stats
    .filter((s) => {
      const text = s.text.toLowerCase();
      return words.every((w) => text.includes(w));
    })
    .sort((a, b) => a.text.length - b.text.length)
    .slice(0, limit);
}

/**
 * Resolve a stat ID or mod text to trade stat IDs.
 * Local variants win on gear where they apply, then pseudo totals (which add up every
 * source on the item), then explicit, then other domains.
 * Several IDs are returned only when the site lists identical text more than once.
 * @param category - Trade category ID, e.g. "armour.helmet"
 * @throws Error listing close matches when nothing matches exactly
 */
export function resolveTradeStat(stats: TradeStat[], input: string, category?: string): string[] {
  const trimmed = input.trim();
  if (stats.some((s) => s.id === trimmed)) return [trimmed];

  const wanted = normalizeStatText(trimmed);
  const exact = stats.filter((s) => normalizeStatText(s.text) === wanted);
  const local = isLocalStat(wanted, category)
    ? stats.filter(
        (s) => s.type === 'explicit' && normalizeStatText(s.text) === wanted + LOCAL_SUFFIX,
      )
    : [];

  const match = [
    local,
    ...['pseudo', 'explicit', 'implicit', exact[0]?.type].map((type) =>
      exact.filter((s) => s.type === type),
    ),
  ].find((group) => group.length > 0);
  if (match) return match.map((s) => s.id);

  const near = searchTradeStats(stats, trimmed, 8).map((s) => `- ${s.text} (${s.id})`);
  throw new Error(
    `No trade stat matches "${input}".` +
      (near.length > 0
        ? ` Close matches:\n${near.join('\n')}`
        : ' Use poe2_trade_stats to find the right wording.'),
  );
}

// ─── Currency conversion ──────────────────────────────────────────────

/**
 * Chaos value of one unit of each main currency, keyed by trade currency ID.
 * @returns Empty object if poe.ninja has no usable rates
 */
export async function getChaosValues(league: string): Promise<Record<string, number>> {
  const hit = ratesCache.get(league);
  if (hit && Date.now() - hit.at < RATES_TTL_MS) return hit.rates;

  const { core } = await getNinjaExchangeOverview(league, 'Currency');
  const perPrimary: Record<string, number> = { ...core.rates, [core.primary]: 1 };
  const chaos = perPrimary['chaos'];
  if (!chaos) return {};

  const rates: Record<string, number> = {};
  for (const [id, amount] of Object.entries(perPrimary)) {
    if (amount > 0) rates[id] = chaos / amount;
  }
  ratesCache.set(league, { at: Date.now(), rates });
  return rates;
}

// ─── Search ───────────────────────────────────────────────────────────

interface Range {
  min?: number;
  max?: number;
}

/** Sort keys accepted by the trade API. */
export type TradeSort = 'price' | 'ar' | 'ev' | 'es' | 'dps' | 'pdps' | 'edps';

/** Search criteria, with stats already resolved to IDs. */
export interface TradeCriteria {
  category?: string;
  baseType?: string;
  name?: string;
  rarity?: string;
  stats?: Array<{ ids: string[] } & Range>;
  /** Equipment property minimums, keyed by trade filter ID (ar, ev, es, dps, ...). */
  equipment?: Record<string, number | undefined>;
  maxLevel?: number;
  /** Price range. Without a currency the API compares in exalted-orb equivalent. */
  price?: Range & { currency?: string };
  instantBuyout?: boolean;
  sort?: TradeSort;
}

interface TradeSearchResponse {
  id: string;
  total: number;
  result: string[];
}

/** Keep only the bounds that are set. */
function range({ min, max }: Range): Range {
  return { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) };
}

/** Build the JSON body for a trade search. */
export function buildTradeQuery(c: TradeCriteria): Record<string, unknown> {
  const filters: Record<string, unknown> = {};

  const type: Record<string, unknown> = {};
  if (c.category) type['category'] = { option: c.category };
  if (c.rarity) type['rarity'] = { option: c.rarity };
  if (Object.keys(type).length > 0) filters['type_filters'] = { filters: type };

  const equipment = Object.entries(c.equipment ?? {}).filter(([, min]) => min !== undefined);
  if (equipment.length > 0) {
    filters['equipment_filters'] = {
      filters: Object.fromEntries(equipment.map(([id, min]) => [id, { min }])),
    };
  }
  if (c.maxLevel !== undefined) {
    filters['req_filters'] = { filters: { lvl: { max: c.maxLevel } } };
  }
  if (c.price) {
    const { currency } = c.price;
    filters['trade_filters'] = {
      filters: { price: { ...(currency ? { option: currency } : {}), ...range(c.price) } },
    };
  }

  const all = c.stats ?? [];
  const toFilter = (id: string, s: Range) => ({ id, value: range(s) });
  const groups: unknown[] = [
    {
      type: 'and',
      filters: all.filter((s) => s.ids.length === 1).map((s) => toFilter(s.ids[0]!, s)),
    },
    // Identical text under several IDs: any one of them may match
    ...all
      .filter((s) => s.ids.length > 1)
      .map((s) => ({
        type: 'count',
        value: { min: 1 },
        filters: s.ids.map((id) => toFilter(id, s)),
      })),
  ];

  const sort = c.sort ?? 'price';
  return {
    query: {
      status: { option: c.instantBuyout === false ? 'available' : 'securable' },
      ...(c.name ? { name: c.name } : {}),
      ...(c.baseType ? { type: c.baseType } : {}),
      stats: groups,
      filters,
    },
    sort: { [sort]: sort === 'price' ? 'asc' : 'desc' },
  };
}

/** A mod line on a listed item. */
export interface TradeMod {
  text: string;
  kind: string;
  /** Affix tier as shown on the trade site, e.g. "P3". */
  tier: string | null;
}

/** A normalized trade listing. Seller details are deliberately left out. */
export interface TradeListing {
  name: string;
  baseType: string;
  rarity: string;
  itemLevel: number;
  requiredLevel: number | null;
  corrupted: boolean;
  price: { amount: number; currency: string } | null;
  listedAt: string | null;
  properties: Partial<Record<(typeof PROPERTY_KEYS)[number], number>>;
  mods: TradeMod[];
}

type RawMod = string | { description: string; mods?: Array<{ tier?: string }> };

interface RawListing {
  listing: { indexed?: string; price?: { amount: number; currency: string } | null };
  item: {
    name?: string;
    baseType?: string;
    typeLine: string;
    rarity?: string;
    ilvl?: number;
    corrupted?: boolean;
    requirements?: Array<{ name: string; values: Array<[string, number]> }>;
    extended?: Record<string, unknown>;
    [key: string]: unknown;
  };
}

/** Resolve trade text markup: "[Resistances|Chaos Resistance]" → "Chaos Resistance". */
export function cleanTradeText(text: string): string {
  return text.replace(/\[(?:[^\]|]*\|)?([^\]|]*)\]/g, '$1');
}

const MOD_KINDS = ['enchant', 'rune', 'implicit', 'fractured', 'explicit', 'desecrated', 'crafted'];
const PROPERTY_KEYS = ['ar', 'ev', 'es', 'dps', 'pdps', 'edps'] as const;

/** Convert a raw API listing into a TradeListing. */
export function parseTradeListing({ item, listing }: RawListing): TradeListing {
  const mods = MOD_KINDS.flatMap((kind) =>
    ((item[`${kind}Mods`] as RawMod[] | undefined) ?? []).map((mod) => ({
      text: cleanTradeText(typeof mod === 'string' ? mod : mod.description),
      kind,
      tier: typeof mod === 'string' ? null : mod.mods?.[0]?.tier || null,
    })),
  );

  const properties: TradeListing['properties'] = {};
  for (const key of PROPERTY_KEYS) {
    const value = item.extended?.[key];
    if (typeof value === 'number' && value > 0) properties[key] = value;
  }

  const level = item.requirements?.find((r) => r.name === 'Level')?.values[0]?.[0];
  const { price } = listing;
  return {
    name: item.name ?? '',
    baseType: item.baseType ?? item.typeLine,
    rarity: item.rarity ?? '',
    itemLevel: item.ilvl ?? 0,
    requiredLevel: level ? parseInt(level, 10) : null,
    corrupted: item.corrupted ?? false,
    price: price ? { amount: price.amount, currency: price.currency } : null,
    listedAt: listing.indexed ?? null,
    properties,
    mods,
  };
}

/** Result of a trade search. */
export interface TradeSearchResult {
  total: number;
  /** Trade site page for this search, where the user can buy. */
  url: string;
  listings: TradeListing[];
}

/**
 * Search trade listings and fetch details for the first few.
 * Costs one search and at most one fetch request; identical searches are cached for 5 minutes.
 * @param limit - Listings to fetch (1-10)
 */
export async function searchTrade(
  league: string,
  criteria: TradeCriteria,
  limit = 5,
): Promise<TradeSearchResult> {
  const body = buildTradeQuery(criteria);
  const leaguePath = encodeURIComponent(league);
  const key = `${league}|${JSON.stringify(body)}`;

  const hit = searchCache.get(key);
  let search: TradeSearchResponse;
  if (hit && Date.now() - hit.at < SEARCH_TTL_MS) {
    search = hit.data;
  } else {
    search = await tradeRequest<TradeSearchResponse>(
      `${TRADE_API}/search/poe2/${leaguePath}`,
      searchLimiter,
      body,
    );
    searchCache.set(key, { at: Date.now(), data: search });
  }

  const url = `${TRADE_SITE}/${leaguePath}/${encodeURIComponent(search.id)}`;
  const ids = search.result.slice(0, Math.min(limit, MAX_FETCH_IDS));
  if (ids.length === 0) return { total: search.total, url, listings: [] };

  const fetched = await tradeRequest<{ result: Array<RawListing | null> }>(
    `${TRADE_API}/fetch/${ids.join(',')}?query=${encodeURIComponent(search.id)}&realm=poe2`,
    fetchLimiter,
  );
  return {
    total: search.total,
    url,
    // Listings removed since the search come back as null
    listings: fetched.result.filter((r): r is RawListing => r !== null).map(parseTradeListing),
  };
}
