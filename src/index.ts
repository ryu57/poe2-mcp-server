#!/usr/bin/env node

/**
 * poe2-mcp-server — MCP server for Path of Exile 2 public data.
 *
 * Provides tools for:
 *  - Currency exchange rates (poe.ninja)
 *  - Item / unique prices (poe.ninja)
 *  - Trade listing search (pathofexile.com/trade2)
 *  - Wiki search (poe2wiki.net)
 *  - Game database lookup (poe2db.tw)
 *  - Meta build overview (poe.ninja builds)
 *  - Gem data and passive tree planning (Path of Building game data)
 *  - Local logs parsing (Client.txt/LatestClient.txt)
 *
 * All data comes from public APIs — no GGG OAuth registration required.
 * Designed for use with Claude Desktop via stdio transport.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { registerCurrencyTools } from './tools/currency.js';
import { registerItemTools } from './tools/items.js';
import { registerWikiTools } from './tools/wiki.js';
import { registerBuildTools } from './tools/builds.js';
import { registerLogfileTools } from './tools/logfile.js';
import { registerPobTools } from './tools/pob.js';
import { registerItemParserTools } from './tools/item.js';
import { registerCharacterTools } from './tools/character.js';
import { registerTradeTools } from './tools/trade.js';
import { registerGemTools } from './tools/gems.js';
import { registerPlannerTools } from './tools/planner.js';
import { detectCurrentLeague } from './services/ninja.js';
import { CLI_LEAGUE, DEFAULT_LEAGUE, setDefaultLeague } from './constants.js';

/** Read a named CLI argument value (e.g., `--poe2-path "/path"`). */
function readCliArg(flag: string): string | undefined {
  const args = process.argv.slice(2);
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : undefined;
}

async function main(): Promise<void> {
  const poe2Path = readCliArg('--poe2-path');
  const pob2Path = readCliArg('--pob2-path');

  // Resolve the default league before registering tools (their descriptions embed it)
  if (!CLI_LEAGUE) {
    const detected = await detectCurrentLeague();
    if (detected) setDefaultLeague(detected);
  }

  const server = new McpServer({
    name: 'poe2-mcp-server',
    version: '1.0.0',
  });

  // Register all tool groups
  registerCurrencyTools(server);
  registerItemTools(server);
  registerWikiTools(server);
  registerBuildTools(server);
  registerLogfileTools(server, { poe2InstallPath: poe2Path });
  registerPobTools(server, { pob2BuildsPath: pob2Path });
  registerItemParserTools(server);
  registerCharacterTools(server);
  registerTradeTools(server);
  registerGemTools(server);
  registerPlannerTools(server, { pob2BuildsPath: pob2Path });

  // Use stdio transport for Claude Desktop integration
  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Log to stderr (stdout is reserved for MCP JSON-RPC)
  console.error(`poe2-mcp-server started (stdio transport), default league: ${DEFAULT_LEAGUE}`);
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
