import { describe, it, expect, vi, beforeEach } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { deflateRawSync } from 'zlib';

vi.mock('../services/api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/api.js')>();
  return {
    ...actual,
    fetchCharacterPobCode: vi.fn(),
    resolveLeagueSlug: vi.fn(),
    withResolvedPassives: vi.fn(async (build: unknown) => build),
  };
});

import { fetchCharacterPobCode, resolveLeagueSlug } from '../services/api.js';
import { registerCharacterTools } from './character.js';

type ToolHandler = (args: Record<string, unknown>) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}>;

function getHandler(): ToolHandler {
  const handlers = new Map<string, ToolHandler>();
  const mockServer = {
    registerTool: vi.fn((name: string, _opts: unknown, handler: ToolHandler) => {
      handlers.set(name, handler);
    }),
  } as unknown as McpServer;
  registerCharacterTools(mockServer);
  return handlers.get('poe2_character')!;
}

function encode(xml: string): string {
  return deflateRawSync(Buffer.from(xml, 'utf-8'))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

const characterXml = `
<PathOfBuilding>
  <Build ascendClassName="Master at Arms" className="Duelist" level="78"></Build>
  <Items>
    <Slot name="Helmet" itemId="1"/>
    <Item id="1">
Rarity: RARE
Fate Corona
Fierce Greathelm
Unique ID: abc
Item Level: 60
LevelReq: 51
Implicits: 0
+15 to Strength
    </Item>
  </Items>
  <Skills></Skills>
  <Tree activeSpec="1"><Spec nodes="1,2,3" treeVersion="1_0"></Spec></Tree>
  <Config></Config>
  <Notes></Notes>
</PathOfBuilding>`;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(resolveLeagueSlug).mockResolvedValue('conquerorsofwraeclast');
});

describe('poe2_character', () => {
  it('fetches and formats a character, normalizing the account discriminator', async () => {
    vi.mocked(fetchCharacterPobCode).mockResolvedValue({
      code: encode(characterXml),
      ageSeconds: 2012,
    });

    const result = await getHandler()({
      account: 'Portul#3251',
      character: 'Portullll',
      league: 'Conquerors of Wraeclast',
    });

    expect(result.isError).toBeUndefined();
    expect(fetchCharacterPobCode).toHaveBeenCalledWith({
      account: 'Portul-3251',
      leagueSlug: 'conquerorsofwraeclast',
      character: 'Portullll',
    });
    const text = result.content[0]!.text;
    expect(text).toContain('Master at Arms (Duelist) — Level 78');
    expect(text).toContain('**Helmet:** Fate Corona (Rare)');
    expect(text).toContain('  - +15 to Strength');
    expect(text).not.toContain('Unique ID');
    expect(text).toContain('Copy age: 33 min (later changes are not shown)');
    expect(text).toContain(
      'https://poe.ninja/poe2/profile/Portul-3251/conquerorsofwraeclast/character/Portullll',
    );
  });

  it('rejects an account name without a discriminator', async () => {
    const result = await getHandler()({
      account: 'Portul',
      character: 'Portullll',
      league: 'Standard',
    });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Name#1234');
    expect(fetchCharacterPobCode).not.toHaveBeenCalled();
  });

  it('surfaces fetch errors', async () => {
    vi.mocked(fetchCharacterPobCode).mockRejectedValue(new Error('Character "X" was not found'));

    const result = await getHandler()({
      account: 'Portul#3251',
      character: 'X',
      league: 'Standard',
    });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('was not found');
  });
});
