import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

vi.mock('../services/trade.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/trade.js')>();
  return { ...actual, getChaosValues: vi.fn(), getTradeStats: vi.fn(), searchTrade: vi.fn() };
});

import { getChaosValues, getTradeStats, searchTrade } from '../services/trade.js';
import { registerTradeTools } from './trade.js';

type ToolResult = { isError?: boolean; content: Array<{ type: string; text: string }> };
type ToolHandler = (args: unknown) => Promise<ToolResult>;

/** Call a tool the way the MCP SDK does: validate and apply schema defaults first. */
async function call(tool: string, args: Record<string, unknown>): Promise<ToolResult> {
  let result: Promise<ToolResult> | undefined;
  const mockServer = {
    registerTool: (name: string, opts: { inputSchema: z.ZodRawShape }, handler: ToolHandler) => {
      if (name === tool) result = handler(z.object(opts.inputSchema).parse(args));
    },
  } as unknown as McpServer;
  registerTradeTools(mockServer);
  return result!;
}

const listing = {
  name: 'Doom Crown',
  baseType: 'Fierce Greathelm',
  rarity: 'Rare',
  itemLevel: 75,
  requiredLevel: 51,
  corrupted: true,
  price: { amount: 20, currency: 'exalted' },
  listedAt: '2026-12-17T07:10:41Z',
  properties: { ar: 512.4 },
  mods: [
    { text: '+120 to maximum Life', kind: 'explicit', tier: 'P3' },
    { text: '+13% to Chaos Resistance', kind: 'rune', tier: null },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getChaosValues).mockResolvedValue({ chaos: 1, exalted: 0.1, divine: 20 });
  vi.mocked(getTradeStats).mockResolvedValue([
    { id: 'pseudo.life', text: '+# total maximum Life', type: 'pseudo' },
  ]);
  vi.mocked(searchTrade).mockResolvedValue({
    total: 12,
    url: 'https://trade.example/Q',
    listings: [listing],
  });
});

describe('poe2_trade_search', () => {
  it('converts the chaos budget to exalted and formats listings', async () => {
    const result = await call('poe2_trade_search', {
      category: 'helmet',
      stats: [{ stat: 'life', min: 80 }],
      max_price_chaos: 5,
      max_level: 78,
      league: 'Test League',
    });

    expect(searchTrade).toHaveBeenCalledWith(
      'Test League',
      expect.objectContaining({
        category: 'armour.helmet',
        stats: [{ ids: ['pseudo.life'], min: 80, max: undefined }],
        price: { min: undefined, max: 50 },
        maxLevel: 78,
        instantBuyout: true,
        sort: 'price',
      }),
      5,
    );
    const text = result.content[0]!.text;
    expect(text).toContain('12 match(es). [Open on the trade site](https://trade.example/Q)');
    expect(text).toContain('### 1. Doom Crown (Fierce Greathelm): 20 exalted (~2.0 chaos)');
    expect(text).toContain('requires level 51, 512 armour, corrupted, listed 2026-12-17');
    expect(text).toContain('- +120 to maximum Life (P3)');
    expect(text).toContain('- +13% to Chaos Resistance (rune)');
  });

  it('searches chaos listings only, and says so, when rates are unavailable', async () => {
    vi.mocked(getChaosValues).mockRejectedValue(new Error('down'));

    const result = await call('poe2_trade_search', { category: 'ring', max_price_chaos: 5 });

    expect(vi.mocked(searchTrade).mock.calls[0]![1].price).toEqual({
      min: undefined,
      max: 5,
      currency: 'chaos',
    });
    expect(result.content[0]!.text).toContain('only listings in chaos');
  });

  it('suggests loosening the search when nothing matches', async () => {
    vi.mocked(searchTrade).mockResolvedValue({ total: 0, url: 'u', listings: [] });
    const result = await call('poe2_trade_search', { category: 'ring' });
    expect(result.content[0]!.text).toContain('Nothing matches');
  });

  it('rejects an empty search without calling the API', async () => {
    const result = await call('poe2_trade_search', { max_price_chaos: 5 });
    expect(result.isError).toBe(true);
    expect(searchTrade).not.toHaveBeenCalled();
  });

  it('reports unknown stats without spending a search', async () => {
    const result = await call('poe2_trade_search', { stats: [{ stat: 'nonsense' }] });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('No trade stat matches "nonsense"');
    expect(searchTrade).not.toHaveBeenCalled();
  });
});

describe('poe2_trade_stats', () => {
  it('lists matching stats with IDs', async () => {
    const result = await call('poe2_trade_stats', { query: 'life' });
    expect(result.content[0]!.text).toBe('- +# total maximum Life [pseudo]: `pseudo.life`');
  });

  it('says when nothing matches', async () => {
    const result = await call('poe2_trade_stats', { query: 'xyzzy' });
    expect(result.content[0]!.text).toContain('No trade stats');
  });
});
