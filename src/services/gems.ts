/**
 * Skill and support gem data from Path of Building's generated game data.
 *
 * Unlike poe2db this includes the hidden parts of a gem: skills it triggers, internal flags,
 * and the skill type rules that decide which supports work with it.
 */

import { USER_AGENT } from './http.js';
import {
  luaList,
  luaNumber,
  luaString,
  luaTable,
  parseLuaTable,
  type LuaTable,
  type LuaValue,
} from './lua.js';

const POB_DATA_URL =
  'https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/dev/src/Data';
const FETCH_TIMEOUT_MS = 30_000;

/** PoB's SkillDamageBaseEffectiveness game constant. */
const SKILL_DAMAGE_BASE = 3.885209;

/** Description files that are not specific to one skill. */
const SHARED_DESCRIPTIONS = new Set([
  'active_skill_gem_stat_descriptions',
  'gem_stat_descriptions',
  'meta_gem_stat_descriptions',
  'skill_stat_descriptions',
  'stat_descriptions',
]);

/** One part of a skill, e.g. the normal and the empowered version of an attack. */
export interface GemStatSet {
  label: string;
  /** Damage multiplier, only when this part has its own. */
  baseMultiplier: number | null;
  stats: string[];
  /** Stats the game has no player-facing text for. */
  internal: string[];
}

/** A skill granted by a gem. Gems can grant several, e.g. a buff and the attack it triggers. */
export interface GemEffect {
  id: string;
  name: string;
  isSupport: boolean;
  description: string;
  castTime: number | null;
  skillTypes: string[];
  cannotBeSupported: boolean;
  /** Skill type rules of a support, in reverse Polish notation (AND, OR, NOT). */
  requireSkillTypes: string[];
  excludeSkillTypes: string[];
  /** Values at the requested level, e.g. baseMultiplier, cooldown, levelRequirement. */
  levelData: Record<string, number>;
  costs: Record<string, number>;
  statSets: GemStatSet[];
  /** Stats gained from 20% quality. */
  quality: string[];
}

export interface GemDetails {
  name: string;
  isSupport: boolean;
  tags: string;
  weapons: string;
  tier: number | null;
  level: number;
  effects: GemEffect[];
}

interface GemEntry {
  name: string;
  isSupport: boolean;
  tags: string;
  weapons: string;
  tier: number | null;
  maxLevel: number | null;
  effectIds: string[];
  /** Skill files to search, most likely first. */
  files: string[];
}

const fileCache = new Map<string, Promise<string>>();
const descriptionCache = new Map<string, Promise<LuaTable | null>>();
let gemListCache: Promise<GemEntry[]> | null = null;

/** Clear cached gem data (for tests). */
export function clearGemCache(): void {
  fileCache.clear();
  descriptionCache.clear();
  gemListCache = null;
}

async function loadDataFile(path: string): Promise<string> {
  const res = await fetch(`${POB_DATA_URL}/${path}`, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Gem data file ${path} is unavailable (HTTP ${res.status})`);
  return (await res.text()).replace(/\r\n/g, '\n');
}

/** Fetch a PoB data file once. Failures are not cached. */
function getDataFile(path: string): Promise<string> {
  let file = fileCache.get(path);
  if (!file) {
    file = loadDataFile(path);
    fileCache.set(path, file);
    file.catch(() => fileCache.delete(path));
  }
  return file;
}

function strings(table: LuaTable): string[] {
  return luaList(table).filter((v): v is string => typeof v === 'string');
}

/** Parse PoB's Gems.lua. */
function parseGemList(lua: string): GemEntry[] {
  const gems: GemEntry[] = [];
  for (const gem of parseLuaTable(lua, lua.indexOf('return')).values()) {
    if (!(gem instanceof Map)) continue;
    const tags = luaTable(gem, 'tags');
    const isSupport = tags.get('support') === true || luaString(gem, 'gemType') === 'Support';
    const effectIds = [luaString(gem, 'grantedEffectId')];
    for (let i = 1; gem.has(`additionalGrantedEffectId${i}`); i++) {
      effectIds.push(luaString(gem, `additionalGrantedEffectId${i}`));
    }

    const attributes = [
      ['strength', 'str'],
      ['dexterity', 'dex'],
      ['intelligence', 'int'],
    ] as const;
    const byLikelihood = [
      ...attributes.filter(([tag]) => tags.has(tag)),
      ...attributes.filter(([tag]) => !tags.has(tag)),
    ].map(([, short]) => short);
    const kinds = isSupport ? ['sup', 'act'] : ['act', 'sup'];

    gems.push({
      name: luaString(gem, 'name'),
      isSupport,
      tags: luaString(gem, 'tagString'),
      weapons: luaString(gem, 'weaponRequirements'),
      tier: luaNumber(gem, 'Tier'),
      maxLevel: luaNumber(gem, 'naturalMaxLevel'),
      effectIds: effectIds.filter(Boolean),
      files: [
        ...byLikelihood.map((a) => `${kinds[0]}_${a}`),
        'other',
        ...byLikelihood.map((a) => `${kinds[1]}_${a}`),
        'minion',
      ],
    });
  }
  return gems;
}

async function loadGemList(): Promise<GemEntry[]> {
  const gems = parseGemList(await getDataFile('Gems.lua'));
  if (gems.length === 0) throw new Error('The gem list is empty');
  return gems;
}

function getGemList(): Promise<GemEntry[]> {
  if (!gemListCache) {
    gemListCache = loadGemList();
    gemListCache.catch(() => {
      gemListCache = null;
    });
  }
  return gemListCache;
}

function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[\s_-]+/g, ' ')
    .trim();
}

/** Find the gems with a name. Throws an error that lists similar names if there are none. */
async function findGems(name: string): Promise<GemEntry[]> {
  const gems = await getGemList();
  const wanted = normalizeName(name);
  const exact = gems.filter((g) => normalizeName(g.name) === wanted);
  if (exact.length > 0) return exact;

  const words = wanted.split(' ').filter((w) => w.length > 2);
  const similar = gems
    .map((g) => {
      const candidate = normalizeName(g.name);
      const hits = words.filter((w) => candidate.includes(w)).length;
      return { name: g.name, score: hits + (candidate.startsWith(wanted) ? 10 : 0) };
    })
    .filter((g) => g.score > 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .map((g) => g.name);
  const unique = [...new Set(similar)].slice(0, 8);
  throw new Error(
    `No gem named "${name}".` + (unique.length > 0 ? ` Similar names: ${unique.join(', ')}.` : ''),
  );
}

async function loadEffect(id: string, files: string[]): Promise<LuaTable | null> {
  for (const file of files) {
    const lua = await getDataFile(`Skills/${file}.lua`);
    const start = lua.indexOf(`\nskills["${id}"] = {`);
    if (start !== -1) return parseLuaTable(lua, start);
  }
  return null;
}

/** Load a description file, or null if it is missing: that only costs readability. */
async function loadDescriptions(scope: string): Promise<LuaTable | null> {
  const folder = SHARED_DESCRIPTIONS.has(scope) ? '' : 'Specific_Skill_Stat_Descriptions/';
  try {
    const lua = await getDataFile(`StatDescriptions/${folder}${scope}.lua`);
    return parseLuaTable(lua, lua.indexOf('return'));
  } catch {
    descriptionCache.delete(scope);
    return null;
  }
}

/** Load a description file and the ones it falls back to. */
async function getDescriptionChain(scope: string): Promise<LuaTable[]> {
  const chain: LuaTable[] = [];
  const seen = new Set<string>();
  let next = /^\w+$/.test(scope) ? scope : 'skill_stat_descriptions';
  while (next && !seen.has(next)) {
    seen.add(next);
    let pending = descriptionCache.get(next);
    if (!pending) {
      pending = loadDescriptions(next);
      descriptionCache.set(next, pending);
    }
    const table = await pending;
    if (table) chain.push(table);
    next = table ? luaString(table, 'parent') : 'skill_stat_descriptions';
  }
  return chain;
}

const CONVERSIONS: Array<[RegExp, (value: number) => number]> = [
  [/^milliseconds_to_seconds/, (v) => v / 1000],
  [/^per_minute_to_per_second/, (v) => v / 60],
  [/^divide_by_one_hundred_and_negate/, (v) => -v / 100],
  [/^divide_by_one_hundred/, (v) => v / 100],
  [/^divide_by_ten/, (v) => v / 10],
  [/^divide_by_two/, (v) => v / 2],
  [/^multiply_by_four/, (v) => v * 4],
  [/^one_hundred_divide_by_value/, (v) => 100 / v],
  [/^negate$/, (v) => -v],
];

function withinLimit(limit: LuaValue | undefined, value: number): boolean {
  if (!(limit instanceof Map)) return true;
  const min = limit.get(1);
  const max = limit.get(2);
  if (min === '!') return value !== max;
  return !(typeof min === 'number' && value < min) && !(typeof max === 'number' && value > max);
}

function formatNumber(value: number, plus = false): string {
  const text = String(Math.round(value * 100) / 100);
  return plus && value > 0 ? `+${text}` : text;
}

/** Pick the wording of a description entry that fits the values, and fill it in. */
function describeEntry(entry: LuaTable, numbers: number[], forQuality: boolean): string {
  const variants = luaList(luaTable(entry, 1)).filter(
    (v): v is LuaTable =>
      v instanceof Map && numbers.every((n, i) => withinLimit(luaTable(v, 'limit').get(i + 1), n)),
  );
  const isQuality = (v: LuaTable) => v.get('gem_quality') === true;
  const variant =
    (forQuality ? variants.find(isQuality) : undefined) ?? variants.find((v) => !isQuality(v));
  if (!variant) return '';

  const shown = [...numbers];
  for (const step of luaList(variant)) {
    if (!(step instanceof Map)) continue;
    const index = (luaNumber(step, 'v') ?? 1) - 1;
    const convert = CONVERSIONS.find(([name]) => name.test(luaString(step, 'k')))?.[1];
    if (convert && shown[index] !== undefined) shown[index] = convert(shown[index]);
  }
  let next = 0;
  return luaString(variant, 'text')
    .replace(/\{(\d*)(?::(\+?)d)?\}/g, (_, index: string, plus?: string) =>
      formatNumber(shown[index ? Number(index) : next++] ?? 0, plus === '+'),
    )
    .replace(/\s*\n\s*/g, ' ');
}

/**
 * Turn raw stats into the game's wording.
 * @param values - Stat values by stat ID
 * @param chain - Description files, most specific first
 * @param forQuality - Prefer the wording used for quality bonuses
 */
function describeStats(
  values: Map<string, number>,
  chain: LuaTable[],
  forQuality = false,
): { stats: string[]; internal: string[] } {
  const stats: string[] = [];
  const internal: string[] = [];
  const described = new Set<LuaTable>();

  for (const [stat, value] of values) {
    const source = chain.find((table) => luaNumber(table, stat) !== null);
    const entry = source && luaTable(source, luaNumber(source, stat)!);
    // One entry can cover several stats, e.g. minimum and maximum damage
    if (entry && described.has(entry)) continue;

    const numbers = entry ? strings(luaTable(entry, 'stats')).map((id) => values.get(id) ?? 0) : [];
    if (entry && numbers.every((n) => n === 0)) continue;
    const text = entry ? describeEntry(entry, numbers, forQuality) : '';
    if (entry && text) {
      described.add(entry);
      stats.push(text);
    } else if (value !== 0) {
      internal.push(value === 1 ? stat : `${stat} = ${formatNumber(value)}`);
    }
  }
  return { stats, internal };
}

/** Raw stat values of a stat set at a level. */
function statValues(statSet: LuaTable, level: number): Map<string, number> {
  const values = new Map<string, number>();
  const add = (stat: string, value: number) => values.set(stat, (values.get(stat) ?? 0) + value);

  for (const pair of luaList(luaTable(statSet, 'constantStats'))) {
    if (pair instanceof Map) add(luaString(pair, 1), luaNumber(pair, 2) ?? 0);
  }

  const row = levelRow(statSet, level);
  const interpolation = luaTable(row, 'statInterpolation');
  strings(luaTable(statSet, 'stats')).forEach((stat, i) => {
    let value = luaNumber(row, i + 1) ?? 1;
    if (luaNumber(interpolation, i + 1) === 3) {
      // Same formula as PoB's CalcTools.buildSkillInstanceStats
      const steps = (luaNumber(row, 'actorLevel') ?? 1) - 1;
      value = Math.round(
        value *
          SKILL_DAMAGE_BASE *
          (luaNumber(statSet, 'baseEffectiveness') ?? 1) *
          (1 + (luaNumber(statSet, 'incrementalEffectiveness') ?? 0) * steps) *
          (1 + (luaNumber(statSet, 'damageIncrementalEffectiveness') ?? 0)) ** steps,
      );
    }
    add(stat, value);
  });
  return values;
}

/** The row of a `levels` table, falling back to level 1 as PoB does. */
function levelRow(owner: LuaTable, level: number): LuaTable {
  const levels = luaTable(owner, 'levels');
  return luaTable(levels, levels.has(level) ? level : 1);
}

function numericEntries(table: LuaTable): Record<string, number> {
  const entries: Record<string, number> = {};
  for (const [key, value] of table) {
    if (typeof key === 'string' && typeof value === 'number') entries[key] = value;
  }
  return entries;
}

async function readEffect(id: string, effect: LuaTable, level: number): Promise<GemEffect> {
  const row = levelRow(effect, level);
  const statSets: GemStatSet[] = [];
  let quality: string[] = [];

  for (const statSet of luaList(luaTable(effect, 'statSets'))) {
    if (!(statSet instanceof Map)) continue;
    const chain = await getDescriptionChain(luaString(statSet, 'statDescriptionScope'));
    if (statSets.length === 0) {
      const bonuses = new Map<string, number>();
      for (const pair of luaList(luaTable(effect, 'qualityStats'))) {
        if (pair instanceof Map) {
          bonuses.set(luaString(pair, 1), Math.trunc((luaNumber(pair, 2) ?? 0) * 20));
        }
      }
      const text = describeStats(bonuses, chain, true);
      quality = [...text.stats, ...text.internal];
    }
    statSets.push({
      label: luaString(statSet, 'label'),
      baseMultiplier: luaNumber(levelRow(statSet, level), 'baseMultiplier'),
      ...describeStats(statValues(statSet, level), chain),
    });
  }

  return {
    id,
    name: luaString(effect, 'name'),
    isSupport: effect.get('support') === true,
    description: luaString(effect, 'description'),
    castTime: luaNumber(effect, 'castTime'),
    skillTypes: [...luaTable(effect, 'skillTypes').keys()].map(String),
    cannotBeSupported: effect.get('cannotBeSupported') === true,
    requireSkillTypes: strings(luaTable(effect, 'requireSkillTypes')),
    excludeSkillTypes: strings(luaTable(effect, 'excludeSkillTypes')),
    levelData: numericEntries(row),
    costs: numericEntries(luaTable(row, 'cost')),
    statSets,
    quality,
  };
}

/**
 * Look up a skill or support gem.
 * @param name - Gem name (case-insensitive)
 * @param level - Gem level; defaults to the natural maximum. Supports have only one level.
 * @returns Every gem with that name, since a few share one (e.g. Parry)
 */
export async function getGemDetails(name: string, level?: number): Promise<GemDetails[]> {
  const details: GemDetails[] = [];
  for (const gem of await findGems(name)) {
    const gemLevel = gem.isSupport ? 1 : (level ?? gem.maxLevel ?? 20);
    const effects: GemEffect[] = [];
    for (const id of gem.effectIds) {
      const effect = await loadEffect(id, gem.files);
      if (effect) effects.push(await readEffect(id, effect, gemLevel));
    }
    if (effects.length === 0) continue;
    const { isSupport, tags, weapons, tier } = gem;
    details.push({ name: gem.name, isSupport, tags, weapons, tier, level: gemLevel, effects });
  }
  if (details.length === 0) throw new Error(`Path of Building has no skill data for "${name}".`);
  return details;
}

/** Evaluate a skill type rule the way PoB does: true if anything left on the stack is true. */
export function matchesSkillTypes(rule: string[], skillTypes: string[]): boolean {
  const stack: boolean[] = [];
  for (const type of rule) {
    if (type === 'NOT') {
      stack.push(!stack.pop());
    } else if (type === 'AND' || type === 'OR') {
      const b = stack.pop() ?? false;
      const a = stack.pop() ?? false;
      stack.push(type === 'AND' ? a && b : a || b);
    } else {
      stack.push(skillTypes.includes(type));
    }
  }
  return stack.includes(true);
}

/** Whether a support works with a skill, and if not, the rule that stops it. */
export function checkSupport(
  support: GemEffect,
  skill: GemEffect,
): { works: boolean; reason: string } {
  if (skill.cannotBeSupported) return { works: false, reason: 'this skill cannot be supported' };
  const { requireSkillTypes: required, excludeSkillTypes: excluded } = support;
  if (excluded.length > 0 && matchesSkillTypes(excluded, skill.skillTypes)) {
    return { works: false, reason: `excluded by rule: ${excluded.join(' ')}` };
  }
  if (required.length > 0 && !matchesSkillTypes(required, skill.skillTypes)) {
    return { works: false, reason: `needs: ${required.join(' ')}` };
  }
  return { works: true, reason: '' };
}
