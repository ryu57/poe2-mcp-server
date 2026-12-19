import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { checkSupport, getGemDetails, type GemDetails, type GemEffect } from '../services/api.js';

const round = (value: number) => Math.round(value * 100) / 100;

/** Level values with a known meaning. Anything else is shown under its raw name. */
const LEVEL_LABELS: Record<string, (value: number) => string> = {
  levelRequirement: (v) => `requires level ${v}`,
  baseMultiplier: (v) => `${round(v * 100)}% of base attack damage`,
  attackSpeedMultiplier: (v) => `${round(100 + v)}% of base attack speed`,
  critChance: (v) => `${v}% base critical hit chance`,
  cooldown: (v) => `${v}s cooldown`,
  storedUses: (v) => `${v} stored use${v === 1 ? '' : 's'}`,
  manaMultiplier: (v) => `${round(100 + v)}% cost multiplier`,
  spiritReservationFlat: (v) => `reserves ${v} spirit`,
};

function formatEffect(effect: GemEffect): string[] {
  const lines = [`### ${effect.name || effect.id}`];
  if (effect.description) lines.push(effect.description);

  const facts = Object.entries(effect.levelData)
    .filter(([, value]) => value !== 0)
    .map(([key, value]) => LEVEL_LABELS[key]?.(value) ?? `${key} ${round(value)}`);
  for (const [resource, amount] of Object.entries(effect.costs)) {
    facts.push(`costs ${amount} ${resource.toLowerCase()}`);
  }
  // Attacks use the weapon's speed instead
  if (!effect.isSupport && effect.castTime && !effect.skillTypes.includes('Attack'))
    facts.push(`${effect.castTime}s base use time`);
  if (facts.length > 0) lines.push(`*${facts.join(', ')}*`);

  for (const set of effect.statSets) {
    if (effect.statSets.length > 1) {
      const multiplier =
        set.baseMultiplier === null ? '' : ` (${round(set.baseMultiplier * 100)}% of base damage)`;
      lines.push('', `**${set.label}**${multiplier}`);
    }
    lines.push(...set.stats.map((stat) => `- ${stat}`));
    if (set.internal.length > 0) lines.push(`- Internal: ${set.internal.join('; ')}`);
  }
  if (effect.quality.length > 0) lines.push(`- At 20% quality: ${effect.quality.join('; ')}`);

  if (effect.isSupport) {
    if (effect.requireSkillTypes.length > 0) {
      lines.push(`- Needs skill types: ${effect.requireSkillTypes.join(' ')}`);
    }
    if (effect.excludeSkillTypes.length > 0) {
      lines.push(`- Excludes skill types: ${effect.excludeSkillTypes.join(' ')}`);
    }
  } else {
    lines.push(`- Skill types: ${effect.skillTypes.join(', ')}`);
  }
  return lines;
}

function formatGem(gem: GemDetails): string[] {
  const facts = [
    gem.isSupport ? 'Support gem' : `Skill gem, level ${gem.level}`,
    ...(gem.tier !== null ? [`tier ${gem.tier}`] : []),
    ...(gem.tags ? [gem.tags] : []),
    ...(gem.weapons ? [`needs ${gem.weapons}`] : []),
  ];
  return [
    `## ${gem.name}`,
    `*${facts.join(' | ')}*`,
    '',
    ...gem.effects.flatMap((effect) => [...formatEffect(effect), '']),
  ];
}

/** Say which of a gem's skills each support works with. */
async function formatSupportCheck(gem: GemDetails, supports: string[]): Promise<string[]> {
  const lines = [`### Do these supports work with ${gem.name}?`];
  const skills = gem.effects.filter((e) => !e.isSupport);
  for (const name of supports) {
    try {
      const effect = (await getGemDetails(name)).flatMap((g) => g.effects).find((e) => e.isSupport);
      if (!effect) {
        lines.push(`- **${name}**: not a support gem`);
        continue;
      }
      const results = skills.map((skill) => {
        const { works, reason } = checkSupport(effect, skill);
        return `${skill.name} ${works ? 'yes' : `no (${reason})`}`;
      });
      lines.push(`- **${effect.name}**: ${results.join('; ')}`);
    } catch (error) {
      lines.push(`- **${name}**: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  lines.push('*Based on skill types only. Weapon limits and special cases are not checked.*', '');
  return lines;
}

export function registerGemTools(server: McpServer): void {
  // ── poe2_gem_data ──────────────────────────────────────────────────
  server.registerTool(
    'poe2_gem_data',
    {
      title: 'PoE2 Gem Data',
      description: `Exact numbers for a skill or support gem, from Path of Building's game data.

Use this to work out how a skill behaves or to estimate its damage. It shows things other sources
leave out: hidden skills a gem triggers, every part of a multi-part skill, internal flags
(e.g. never_shock), and the skill types that decide which supports work.

Args:
  - name (string): Gem name, e.g. "Charged Slash" or "Elemental Armament II"
  - level (number): Skill gem level (default: 20). Ignored for supports.
  - supports (array): Support gem names to check against this skill

Returns: Damage multipliers, costs, cooldowns and stats at that level, the 20% quality bonus, skill
types, and whether each listed support works.

Examples:
  - "What does Shock and Awe do at level 18?" → name="Shock and Awe", level=18
  - "Does Elemental Focus work on it?" → name="Shock and Awe", supports=["Elemental Focus"]`,
      inputSchema: {
        name: z.string().trim().min(1).describe('Skill or support gem name'),
        level: z.number().int().min(1).max(40).optional().describe('Skill gem level (default: 20)'),
        supports: z
          .array(z.string().trim().min(1))
          .max(10)
          .default([])
          .describe('Support gem names to check against this skill'),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ name, level, supports }) => {
      try {
        const lines: string[] = [];
        for (const gem of await getGemDetails(name, level)) {
          lines.push(...formatGem(gem));
          if (supports.length > 0 && !gem.isSupport) {
            lines.push(...(await formatSupportCheck(gem, supports)));
          }
        }
        return { content: [{ type: 'text', text: lines.join('\n').trimEnd() }] };
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to look up gem: ${msg}` }],
        };
      }
    },
  );
}
