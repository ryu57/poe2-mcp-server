/**
 * Passive tree data: turns the node IDs stored in PoB builds into names and stats.
 *
 * The data is Path of Building's own tree export, fetched once per tree version and
 * kept in memory.
 */

import { USER_AGENT } from './http.js';
import type { PobBuild, PobPassiveTree, PobResolvedPassive, PobResolvedTree } from './pob.js';

const TREE_DATA_URL =
  'https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/dev/src/TreeData';
const FETCH_TIMEOUT_MS = 30_000;

/**
 * An alternative version of a passive: either a choice the player makes (effectId), or a
 * replacement some classes get automatically (forClass).
 */
interface PassiveOption {
  effectId: number | null;
  /** Class or ascendancy that sees this version instead of the default one. */
  forClass: string | null;
  name: string;
  stats: string[];
}

/** A node of the passive tree. */
export interface PassiveNode {
  name: string;
  ascendancy: string | null;
  isKeystone: boolean;
  isNotable: boolean;
  isJewelSocket: boolean;
  stats: string[];
  options: PassiveOption[];
  /** IDs of linked nodes. Each link is stored on one of its two ends only. */
  connections: number[];
  isClassStart: boolean;
  /** Cannot be bought with ordinary points: decoration, or locked behind something else. */
  isRestricted: boolean;
}

/** Keys that mark nodes ordinary passive points cannot buy. */
const RESTRICTED_KEYS = new Set([
  'isOnlyImage',
  'isOnlyWeaponSet',
  'unlockConstraint',
  'variantRequirement',
]);

function unescapeLua(text: string): string {
  return text.replace(/\\(.)/g, (_, char: string) => (char === 'n' ? ' ' : char));
}

/**
 * Parse the `nodes` table of a PoB tree.lua file.
 * The file is machine-generated with one entry per line, so indentation gives the nesting.
 */
export function parseTreeLua(lua: string): Map<number, PassiveNode> {
  const nodes = new Map<number, PassiveNode>();
  let inNodes = false;
  let node: PassiveNode | null = null;
  let option: PassiveOption | null = null;
  let section = '';

  for (const line of lua.split(/\r?\n/)) {
    const content = line.trimStart();
    const depth = line.length - content.length;

    if (depth === 1) {
      inNodes = content.startsWith('nodes={');
      continue;
    }
    if (!inNodes) continue;

    if (depth === 2) {
      const id = /^\[(\d+)\]=\{/.exec(content)?.[1];
      section = '';
      option = null;
      node = null;
      if (id) {
        node = {
          name: '',
          ascendancy: null,
          isKeystone: false,
          isNotable: false,
          isJewelSocket: false,
          stats: [],
          options: [],
          connections: [],
          isClassStart: false,
          isRestricted: false,
        };
        nodes.set(Number(id), node);
      }
      continue;
    }
    if (!node) continue;

    const [, key, value] = /^\[?"?([\w ]+)"?\]?=(.*?),?$/.exec(content) ?? [];
    if (!key || value === undefined) continue;
    const text = /^"(.*)"$/.exec(value)?.[1];

    if (depth === 3) {
      section = value.startsWith('{') ? key : '';
      if (key === 'name' && text) node.name = unescapeLua(text);
      else if (key === 'ascendancyName' && text) node.ascendancy = unescapeLua(text);
      else if (key === 'isKeystone') node.isKeystone = value === 'true';
      else if (key === 'isNotable') node.isNotable = value === 'true';
      else if (key === 'isJewelSocket') node.isJewelSocket = value === 'true';
      else if (key === 'classesStart') node.isClassStart = true;
      else if (RESTRICTED_KEYS.has(key)) node.isRestricted = true;
    } else if (section === 'stats' && depth === 4 && text) {
      node.stats.push(unescapeLua(text));
    } else if (section === 'connections' && depth === 5 && key === 'id') {
      node.connections.push(Number(value));
    } else if (section === 'options') {
      if (depth === 4) {
        const forClass = /^(?:\["([^"]+)"\]|([A-Za-z]\w*))=\{/.exec(content);
        option = {
          effectId: null,
          forClass: forClass ? (forClass[1] ?? forClass[2] ?? null) : null,
          name: '',
          stats: [],
        };
        node.options.push(option);
      } else if (option && depth === 5) {
        if (key === 'effectId') option.effectId = Number(value);
        else if (key === 'name' && text) option.name = unescapeLua(text);
      } else if (option && depth === 6 && text && /^\d+$/.test(key)) {
        option.stats.push(unescapeLua(text));
      }
    }
  }
  return nodes;
}

const treeCache = new Map<string, Promise<Map<number, PassiveNode>>>();

/** Clear cached tree data (for tests). */
export function clearPassiveTreeCache(): void {
  treeCache.clear();
}

async function loadPassiveTree(version: string): Promise<Map<number, PassiveNode>> {
  const res = await fetch(`${TREE_DATA_URL}/${version}/tree.lua`, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`No passive tree data for version ${version} (HTTP ${res.status})`);
  const nodes = parseTreeLua(await res.text());
  if (nodes.size === 0) throw new Error(`Passive tree data for version ${version} is empty`);
  return nodes;
}

/**
 * Get all passive nodes for a tree version, keyed by node ID. Failures are not cached.
 * @param version - Tree version as stored in PoB builds, e.g. "1_0"
 */
export function getPassiveTree(version: string): Promise<Map<number, PassiveNode>> {
  const key = version.replace('.', '_');
  if (!/^\d+_\d+$/.test(key)) {
    return Promise.reject(new Error(`Unrecognized passive tree version "${version}"`));
  }
  let tree = treeCache.get(key);
  if (!tree) {
    tree = loadPassiveTree(key);
    treeCache.set(key, tree);
    tree.catch(() => treeCache.delete(key));
  }
  return tree;
}

/** The node as a given class sees it: some classes get a different passive in the same spot. */
export function passiveForClass(node: PassiveNode, classes: string[]): PassiveNode {
  const version = node.options.find((o) => o.forClass !== null && classes.includes(o.forClass));
  return version ? { ...node, name: version.name || node.name, stats: version.stats } : node;
}

/**
 * Name the allocated passives of a build and total up its small ones.
 * @param classes - The character's class and ascendancy names
 */
export function resolvePassives(
  tree: PobPassiveTree,
  nodes: Map<number, PassiveNode>,
  classes: string[] = [],
): PobResolvedTree {
  const resolved: PobResolvedTree = {
    ascendancy: [],
    keystones: [],
    notables: [],
    small: [],
    jewelSockets: 0,
    unknownNodes: 0,
  };
  const small = new Map<string, number>();

  for (const id of tree.allocatedNodes) {
    const baseNode = nodes.get(id);
    if (!baseNode) {
      resolved.unknownNodes++;
      continue;
    }
    const node = passiveForClass(baseNode, classes);
    if (node.isJewelSocket) {
      resolved.jewelSockets++;
      continue;
    }

    if (node.isKeystone || node.isNotable) {
      const choice = node.options.find(
        (o) => o.effectId !== null && o.effectId === tree.chosenEffects[id],
      );
      const passive: PobResolvedPassive = {
        name: choice ? `${node.name}: ${choice.name}` : node.name,
        stats: choice ? choice.stats : node.stats,
        weaponSet: tree.weaponSetNodes[id] ?? null,
      };
      if (node.ascendancy) resolved.ascendancy.push(passive);
      else if (node.isKeystone) resolved.keystones.push(passive);
      else resolved.notables.push(passive);
      continue;
    }

    const attribute = tree.attributeNodes[id];
    const stats = attribute
      ? (node.options.find((o) => o.name === attribute)?.stats ?? node.stats)
      : node.stats;
    for (const stat of stats) small.set(stat, (small.get(stat) ?? 0) + 1);
  }

  resolved.small = [...small]
    .map(([stat, count]) => ({ stat, count }))
    .sort((a, b) => b.count - a.count);
  return resolved;
}

/**
 * Return the build with its passives named.
 * Tree data is a nice-to-have, so the build comes back unchanged if it cannot be loaded.
 */
export async function withResolvedPassives(build: PobBuild): Promise<PobBuild> {
  if (build.tree.allocatedNodes.length === 0) return build;
  try {
    const nodes = await getPassiveTree(build.tree.version);
    const { className, ascendancy } = build.metadata;
    const classes = ascendancy ? [className, ascendancy] : [className];
    return { ...build, resolvedTree: resolvePassives(build.tree, nodes, classes) };
  } catch {
    return build;
  }
}
