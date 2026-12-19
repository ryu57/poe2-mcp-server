import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  clearPassiveTreeCache,
  getPassiveTree,
  parseTreeLua,
  resolvePassives,
  withResolvedPassives,
} from './passives.js';
import { comparePobBuilds, parsePobXml } from './pob.js';

/** Trimmed from PathOfBuilding-PoE2 src/TreeData/1_0/tree.lua. */
const TREE_LUA = `return {
	groups={
		[635]={
			nodes={
				[1]=51618
			}
		}
	},
	nodes={
		[635]={
			ascendancyName="Master at Arms",
			connections={
				[1]={
					id=42459,
					orbit=6
				}
			},
			flavourText="The warbands wage war eternal.\\nChoose a side.",
			isMultipleChoiceVariant=true,
			isNotable=true,
			name="Lessons in War",
			options={
				[1]={
					effectId=19007,
					name="Redblade",
					stats={
						[1]="Grants Skill: Forge of the Molten One"
					}
				},
				[2]={
					effectId=19993,
					name="Mutewind",
					stats={
						[1]="Grants Skill: Tempest of the Snowy Peaks"
					}
				}
			},
			skill=635,
			stats={
				[1]="Select a Skill"
			}
		},
		[2847]={
			isAttribute=true,
			name="Attribute",
			options={
				[1]={
					id=26297,
					name="Strength",
					stats={
						[1]="+5 to Strength"
					}
				}
			},
			stats={
				[1]="+5 to any Attribute"
			}
		},
		[32349]={
			isKeystone=true,
			name="Giant's Blood",
			stats={
				[1]="Triple Attribute requirements of Martial Weapons",
				[2]="Inherent Life granted by Strength is halved"
			}
		},
		[2394]={
			isNotable=true,
			name="Blade Flurry",
			stats={
				[1]="8% increased Attack Speed while Dual Wielding"
			}
		},
		[100]={
			name="Sword Damage",
			stats={
				[1]="12% increased Damage with Swords"
			}
		},
		[101]={
			name="Sword Damage",
			stats={
				[1]="12% increased Damage with Swords"
			}
		},
		[44836]={
			isNotable=true,
			isSwitchable=true,
			name="Feel no Pain",
			options={
				Duelist={
					id=49869,
					name="Effortless Grace",
					stats={
						[1]="20% increased Stun Threshold"
					}
				},
				["Abyssal Lich"]={
					id=1,
					name="Lich Version",
					stats={
						[1]="Lich stat"
					}
				}
			},
			stats={
				[1]="20% increased Armour and Evasion Rating"
			}
		},
		[63132]={
			isJewelSocket=true,
			name="Jewel Socket",
			stats={
			}
		}
	},
	tree="Default"
}`;

const buildXml = (nodes: string, extra = '') => `
<PathOfBuilding2>
  <Build className="Duelist" ascendClassName="Master at Arms" level="78" mainSocketGroup="1">
    <PlayerStat stat="Life" value="1566"/>
    <PlayerStat stat="TotalEHP" value="5540.52"/>
    <PlayerStat stat="Broken" value="nan"/>
  </Build>
  <Config activeConfigSet="1"><ConfigSet id="1">
    <Input boolean="true" name="useFrenzyCharges"/>
  </ConfigSet></Config>
  <Tree activeSpec="1">
    <Spec nodes="${nodes}" treeVersion="1_0">${extra}</Spec>
  </Tree>
</PathOfBuilding2>`;

const OVERRIDES = `
  <WeaponSet1 nodes="2394"/>
  <Overrides>
    <VariantOverride effectId="19007" nodeId="635"/>
    <AttributeOverride dexNodes="" intNodes="" strNodes="2847"/>
  </Overrides>`;

const stubTree = () => {
  const fetchFn = vi.fn<(url: string) => Promise<Response>>(async () => new Response(TREE_LUA));
  vi.stubGlobal('fetch', fetchFn);
  return fetchFn;
};

beforeEach(() => clearPassiveTreeCache());
afterEach(() => vi.unstubAllGlobals());

describe('parsePobXml build details', () => {
  it('reads stats, choices, weapon set nodes and config', () => {
    const build = parsePobXml(buildXml('635,2394', OVERRIDES), 'code');

    expect(build.stats).toEqual({ Life: 1566, TotalEHP: 5540.52 });
    expect(build.config).toEqual({ useFrenzyCharges: true });
    expect(build.tree.chosenEffects).toEqual({ 635: 19007 });
    expect(build.tree.attributeNodes).toEqual({ 2847: 'Strength' });
    expect(build.tree.weaponSetNodes).toEqual({ 2394: 1 });
  });
});

describe('parseTreeLua', () => {
  it('reads only the nodes table, with stats and options kept apart', () => {
    const nodes = parseTreeLua(TREE_LUA.replace(/\n/g, '\r\n'));

    expect(nodes.size).toBe(8);
    expect(nodes.get(635)).toEqual({
      name: 'Lessons in War',
      ascendancy: 'Master at Arms',
      isKeystone: false,
      isNotable: true,
      isJewelSocket: false,
      stats: ['Select a Skill'],
      options: [
        {
          effectId: 19007,
          forClass: null,
          name: 'Redblade',
          stats: ['Grants Skill: Forge of the Molten One'],
        },
        {
          effectId: 19993,
          forClass: null,
          name: 'Mutewind',
          stats: ['Grants Skill: Tempest of the Snowy Peaks'],
        },
      ],
      connections: [42459],
      isClassStart: false,
      isRestricted: false,
    });
  });
});

describe('resolvePassives', () => {
  it('names major passives, totals small ones and applies choices', () => {
    const { tree } = parsePobXml(
      buildXml('635,2847,32349,2394,100,101,63132,999999', OVERRIDES),
      'code',
    );

    expect(resolvePassives(tree, parseTreeLua(TREE_LUA))).toEqual({
      ascendancy: [
        {
          name: 'Lessons in War: Redblade',
          stats: ['Grants Skill: Forge of the Molten One'],
          weaponSet: null,
        },
      ],
      keystones: [expect.objectContaining({ name: "Giant's Blood" })],
      notables: [expect.objectContaining({ name: 'Blade Flurry', weaponSet: 1 })],
      small: [
        { stat: '12% increased Damage with Swords', count: 2 },
        { stat: '+5 to Strength', count: 1 },
      ],
      jewelSockets: 1,
      unknownNodes: 1,
    });
  });
});

describe('tree structure', () => {
  it.each([
    { line: 'isOnlyImage=true,', field: 'isRestricted' },
    { line: 'unlockConstraint={\n\t\t\t\tascendancy="Oracle"\n\t\t\t},', field: 'isRestricted' },
    { line: 'classesStart={\n\t\t\t\t[1]="Duelist"\n\t\t\t},', field: 'isClassStart' },
  ] as const)('sets $field from $line', ({ line, field }) => {
    const nodes = parseTreeLua(
      `return {\n\tnodes={\n\t\t[1]={\n\t\t\t${line}\n\t\t\tname="A"\n\t\t}\n\t}\n}`,
    );
    expect(nodes.get(1)).toMatchObject({ name: 'A', [field]: true });
  });
});

describe('class-specific passives', () => {
  const nameFor = (classes: string[]) => {
    const { tree } = parsePobXml(buildXml('44836'), 'code');
    return resolvePassives(tree, parseTreeLua(TREE_LUA), classes).notables[0];
  };

  it('shows the version the class or ascendancy sees', () => {
    expect(nameFor(['Duelist', 'Master at Arms'])).toEqual({
      name: 'Effortless Grace',
      stats: ['20% increased Stun Threshold'],
      weaponSet: null,
    });
    expect(nameFor(['Witch', 'Abyssal Lich'])?.name).toBe('Lich Version');
    expect(nameFor(['Warrior', 'Titan'])?.name).toBe('Feel no Pain');
  });

  it('uses the class of the build being resolved', async () => {
    stubTree();
    const build = await withResolvedPassives(parsePobXml(buildXml('44836'), 'code'));
    expect(build.resolvedTree?.notables[0]?.name).toBe('Effortless Grace');
  });
});

describe('getPassiveTree', () => {
  it('downloads each version once, accepting dotted versions', async () => {
    const fetchFn = stubTree();
    await Promise.all([getPassiveTree('1_0'), getPassiveTree('1.0')]);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0]![0]).toMatch(/\/TreeData\/1_0\/tree\.lua$/);
  });

  it('rejects odd versions without a request', async () => {
    const fetchFn = stubTree();
    await expect(getPassiveTree('../secrets')).rejects.toThrow('Unrecognized');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('retries after a failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 404 })),
    );
    await expect(getPassiveTree('1_0')).rejects.toThrow('HTTP 404');
    stubTree();
    expect((await getPassiveTree('1_0')).size).toBe(8);
  });
});

describe('withResolvedPassives', () => {
  it('returns the build unchanged when tree data is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const build = parsePobXml(buildXml('635'), 'code');
    expect(await withResolvedPassives(build)).toBe(build);
  });

  it('lets a comparison name the differing passives', async () => {
    stubTree();
    const current = await withResolvedPassives(parsePobXml(buildXml('32349,635'), 'code'));
    const reference = await withResolvedPassives(parsePobXml(buildXml('32349,2394'), 'code'));

    const { tree } = comparePobBuilds(current, reference);
    expect(tree.matchingKeystones).toEqual(["Giant's Blood"]);
    expect(tree.missingPassives.map((p) => p.name)).toEqual(['Blade Flurry']);
    expect(tree.extraPassives.map((p) => p.name)).toEqual(['Lessons in War']);
  });

  it('does not report every passive as different when only one tree resolved', async () => {
    const unresolved = parsePobXml(buildXml('635'), 'code');
    stubTree();
    const reference = await withResolvedPassives(parsePobXml(buildXml('2394'), 'code'));
    expect(comparePobBuilds(unresolved, reference).tree.missingPassives).toEqual([]);
  });
});
