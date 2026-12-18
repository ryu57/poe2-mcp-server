/**
 * Project-wide constants.
 * Single source of truth for values shared across tools and services.
 *
 * DEFAULT_LEAGUE resolution order:
 *  1. `--league "League Name"` CLI argument
 *  2. The current trade challenge league detected from poe.ninja at startup
 *     (see `detectCurrentLeague` in services/ninja.ts, applied via `setDefaultLeague`)
 *  3. The hardcoded fallback below
 */

import { z } from 'zod';

/** Hardcoded fallback league, used only if detection fails. Update each league rotation. */
export const FALLBACK_LEAGUE = 'Conquerors of Wraeclast';

/**
 * Read a named CLI argument value from process.argv.
 * @param flag - CLI flag name (e.g., '--league')
 * @returns The argument value, or undefined if not provided
 */
function readCliArg(flag: string): string | undefined {
  const args = process.argv.slice(2);
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : undefined;
}

/** League passed on the command line, if any. It always wins over detection. */
export const CLI_LEAGUE = readCliArg('--league');

/**
 * Default league for all tools. This is a live ES module binding: importers see the value
 * set by `setDefaultLeague`, so register tools after startup detection has run.
 */
export let DEFAULT_LEAGUE = CLI_LEAGUE ?? FALLBACK_LEAGUE;

/** Override the default league (used by startup detection). */
export function setDefaultLeague(league: string): void {
  DEFAULT_LEAGUE = league;
}

/** Shared Zod schema for the league parameter used by all tools. */
export const LeagueSchema = z
  .string()
  .default(() => DEFAULT_LEAGUE)
  .describe(
    'PoE2 league name, e.g. "Conquerors of Wraeclast", "HC Conquerors of Wraeclast", ' +
      '"SSF Conquerors of Wraeclast", "Standard". Defaults to the current trade challenge league.',
  );
