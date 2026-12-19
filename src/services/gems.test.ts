import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { checkSupport, clearGemCache, getGemDetails, matchesSkillTypes } from './gems.js';

/** Trimmed from PathOfBuilding-PoE2 src/Data. */
const FILES: Record<string, string> = {
  'Gems.lua': `-- generated
return {
	["Metadata/Items/Gems/SkillGemShockAndAwe"] = {
		name = "Shock and Awe",
		grantedEffectId = "ShockAndAwePlayer",
		additionalGrantedEffectId1 = "ChargedArcBoltsPlayer",
		tags = { dexterity = true, },
		gemType = "Spell",
		tagString = "Attack, Buff",
		weaponRequirements = "Two Hand Sword",
		Tier = 13,
		naturalMaxLevel = 20,
	},
	["Metadata/Items/Gems/SupportGemElementalFocus"] = {
		name = "Elemental Focus",
		grantedEffectId = "SupportElementalFocusPlayer",
		tags = { support = true, intelligence = true, },
		gemType = "Support",
	},
	["Metadata/Items/Gems/SkillGemNoData"] = {
		name = "Dataless",
		grantedEffectId = "Missing",
		tags = { strength = true, },
	},
}`,
  'Skills/act_dex.lua': `return function(skills, mod, flag, skill)
skills["ShockAndAwePlayer"] = {
	name = "Shock and Awe",
	description = "Build Glory.",
	skillTypes = { [SkillType.Spell] = true, [SkillType.Duration] = true, },
	castTime = 0.75,
	qualityStats = {
		{ "base_skill_effect_duration", 150, {  } },
	},
	levels = {
		[1] = { levelRequirement = 52, cost = { Mana = 43, }, },
		[18] = { levelRequirement = 78, cost = { Mana = 58, }, },
	},
	statSets = {
		[1] = {
			label = "Shock and Awe",
			statDescriptionScope = "shock_and_awe",
			constantStats = {
				{ "base_skill_effect_duration", 10000 },
				{ "hidden_number", 50 },
			},
			stats = {
				"buff_minimum",
				"buff_maximum",
				"unused_minimum",
				"never_shock",
				"hidden_flag",
			},
			levels = {
				[1] = { 1, 28, 0, },
				[18] = { 2, 41, 0, statInterpolation = { 1, 1, 1, }, actorLevel = 83, },
			},
		},
	}
}
end
`,
  'Skills/other.lua': `
skills["ChargedArcBoltsPlayer"] = {
	name = "Charged Bolts",
	skillTypes = { [SkillType.Attack] = true, [SkillType.Hit] = true, },
	levels = {
		[18] = { baseMultiplier = 0.85, cooldown = 0.1, },
	},
	statSets = {
		[1] = {
			label = "Scaled",
			baseEffectiveness = 2,
			incrementalEffectiveness = 0.5,
			statDescriptionScope = "missing_file",
			stats = { "scaled_damage", },
			levels = {
				[18] = { 1.5, statInterpolation = { 3, }, actorLevel = 3, },
			},
		},
	}
}
`,
  'Skills/sup_int.lua': `
skills["SupportElementalFocusPlayer"] = {
	name = "Elemental Focus",
	support = true,
	requireSkillTypes = { SkillType.Hit, },
	excludeSkillTypes = { },
	levels = { [1] = { levelRequirement = 0, }, },
	statSets = { },
}
`,
  'StatDescriptions/Specific_Skill_Stat_Descriptions/shock_and_awe.lua': `return {
	[1]={
		[1]={
			[1]={ [1]={ k="milliseconds_to_seconds_2dp_if_required", v=1 }, ["gem_quality"]=true, limit={ [1]={ [1]="#", [2]="#" } }, text="Buff duration {0:+d} seconds" },
			[2]={ [1]={ k="milliseconds_to_seconds_2dp_if_required", v=1 }, limit={ [1]={ [1]=1000, [2]=1000 } }, text="Buff duration is {0} second" },
			[3]={ [1]={ k="milliseconds_to_seconds_2dp_if_required", v=1 }, limit={ [1]={ [1]="#", [2]="#" } }, text="Buff duration is {0} seconds" }
		},
		stats={ [1]="base_skill_effect_duration" }
	},
	[2]={
		[1]={ [1]={ limit={ [1]={ [1]="#", [2]="#" }, [2]={ [1]="#", [2]="#" } }, text="Buff grants {0} to {1}\\nadded damage" } },
		stats={ [1]="buff_minimum", [2]="buff_maximum" }
	},
	["base_skill_effect_duration"]=1,
	["buff_minimum"]=2,
	["buff_maximum"]=2,
	parent="skill_stat_descriptions"
}`,
  'StatDescriptions/skill_stat_descriptions.lua': `return {
	[1]={
		[1]={ [1]={ limit={ [1]={ [1]="#", [2]="#" } }, text="Cannot Shock" } },
		stats={ [1]="never_shock" }
	},
	[2]={
		[1]={ [1]={ limit={ [1]={ [1]="#", [2]="#" } }, text="Adds {0}" } },
		stats={ [1]="unused_minimum" }
	},
	["never_shock"]=1,
	["unused_minimum"]=2
}`,
};

const fetchMock = vi.fn(async (url: string) => {
  const path = url.split('/src/Data/')[1]!;
  return new Response(FILES[path] ?? '', {
    status: path in FILES || path.startsWith('Skills/') ? 200 : 404,
  });
});

beforeEach(() => {
  clearGemCache();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('getGemDetails', () => {
  it('reads a skill with its hidden triggered skill at a level', async () => {
    const [gem] = await getGemDetails('shock AND awe', 18);
    expect(gem).toMatchObject({ name: 'Shock and Awe', isSupport: false, tier: 13, level: 18 });
    expect(gem!.effects.map((e) => e.name)).toEqual(['Shock and Awe', 'Charged Bolts']);
    expect(gem!.effects[0]).toMatchObject({
      levelData: { levelRequirement: 78 },
      costs: { Mana: 58 },
      skillTypes: ['Spell', 'Duration'],
      quality: ['Buff duration +3 seconds'],
    });
    expect(gem!.effects[1]!.levelData).toEqual({ baseMultiplier: 0.85, cooldown: 0.1 });
  });

  it('words stats like the game, drops zeros, and keeps unworded stats as internal', async () => {
    const [gem] = await getGemDetails('Shock and Awe', 18);
    expect(gem!.effects[0]!.statSets[0]).toEqual({
      label: 'Shock and Awe',
      baseMultiplier: null,
      stats: ['Buff duration is 10 seconds', 'Buff grants 2 to 41 added damage', 'Cannot Shock'],
      internal: ['hidden_number = 50', 'hidden_flag'],
    });
  });

  it('scales effectiveness-based values, and survives missing description files', async () => {
    const [gem] = await getGemDetails('Shock and Awe', 18);
    // 1.5 * 3.885209 * 2 * (1 + 0.5 * 2)
    expect(gem!.effects[1]!.statSets[0]!.internal).toEqual(['scaled_damage = 23']);
  });

  it('downloads each file once', async () => {
    await getGemDetails('Shock and Awe', 18);
    const calls = fetchMock.mock.calls.length;
    await getGemDetails('Shock and Awe', 1);
    const repeated = fetchMock.mock.calls.slice(calls).map(([url]) => url);
    expect(repeated.filter((url) => !url.includes('missing_file'))).toEqual([]);
  });

  it('suggests similar names', async () => {
    await expect(getGemDetails('Shock')).rejects.toThrow('Similar names: Shock and Awe.');
    await expect(getGemDetails('zzz')).rejects.toThrow('No gem named "zzz".');
  });

  it('reports a gem without skill data', async () => {
    await expect(getGemDetails('Dataless')).rejects.toThrow('no skill data');
  });

  it('retries after a failed download', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 500 }));
    await expect(getGemDetails('Shock and Awe')).rejects.toThrow('HTTP 500');
    expect(await getGemDetails('Shock and Awe')).toHaveLength(1);
  });
});

describe('matchesSkillTypes', () => {
  it.each([
    { rule: ['Attack', 'Hit', 'AND'], types: ['Attack', 'Hit'], expected: true },
    { rule: ['Attack', 'Hit', 'AND'], types: ['Attack'], expected: false },
    { rule: ['Attack', 'Hit', 'OR'], types: ['Hit'], expected: true },
    { rule: ['Attack', 'NOT'], types: ['Spell'], expected: true },
    { rule: ['Strike', 'Slam'], types: ['Slam'], expected: true },
    { rule: [], types: ['Slam'], expected: false },
  ])('$rule against $types is $expected', ({ rule, types, expected }) => {
    expect(matchesSkillTypes(rule, types)).toBe(expected);
  });
});

describe('checkSupport', () => {
  it('works for the skill that hits, not for the buff', async () => {
    const support = (await getGemDetails('Elemental Focus'))[0]!.effects[0]!;
    const [buff, bolts] = (await getGemDetails('Shock and Awe'))[0]!.effects;
    expect(checkSupport(support, buff!)).toEqual({ works: false, reason: 'needs: Hit' });
    expect(checkSupport(support, bolts!).works).toBe(true);
    expect(checkSupport({ ...support, excludeSkillTypes: ['Attack'] }, bolts!).works).toBe(false);
    expect(checkSupport(support, { ...bolts!, cannotBeSupported: true }).works).toBe(false);
  });
});
