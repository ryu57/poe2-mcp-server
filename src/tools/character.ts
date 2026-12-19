import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  decodePobCode,
  parsePobXml,
  normalizeAccountName,
  resolveLeagueSlug,
  fetchCharacterPobCode,
  characterProfileUrl,
  withResolvedPassives,
  type CharacterRef,
} from '../services/api.js';
import { DEFAULT_LEAGUE, LeagueSchema } from '../constants.js';
import { formatBuildMarkdown } from './pob.js';

export function registerCharacterTools(server: McpServer): void {
  // ── poe2_character ─────────────────────────────────────────────────
  server.registerTool(
    'poe2_character',
    {
      title: 'PoE2 Character Lookup',
      description: `Look up a Path of Exile 2 character by account and character name.

Fetches the character's current build (calculated stats such as life, defences, resistances and
DPS, equipment with all mods, skills with supports, named passives) from poe.ninja's Path of Building export. Works for any character
on a public profile, including low-level characters that are not on the poe.ninja builds ladder.

Args:
  - account (string): Account name with discriminator, e.g. "Portul#3251" (or "Portul-3251")
  - character (string): Character name (case-sensitive), e.g. "Portullll"
  - league (string): League name (default: "${DEFAULT_LEAGUE}")

Returns: Build overview, the age of poe.ninja's copy (recent in-game changes may be missing from
it; tell the user when it is old), and a poe.ninja profile URL. Pass that URL (or any poe.ninja
ladder character URL) to poe2_pob_compare to diff against another character.

Examples:
  - "Look up my character Portullll, account Portul#3251" → account="Portul#3251", character="Portullll"`,
      inputSchema: {
        account: z
          .string()
          .min(1)
          .describe('Account name with discriminator, e.g. "Name#1234" or "Name-1234"'),
        character: z.string().min(1).describe('Character name (case-sensitive)'),
        league: LeagueSchema,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ account, character, league }) => {
      try {
        const normalized = normalizeAccountName(account);
        if (!/-\d+$/.test(normalized)) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text:
                  `Account "${account}" has no discriminator. PoE2 account names look like ` +
                  `"Name#1234" — the number is shown on the user's pathofexile.com profile.`,
              },
            ],
          };
        }

        const ref: CharacterRef = {
          account: normalized,
          leagueSlug: await resolveLeagueSlug(league),
          character: character.trim(),
        };

        const { code, ageSeconds } = await fetchCharacterPobCode(ref);
        const build = await withResolvedPassives({
          ...parsePobXml(decodePobCode(code), 'code'),
          copyAgeSeconds: ageSeconds,
        });
        const profileUrl = characterProfileUrl(ref);

        const header = [
          `# ${ref.character} (${account.trim()}) — ${league}`,
          `*Profile: ${profileUrl}*`,
          `*To compare against another character, call poe2_pob_compare with current="${profileUrl}".*`,
          '',
        ].join('\n');

        return {
          content: [{ type: 'text', text: header + formatBuildMarkdown(build, profileUrl) }],
        };
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to look up character: ${msg}` }],
        };
      }
    },
  );
}
