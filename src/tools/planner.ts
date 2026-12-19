import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  findReachable,
  findRefunds,
  getPassiveTree,
  resolvePob2BuildsPath,
  type PobToolOptions,
  type RefundOption,
} from '../services/api.js';
import { formatCopyAge, resolveBuildInput } from './pob.js';

/** Refunding something that drags along more passives than this is never worth listing in full. */
const MAX_LISTED_LOSSES = 3;

function formatRefunds(refunds: RefundOption[] | null): string[] {
  const lines = ['### Refunds'];
  if (!refunds) {
    return [
      ...lines,
      '*This build does not include its class start, so refunds cannot be traced.*',
    ];
  }
  const describe = (r: RefundOption) => `**${r.name}**: ${r.stats.join('; ')}`;

  const free = refunds.filter((r) => r.alsoLost.length === 0);
  lines.push('**1 point each, no other passive is connected through them:**');
  lines.push(...(free.length > 0 ? free.map((r) => `- ${describe(r)}`) : ['- None']));

  const small = refunds.filter(
    (r) => r.alsoLost.length > 0 && r.alsoLost.length <= MAX_LISTED_LOSSES,
  );
  if (small.length > 0) {
    lines.push('', '**These take other passives with them:**');
    lines.push(...small.map((r) => `- ${describe(r)} (also loses ${r.alsoLost.join(', ')})`));
  }

  const vital = refunds.filter((r) => r.alsoLost.length > MAX_LISTED_LOSSES);
  if (vital.length > 0) {
    const names = vital.map((r) => `${r.name} (${r.alsoLost.length} others depend on it)`);
    lines.push('', `**Do not refund:** ${names.join(', ')}`);
  }
  return lines;
}

export function registerPlannerTools(server: McpServer, options?: PobToolOptions): void {
  const pob2BuildsPath = resolvePob2BuildsPath(options?.pob2BuildsPath);

  // ── poe2_passive_planner ───────────────────────────────────────────
  server.registerTool(
    'poe2_passive_planner',
    {
      title: 'PoE2 Passive Tree Planner',
      description: `Find the nearest useful passives for a build, what they cost, and what is safe to refund.

Uses the passives the character's class really gets, since some differ by class.

Args:
  - build (string): poe.ninja character page URL (poe2_character returns one), pobb.in URL,
    poe.ninja PoB URL, or local build name
  - search (array): Passive names or stat wording. A stat matches if it contains every word of a
    term, e.g. ["increased armour", "lightning damage"]. Use "jewel socket" for sockets.
  - max_points (number): Furthest passive to consider (default: 6)
  - limit (number): Passives to show (default: 15)
  - include_refunds (boolean): Also list what can be refunded (default: true)

Returns: Matching keystones, notables and jewel sockets, nearest first, with the point cost and the
combined stats of everything bought on the way. Costs are counted separately: two passives on the
same route cost less together. Check the copy age, because recent changes may be missing.

Examples:
  - "What armour nodes are near me?" → search=["increased armour", "armour also applies"]
  - "How many points to Iron Reflexes?" → search=["Iron Reflexes"], max_points=15`,
      inputSchema: {
        build: z
          .string()
          .trim()
          .min(1)
          .describe(
            'poe.ninja character page URL, pobb.in URL, poe.ninja PoB URL, or local build name',
          ),
        search: z
          .array(z.string().trim().min(2))
          .min(1)
          .max(10)
          .describe('Passive names or stat wording to look for'),
        max_points: z.number().int().min(1).max(30).default(6).describe('Furthest passive to show'),
        limit: z.number().int().min(1).max(40).default(15).describe('Passives to show'),
        include_refunds: z.boolean().default(true).describe('Also list what can be refunded'),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ build: input, search, max_points, limit, include_refunds }) => {
      try {
        const build = await resolveBuildInput(input, 'build', pob2BuildsPath);
        if (build.tree.allocatedNodes.length === 0) {
          throw new Error('This build has no allocated passives.');
        }
        const nodes = await getPassiveTree(build.tree.version);
        const { className, ascendancy, level } = build.metadata;
        const classes = ascendancy ? [className, ascendancy] : [className];

        const found = findReachable(build.tree, nodes, classes, search, max_points);
        const lines = [
          `## Passive plan: ${ascendancy ?? className} Lv${level}`,
          ...formatCopyAge(build),
          '',
          `### Within ${max_points} points: ${search.join(', ')}`,
        ];
        if (found.length === 0) {
          lines.push('*Nothing matches. Try other wording or a higher max_points.*');
        }
        for (const { name, stats, cost, totals } of found.slice(0, limit)) {
          lines.push(
            `- **${name}** (${cost} point${cost === 1 ? '' : 's'}): ${stats.join('; ') || 'no stats of its own'}`,
          );
          if (cost > 1) lines.push(`  - Total with the route: ${totals.join('; ')}`);
        }
        if (found.length > limit) lines.push(`*${found.length - limit} more not shown.*`);

        if (include_refunds) {
          lines.push('', ...formatRefunds(findRefunds(build.tree, nodes, classes)));
        }
        return { content: [{ type: 'text', text: lines.join('\n') }] };
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to plan passives: ${msg}` }],
        };
      }
    },
  );
}
