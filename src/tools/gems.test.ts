import { describe, it, expect, vi, beforeEach } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

vi.mock('../services/api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/api.js')>();
  return { ...actual, getGemDetails: vi.fn() };
});

import { getGemDetails, type GemDetails, type GemEffect } from '../services/api.js';
import { registerGemTools } from './gems.js';

type ToolHandler = (args: Record<string, unknown>) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}>;

function getHandler(): ToolHandler {
  const registerTool = vi.fn();
  registerGemTools({ registerTool } as unknown as McpServer);
  return registerTool.mock.calls[0]![2] as ToolHandler;
}

function effect(extra: Partial<GemEffect>): GemEffect {
  return {
    id: 'X',
    name: 'X',
    isSupport: false,
    description: '',
    castTime: 1,
    skillTypes: [],
    cannotBeSupported: false,
    requireSkillTypes: [],
    excludeSkillTypes: [],
    levelData: {},
    costs: {},
    statSets: [],
    quality: [],
    ...extra,
  };
}

const gem = (name: string, isSupport: boolean, effects: GemEffect[]): GemDetails => ({
  name,
  isSupport,
  tags: '',
  weapons: '',
  tier: null,
  level: isSupport ? 1 : 18,
  effects,
});

const SLASH = gem('Slash', false, [
  effect({
    name: 'Slash',
    skillTypes: ['Attack', 'Hit'],
    levelData: { baseMultiplier: 1.84, attackSpeedMultiplier: -50, odd: 3, levelRequirement: 0 },
    costs: { Mana: 28 },
    quality: ['Chains +2 times'],
    statSets: [
      { label: 'Base', baseMultiplier: null, stats: ['Hits'], internal: [] },
      { label: 'Spin', baseMultiplier: 1.5, stats: [], internal: ['never_shock'] },
    ],
  }),
]);
const FOCUS = gem('Focus', true, [
  effect({ name: 'Focus', isSupport: true, requireSkillTypes: ['Spell'] }),
]);

beforeEach(() => {
  vi.mocked(getGemDetails).mockImplementation(async (name) => {
    const found = [SLASH, FOCUS].find((g) => g.name === name);
    if (!found) throw new Error(`No gem named "${name}".`);
    return [found];
  });
});

describe('poe2_gem_data', () => {
  it('formats every part of a skill', async () => {
    const result = await getHandler()({ name: 'Slash', level: 18, supports: [] });
    const text = result.content[0]!.text;
    expect(getGemDetails).toHaveBeenCalledWith('Slash', 18);
    expect(text).toContain(
      '*184% of base attack damage, 50% of base attack speed, odd 3, costs 28 mana*',
    );
    expect(text).toContain('**Spin** (150% of base damage)\n- Internal: never_shock');
    expect(text).toContain('- At 20% quality: Chains +2 times');
    expect(text).not.toContain('Do these supports');
  });

  it('checks supports without failing on a bad name', async () => {
    const result = await getHandler()({ name: 'Slash', supports: ['Focus', 'Slash', 'Nope'] });
    const text = result.content[0]!.text;
    expect(result.isError).toBeUndefined();
    expect(text).toContain('- **Focus**: Slash no (needs: Spell)');
    expect(text).toContain('- **Slash**: not a support gem');
    expect(text).toContain('- **Nope**: No gem named "Nope".');
  });

  it('reports an unknown gem', async () => {
    const result = await getHandler()({ name: 'Nope', supports: [] });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('No gem named "Nope"');
  });
});
