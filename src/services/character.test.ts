import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./ninja.js', () => ({ getNinjaBuildIndex: vi.fn() }));
vi.mock('./pob.js', () => ({ fetchPoeNinjaExport: vi.fn() }));

import { getNinjaBuildIndex } from './ninja.js';
import { fetchPoeNinjaExport } from './pob.js';
import {
  normalizeAccountName,
  resolveLeagueSlug,
  extractPoeNinjaCharacterRef,
  characterPasteId,
  characterProfileUrl,
  fetchCharacterPobCode,
} from './character.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('normalizeAccountName', () => {
  it.each([
    { input: 'Portul#3251', expected: 'Portul-3251' },
    { input: 'Portul-3251', expected: 'Portul-3251' },
    { input: '  Portul#3251 ', expected: 'Portul-3251' },
    { input: 'NoDiscriminator', expected: 'NoDiscriminator' },
  ])('normalizes "$input" to "$expected"', ({ input, expected }) => {
    expect(normalizeAccountName(input)).toBe(expected);
  });
});

describe('resolveLeagueSlug', () => {
  const index = {
    leagueBuilds: [
      { leagueName: 'Conquerors of Wraeclast', leagueUrl: 'conquerorsofwraeclast' },
      { leagueName: 'HC Conquerors of Wraeclast', leagueUrl: 'conquerorsofwraeclasthc' },
    ],
  };

  it('maps a league display name to its poe.ninja slug', async () => {
    vi.mocked(getNinjaBuildIndex).mockResolvedValue(index as never);
    expect(await resolveLeagueSlug('HC Conquerors of Wraeclast')).toBe('conquerorsofwraeclasthc');
  });

  it('accepts a slug directly', async () => {
    vi.mocked(getNinjaBuildIndex).mockResolvedValue(index as never);
    expect(await resolveLeagueSlug('conquerorsofwraeclast')).toBe('conquerorsofwraeclast');
  });

  it('falls back to slugifying when the index has no match', async () => {
    vi.mocked(getNinjaBuildIndex).mockResolvedValue(index as never);
    expect(await resolveLeagueSlug('Some Private League')).toBe('someprivateleague');
  });

  it('falls back to slugifying when the index request fails', async () => {
    vi.mocked(getNinjaBuildIndex).mockRejectedValue(new Error('HTTP 500'));
    expect(await resolveLeagueSlug('Standard')).toBe('standard');
  });
});

describe('extractPoeNinjaCharacterRef', () => {
  it('parses a builds-ladder character URL', () => {
    expect(
      extractPoeNinjaCharacterRef(
        'https://poe.ninja/poe2/builds/conquerorsofwraeclast/character/heygyus-0416/ResurrectEndlessFlame#i=0',
      ),
    ).toEqual({
      account: 'heygyus-0416',
      leagueSlug: 'conquerorsofwraeclast',
      character: 'ResurrectEndlessFlame',
    });
  });

  it('parses a profile character URL without scheme', () => {
    expect(
      extractPoeNinjaCharacterRef(
        'poe.ninja/poe2/profile/Portul-3251/conquerorsofwraeclast/character/Portullll?x=1',
      ),
    ).toEqual({
      account: 'Portul-3251',
      leagueSlug: 'conquerorsofwraeclast',
      character: 'Portullll',
    });
  });

  it('normalizes a URL-encoded "#" discriminator', () => {
    expect(
      extractPoeNinjaCharacterRef(
        'https://poe.ninja/poe2/profile/Portul%233251/standard/character/Portullll',
      )?.account,
    ).toBe('Portul-3251');
  });

  it.each([
    'https://poe.ninja/poe2/pob/19f0c',
    'https://poe.ninja/poe2/builds/conquerorsofwraeclast',
    'https://poe.ninja/poe2/profile/Portul-3251',
    'pobb.in/abc123',
    '',
  ])('returns null for "%s"', (input) => {
    expect(extractPoeNinjaCharacterRef(input)).toBeNull();
  });
});

describe('characterPasteId / characterProfileUrl', () => {
  const ref = {
    account: 'Portul-3251',
    leagueSlug: 'conquerorsofwraeclast',
    character: 'Portullll',
  };

  it('builds the poe.ninja profile export paste ID', () => {
    expect(characterPasteId(ref)).toBe('profile/code/Portul-3251/conquerorsofwraeclast/Portullll');
  });

  it('builds the profile page URL', () => {
    expect(characterProfileUrl(ref)).toBe(
      'https://poe.ninja/poe2/profile/Portul-3251/conquerorsofwraeclast/character/Portullll',
    );
  });
});

describe('fetchCharacterPobCode', () => {
  const ref = {
    account: 'Portul-3251',
    leagueSlug: 'conquerorsofwraeclast',
    character: 'Portullll',
  };

  it('fetches the profile export with a character-specific 404 message', async () => {
    vi.mocked(fetchPoeNinjaExport).mockResolvedValue({ code: 'eNrtCODE', ageSeconds: 2012 });

    const result = await fetchCharacterPobCode(ref);

    expect(result).toEqual({ code: 'eNrtCODE', ageSeconds: 2012 });
    const [id, notFound] = vi.mocked(fetchPoeNinjaExport).mock.calls[0]!;
    expect(id).toBe('profile/code/Portul-3251/conquerorsofwraeclast/Portullll');
    expect(notFound).toContain('Portullll');
    expect(notFound).toContain('public');
  });
});
