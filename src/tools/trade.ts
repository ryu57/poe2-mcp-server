import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  getChaosValues,
  getTradeStats,
  resolveTradeStat,
  searchTrade,
  searchTradeStats,
  MAX_FETCH_IDS,
  type TradeCriteria,
  type TradeListing,
} from '../services/trade.js';
import { DEFAULT_LEAGUE, LeagueSchema } from '../constants.js';

/** Friendly slot names mapped to trade site category IDs. */
const CATEGORIES = {
  helmet: 'armour.helmet',
  body_armour: 'armour.chest',
  gloves: 'armour.gloves',
  boots: 'armour.boots',
  shield: 'armour.shield',
  buckler: 'armour.buckler',
  focus: 'armour.focus',
  quiver: 'armour.quiver',
  amulet: 'accessory.amulet',
  ring: 'accessory.ring',
  belt: 'accessory.belt',
  weapon: 'weapon',
  one_hand_sword: 'weapon.onesword',
  two_hand_sword: 'weapon.twosword',
  one_hand_axe: 'weapon.oneaxe',
  two_hand_axe: 'weapon.twoaxe',
  one_hand_mace: 'weapon.onemace',
  two_hand_mace: 'weapon.twomace',
  quarterstaff: 'weapon.warstaff',
  spear: 'weapon.spear',
  flail: 'weapon.flail',
  claw: 'weapon.claw',
  dagger: 'weapon.dagger',
  talisman: 'weapon.talisman',
  bow: 'weapon.bow',
  crossbow: 'weapon.crossbow',
  wand: 'weapon.wand',
  sceptre: 'weapon.sceptre',
  staff: 'weapon.staff',
  jewel: 'jewel',
  charm: 'flask.charm',
  life_flask: 'flask.life',
  mana_flask: 'flask.mana',
} as const;

const SORTS = {
  price: 'price',
  armour: 'ar',
  evasion: 'ev',
  energy_shield: 'es',
  dps: 'dps',
  physical_dps: 'pdps',
  elemental_dps: 'edps',
} as const;

/** Object keys as the non-empty tuple z.enum needs. */
function keysOf<K extends string>(obj: Record<K, unknown>): [K, ...K[]] {
  return Object.keys(obj) as [K, ...K[]];
}

const PROPERTY_LABELS = [
  ['ar', 'armour'],
  ['ev', 'evasion'],
  ['es', 'ES'],
  ['dps', 'DPS'],
  ['pdps', 'physical DPS'],
  ['edps', 'elemental DPS'],
] as const;

function formatPrice(price: TradeListing['price'], chaosValues: Record<string, number>): string {
  if (!price) return 'no price';
  const base = `${price.amount} ${price.currency}`;
  const unit = chaosValues[price.currency];
  if (price.currency === 'chaos' || unit === undefined) return base;
  return `${base} (~${(price.amount * unit).toFixed(1)} chaos)`;
}

function formatListing(
  item: TradeListing,
  index: number,
  chaosValues: Record<string, number>,
): string {
  const title = item.name ? `${item.name} (${item.baseType})` : item.baseType;
  const props = PROPERTY_LABELS.flatMap(([key, label]) => {
    const value = item.properties[key];
    return value === undefined ? [] : [`${Math.round(value)} ${label}`];
  });
  const details = [
    item.rarity,
    `item level ${item.itemLevel}`,
    item.requiredLevel ? `requires level ${item.requiredLevel}` : '',
    ...props,
    item.corrupted ? 'corrupted' : '',
    item.listedAt ? `listed ${item.listedAt.slice(0, 10)}` : '',
  ];
  const mods = item.mods.map((mod) => {
    const tags = [mod.kind === 'explicit' ? '' : mod.kind, mod.tier ?? ''].filter(Boolean);
    return `- ${mod.text}${tags.length > 0 ? ` (${tags.join(', ')})` : ''}`;
  });
  return [
    `### ${index}. ${title}: ${formatPrice(item.price, chaosValues)}`,
    details.filter(Boolean).join(', '),
    ...mods,
  ].join('\n');
}

function errorResult(prefix: string, error: unknown) {
  const msg = error instanceof Error ? error.message : String(error);
  return { isError: true, content: [{ type: 'text' as const, text: `${prefix}: ${msg}` }] };
}

const ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

export function registerTradeTools(server: McpServer): void {
  // ── poe2_trade_search ─────────────────────────────────────────────
  server.registerTool(
    'poe2_trade_search',
    {
      title: 'PoE2 Trade Search',
      description: `Search live item listings on the official Path of Exile 2 trade site.

Use this to find gear upgrades within a budget and to price-check rare items (search for
the item's important mods and look at the cheapest comparable listings).

Stats accept mod text ("maximum life", "+30% to Cold Resistance") or a trade stat ID. Totals
such as life, resistances and attributes count every source on the item; the life total appears
to include life from strength, so it can exceed the visible life mod. If a stat is not
recognized the error lists close matches; poe2_trade_stats searches the wording.

Budgets are in chaos and include listings priced in other currencies, converted at current rates.
Listed prices are asking prices, and the cheapest few can be mispriced or outdated.

The trade site allows only about 30 searches per 5 minutes, so prefer one well-chosen search
over many variations. This tool only searches: the user buys through the returned link.

Args:
  - category (string): Item slot, e.g. "helmet", "ring", "two_hand_sword"
  - base_type / name (string): Exact base type, or exact unique name
  - stats (array): Required mods, each {stat, min?, max?}
  - min_armour, min_evasion, min_energy_shield, min_dps, min_physical_dps (number)
  - max_level (number): Highest level requirement the character can equip
  - max_price_chaos / min_price_chaos (number): Budget in chaos
  - sort_by (string): "price" (cheapest first, default) or a property (highest first)
  - league (string): League name (default: "${DEFAULT_LEAGUE}")

Returns: Number of matches, the best listings with mods, tiers and prices, and a trade site link.

Example:
  - Helmet with 80+ life and 20%+ chaos resistance under 10 chaos → category="helmet",
    stats=[{stat:"maximum life",min:80},{stat:"chaos resistance",min:20}], max_price_chaos=10`,
      inputSchema: {
        category: z.enum(keysOf(CATEGORIES)).optional().describe('Item slot or weapon type'),
        base_type: z.string().optional().describe('Exact base type, e.g. "Fierce Greathelm"'),
        name: z.string().optional().describe('Exact unique item name, e.g. "Blood Price"'),
        rarity: z.enum(['normal', 'magic', 'rare', 'unique', 'nonunique']).optional(),
        stats: z
          .array(
            z.object({
              stat: z.string().min(1).describe('Mod text or trade stat ID'),
              min: z.number().optional(),
              max: z.number().optional(),
            }),
          )
          .max(12)
          .default([])
          .describe('Mods the item must have'),
        min_armour: z.number().optional(),
        min_evasion: z.number().optional(),
        min_energy_shield: z.number().optional(),
        min_dps: z.number().optional(),
        min_physical_dps: z.number().optional(),
        max_level: z.number().int().min(1).max(100).optional().describe('Max level requirement'),
        max_price_chaos: z.number().positive().optional().describe('Budget in chaos orbs'),
        min_price_chaos: z.number().nonnegative().optional(),
        instant_buyout_only: z
          .boolean()
          .default(true)
          .describe('Only instant-buyout listings; false also includes in-person trades'),
        sort_by: z.enum(keysOf(SORTS)).default('price'),
        limit: z.number().int().min(1).max(MAX_FETCH_IDS).default(5).describe('Listings to show'),
        league: LeagueSchema,
      },
      annotations: ANNOTATIONS,
    },
    async (args) => {
      try {
        if (!args.category && !args.base_type && !args.name && args.stats.length === 0) {
          throw new Error('Give at least one of category, base_type, name or stats.');
        }

        const category = args.category ? CATEGORIES[args.category] : undefined;
        const knownStats = args.stats.length > 0 ? await getTradeStats() : [];
        const stats = args.stats.map(({ stat, min, max }) => ({
          ids: resolveTradeStat(knownStats, stat, category),
          min,
          max,
        }));

        const chaosValues: Record<string, number> = await getChaosValues(args.league).catch(
          () => ({}),
        );
        const lines: string[] = [];
        let price: TradeCriteria['price'];
        if (args.max_price_chaos !== undefined || args.min_price_chaos !== undefined) {
          // Without a currency, the API compares prices in exalted-orb equivalent
          const chaosPerExalted = chaosValues['exalted'];
          const convert = (chaos?: number) =>
            chaos === undefined ? undefined : chaos / (chaosPerExalted ?? 1);
          price = { min: convert(args.min_price_chaos), max: convert(args.max_price_chaos) };
          if (!chaosPerExalted) {
            price.currency = 'chaos';
            lines.push('Exchange rates are unavailable, so only listings in chaos were searched.');
          }
        }

        const result = await searchTrade(
          args.league,
          {
            category,
            baseType: args.base_type,
            name: args.name,
            rarity: args.rarity,
            stats,
            equipment: {
              ar: args.min_armour,
              ev: args.min_evasion,
              es: args.min_energy_shield,
              dps: args.min_dps,
              pdps: args.min_physical_dps,
            },
            maxLevel: args.max_level,
            price,
            instantBuyout: args.instant_buyout_only,
            sort: SORTS[args.sort_by],
          },
          args.limit,
        );

        // The API caps its count at 10,000
        const total = result.total >= 10_000 ? '10,000+' : String(result.total);
        lines.unshift(
          `## Trade Search: ${args.league}`,
          `${total} match(es). [Open on the trade site](${result.url})`,
        );
        if (result.total === 0) {
          lines.push('', 'Nothing matches. Lower a minimum, drop a stat, or raise the budget.');
        }
        result.listings.forEach((item, i) => {
          lines.push('', formatListing(item, i + 1, chaosValues));
        });
        return { content: [{ type: 'text', text: lines.join('\n') }] };
      } catch (error) {
        return errorResult('Trade search failed', error);
      }
    },
  );

  // ── poe2_trade_stats ──────────────────────────────────────────────
  server.registerTool(
    'poe2_trade_stats',
    {
      title: 'PoE2 Trade Stat Lookup',
      description: `Find the exact wording and ID of item mods for poe2_trade_search.

Args:
  - query (string): Words the mod contains, e.g. "leech mana" or "bleeding duration"
  - limit (number): Max results (default: 15)

Returns: Matching stats with their IDs. Does not use up the trade search limit.`,
      inputSchema: {
        query: z.string().min(1).describe('Words the mod text contains'),
        limit: z.number().int().min(1).max(50).default(15),
      },
      annotations: ANNOTATIONS,
    },
    async ({ query, limit }) => {
      try {
        const matches = searchTradeStats(await getTradeStats(), query, limit);
        const text =
          matches.length === 0
            ? `No trade stats contain all the words in "${query}".`
            : matches.map((s) => `- ${s.text} [${s.type}]: \`${s.id}\``).join('\n');
        return { content: [{ type: 'text', text }] };
      } catch (error) {
        return errorResult('Trade stat lookup failed', error);
      }
    },
  );
}
