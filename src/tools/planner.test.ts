import { describe, it, expect, vi, beforeEach } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

vi.mock('../services/api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/api.js')>();
  return {
    ...actual,
    getPassiveTree: vi.fn(async () => new Map()),
    findReachable: vi.fn(),
    findRefunds: vi.fn(),
    resolvePob2BuildsPath: vi.fn(() => null),
  };
});
vi.mock('./pob.js', () => ({
  resolveBuildInput: vi.fn(),
  formatCopyAge: vi.fn(() => ['*Copy age: 5 min*']),
}));

import { findReachable, findRefunds, type PobBuild } from '../services/api.js';
import { resolveBuildInput } from './pob.js';
import { registerPlannerTools } from './planner.js';

type ToolHandler = (args: Record<string, unknown>) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}>;

function run(args: Record<string, unknown> = {}) {
  const registerTool = vi.fn();
  registerPlannerTools({ registerTool } as unknown as McpServer);
  const handler = registerTool.mock.calls[0]![2] as ToolHandler;
  return handler({
    build: 'url',
    search: ['armour'],
    max_points: 6,
    limit: 15,
    include_refunds: true,
    ...args,
  });
}

const build = (allocatedNodes: number[]) =>
  ({
    metadata: { className: 'Duelist', ascendancy: 'Master at Arms', level: 79 },
    tree: { version: '1_0', allocatedNodes },
  }) as unknown as PobBuild;

const refund = (name: string, alsoLost: string[]) => ({ name, stats: ['s'], alsoLost });

beforeEach(() => {
  vi.mocked(resolveBuildInput).mockResolvedValue(build([1]));
  vi.mocked(findReachable).mockReturnValue([
    { name: 'Near', stats: [], cost: 1, totals: [] },
    { name: 'Far', stats: ['9% Armour'], cost: 3, totals: ['20% Armour'] },
  ]);
  vi.mocked(findRefunds).mockReturnValue([
    refund('Titanic', []),
    refund('Polymathy', ['Socket']),
    refund('Defiance', ['a', 'b', 'c', 'd']),
  ]);
});

describe('poe2_passive_planner', () => {
  it('lists passives and groups refunds by risk', async () => {
    const text = (await run()).content[0]!.text;
    expect(text).toContain('## Passive plan: Master at Arms Lv79\n*Copy age: 5 min*');
    expect(text).toContain('- **Near** (1 point): no stats of its own\n- **Far** (3 points)');
    expect(text).toContain('  - Total with the route: 20% Armour');
    expect(text).toContain('- **Titanic**: s');
    expect(text).toContain('- **Polymathy**: s (also loses Socket)');
    expect(text).toContain('**Do not refund:** Defiance (4 others depend on it)');
    expect(vi.mocked(findReachable).mock.calls[0]![2]).toEqual(['Duelist', 'Master at Arms']);
  });

  it('honours the limit and can leave refunds out', async () => {
    const text = (await run({ limit: 1, include_refunds: false })).content[0]!.text;
    expect(text).not.toContain('Far');
    expect(text).toContain('1 more not shown');
    expect(text).not.toContain('Refunds');
  });

  it('explains empty results and untraceable refunds', async () => {
    vi.mocked(findReachable).mockReturnValue([]);
    vi.mocked(findRefunds).mockReturnValue(null);
    const text = (await run()).content[0]!.text;
    expect(text).toContain('Nothing matches');
    expect(text).toContain('refunds cannot be traced');
  });

  it('rejects a build without passives', async () => {
    vi.mocked(resolveBuildInput).mockResolvedValue(build([]));
    const result = await run();
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('no allocated passives');
  });
});
