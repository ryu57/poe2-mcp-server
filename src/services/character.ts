/**
 * Character lookup via poe.ninja's Path of Building export route.
 *
 * GGG's official character API only returns the authenticated account's own
 * characters (and new OAuth app registrations are closed), and the legacy
 * character-window endpoints do not serve PoE2. poe.ninja exposes a PoB code for
 * any character on a public profile at:
 *
 *   https://poe.ninja/poe2/pob/raw/profile/code/{Account-1234}/{leagueSlug}/{Character}
 *
 * This is the same route Path of Building itself downloads from, and it works for
 * characters below poe.ninja's builds-ladder level cutoff.
 */

import { getNinjaBuildIndex } from './ninja.js';
import { fetchPoeNinjaExport, type PoeNinjaExport } from './pob.js';

/** Reference to a character on poe.ninja. */
export interface CharacterRef {
  /** Account name in poe.ninja form, e.g. "Portul-3251". */
  account: string;
  /** poe.ninja league URL slug, e.g. "conquerorsofwraeclast". */
  leagueSlug: string;
  /** Character name, e.g. "Portullll". */
  character: string;
}

/**
 * Normalise an account name to poe.ninja's URL form.
 * GGG shows accounts as "Name#1234"; poe.ninja uses "Name-1234".
 * @param account - Account name, with "#" or "-" discriminator
 * @returns Account name with "-" discriminator
 */
export function normalizeAccountName(account: string): string {
  return account.trim().replace(/#(\d+)$/, '-$1');
}

/** Fallback slug: lower-case, alphanumerics only (matches poe.ninja's leagueUrl style). */
function slugifyLeague(league: string): string {
  return league.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Resolve a league display name (or slug) to poe.ninja's league URL slug.
 * Uses the build index for an exact match and falls back to slugifying the name.
 * @param league - League name, e.g. "Conquerors of Wraeclast" or "HC Conquerors of Wraeclast"
 * @returns League slug, e.g. "conquerorsofwraeclast"
 */
export async function resolveLeagueSlug(league: string): Promise<string> {
  const query = league.trim().toLowerCase();
  try {
    const index = await getNinjaBuildIndex();
    const match = index.leagueBuilds.find(
      (e) => e.leagueName.toLowerCase() === query || e.leagueUrl.toLowerCase() === query,
    );
    if (match) return match.leagueUrl;
  } catch {
    // Build index unavailable; fall through to slugify
  }
  return slugifyLeague(league);
}

/**
 * Detect a poe.ninja character page URL and extract the character reference.
 * Supports:
 * - poe.ninja/poe2/builds/{league}/character/{account}/{character}
 * - poe.ninja/poe2/profile/{account}/{league}/character/{character}
 * @param input - User input string
 * @returns Character reference, or null if the input is not a character page URL
 */
export function extractPoeNinjaCharacterRef(input: string): CharacterRef | null {
  const trimmed = input.trim().replace(/[?#].*$/, '');
  const prefix = String.raw`^(?:https?:\/\/)?(?:www\.)?poe\.ninja\/poe2\/`;

  const builds = new RegExp(`${prefix}builds\\/([^/]+)\\/character\\/([^/]+)\\/([^/]+)\\/?$`, 'i');
  const buildsMatch = builds.exec(trimmed);
  if (buildsMatch) {
    return {
      leagueSlug: decodeURIComponent(buildsMatch[1]!),
      account: normalizeAccountName(decodeURIComponent(buildsMatch[2]!)),
      character: decodeURIComponent(buildsMatch[3]!),
    };
  }

  const profile = new RegExp(
    `${prefix}profile\\/([^/]+)\\/([^/]+)\\/character\\/([^/]+)\\/?$`,
    'i',
  );
  const profileMatch = profile.exec(trimmed);
  if (profileMatch) {
    return {
      account: normalizeAccountName(decodeURIComponent(profileMatch[1]!)),
      leagueSlug: decodeURIComponent(profileMatch[2]!),
      character: decodeURIComponent(profileMatch[3]!),
    };
  }

  return null;
}

/** poe.ninja PoB paste ID for a character's profile export. */
export function characterPasteId(ref: CharacterRef): string {
  return `profile/code/${ref.account}/${ref.leagueSlug}/${ref.character}`;
}

/** Human-facing poe.ninja profile page URL for a character. */
export function characterProfileUrl(ref: CharacterRef): string {
  const enc = encodeURIComponent;
  return `https://poe.ninja/poe2/profile/${enc(ref.account)}/${enc(ref.leagueSlug)}/character/${enc(ref.character)}`;
}

/**
 * Fetch a character's PoB code from poe.ninja.
 * @param ref - Character reference
 * @returns PoB code and the age of the copy poe.ninja served
 * @throws Error with a user-actionable message when the character is not found
 */
export async function fetchCharacterPobCode(ref: CharacterRef): Promise<PoeNinjaExport> {
  return fetchPoeNinjaExport(
    characterPasteId(ref),
    `Character "${ref.character}" on account "${ref.account}" was not found in league ` +
      `"${ref.leagueSlug}". Check the character name (case-sensitive), the account ` +
      `discriminator (e.g. Name#1234), and the league, and make sure the profile's ` +
      `characters tab is public on pathofexile.com.`,
  );
}
