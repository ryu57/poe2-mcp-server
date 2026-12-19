/** Passive tree planning: nearest passives worth taking, and what is safe to refund. */

import { passiveForClass, type PassiveNode } from './passives.js';
import type { PobPassiveTree } from './pob.js';

/** A keystone, notable or jewel socket within reach. */
export interface ReachablePassive {
  name: string;
  stats: string[];
  /** Points needed, including the passives on the way. */
  cost: number;
  /** Combined stats of every passive bought, the target included. */
  totals: string[];
}

/** An allocated keystone or notable, and what depends on it. */
export interface RefundOption {
  name: string;
  stats: string[];
  /** Names of the other passives that would be cut off from the class start. */
  alsoLost: string[];
}

/** Whether ordinary passive points can be spent on a node. */
function isBuyable(node: PassiveNode): boolean {
  return !node.ascendancy && !node.isRestricted && (node.stats.length > 0 || node.isJewelSocket);
}

/** Links between nodes, usable in both directions. */
function buildLinks(nodes: Map<number, PassiveNode>): Map<number, Set<number>> {
  const links = new Map<number, Set<number>>();
  const link = (from: number, to: number) => {
    const set = links.get(from);
    if (set) set.add(to);
    else links.set(from, new Set([to]));
  };
  for (const [id, node] of nodes) {
    for (const other of node.connections) {
      link(id, other);
      link(other, id);
    }
  }
  return links;
}

/**
 * Whether a passive fits a search term: its name contains the term, or one of its stats
 * contains every word of it.
 */
export function matchesTerm(node: PassiveNode, term: string): boolean {
  const wanted = term.toLowerCase().trim();
  if (node.name.toLowerCase().includes(wanted)) return true;
  if (node.isJewelSocket && 'jewel socket'.includes(wanted)) return true;
  const words = wanted.split(/\s+/);
  return node.stats.some((stat) => {
    const text = stat.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** Add up stats that differ only in one number: two "10% increased Armour" become 20%. */
export function sumStats(stats: string[]): string[] {
  const totals = new Map<string, { value: number; text: string }>();
  for (const stat of stats) {
    const numbers = stat.match(/\d+(?:\.\d+)?/g) ?? [];
    const summable = numbers.length === 1;
    const key = summable ? stat.replace(numbers[0]!, '#') : stat;
    const value = summable ? Number(numbers[0]) : 0;
    const total = totals.get(key);
    if (total) total.value += value;
    else totals.set(key, { value, text: key });
  }
  return [...totals.values()].map(({ value, text }) =>
    text.replace('#', String(Math.round(value * 100) / 100)),
  );
}

/**
 * Find keystones, notables and jewel sockets matching any search term, nearest first.
 * Of equally short routes it takes the one with the most matching passives on the way.
 * Passives that only count in one weapon set are not used as starting points.
 */
export function findReachable(
  tree: PobPassiveTree,
  nodes: Map<number, PassiveNode>,
  classes: string[],
  terms: string[],
  maxPoints: number,
): ReachablePassive[] {
  const links = buildLinks(nodes);
  const allocated = new Set(tree.allocatedNodes);
  const seen = (id: number) => passiveForClass(nodes.get(id)!, classes);
  const matches = (node: PassiveNode) => terms.some((term) => matchesTerm(node, term));

  interface Step {
    cost: number;
    score: number;
    from: number | null;
  }
  const steps = new Map<number, Step>();
  for (const id of allocated) {
    const node = nodes.get(id);
    if (node && !node.ascendancy && tree.weaponSetNodes[id] === undefined) {
      steps.set(id, { cost: 0, score: 0, from: null });
    }
  }

  // Breadth-first: every node of one cost is settled before the next cost is expanded
  const queue = [...steps.keys()];
  for (const id of queue) {
    const step = steps.get(id)!;
    if (step.cost >= maxPoints) continue;
    for (const next of links.get(id) ?? []) {
      const node = nodes.get(next);
      if (!node || allocated.has(next) || !isBuyable(node)) continue;
      const score = step.score + (matches(seen(next)) ? 1 : 0);
      const known = steps.get(next);
      if (!known) {
        steps.set(next, { cost: step.cost + 1, score, from: id });
        queue.push(next);
      } else if (known.cost === step.cost + 1 && score > known.score) {
        steps.set(next, { ...known, score, from: id });
      }
    }
  }

  const found: Array<ReachablePassive & { score: number }> = [];
  for (const [id, { cost, score }] of steps) {
    const node = seen(id);
    if (cost === 0 || !(node.isNotable || node.isKeystone || node.isJewelSocket)) continue;
    if (!matches(node)) continue;
    const stats: string[] = [];
    for (let at = id; steps.get(at)!.from !== null; at = steps.get(at)!.from!) {
      stats.push(...seen(at).stats);
    }
    const name = node.isJewelSocket ? 'Jewel Socket' : node.name;
    found.push({ name, stats: node.stats, cost, totals: sumStats(stats), score });
  }
  return found
    .sort((a, b) => a.cost - b.cost || b.score - a.score || a.name.localeCompare(b.name))
    .map(({ name, stats, cost, totals }) => ({ name, stats, cost, totals }));
}

/**
 * Work out what each allocated keystone and notable holds up, least first.
 * @returns Null if the build does not include its class start, so nothing can be traced
 */
export function findRefunds(
  tree: PobPassiveTree,
  nodes: Map<number, PassiveNode>,
  classes: string[],
): RefundOption[] | null {
  const links = buildLinks(nodes);
  const allocated = new Set(
    tree.allocatedNodes.filter((id) => nodes.has(id) && !nodes.get(id)!.ascendancy),
  );
  const start = [...allocated].find((id) => nodes.get(id)!.isClassStart);
  if (start === undefined) return null;

  const reachableWithout = (removed: number | null): Set<number> => {
    const reached = new Set([start]);
    for (const id of reached) {
      for (const next of links.get(id) ?? []) {
        if (next !== removed && allocated.has(next)) reached.add(next);
      }
    }
    return reached;
  };
  // Some passives are granted off the tree, e.g. by an amulet, so they never depend on anything
  const connected = reachableWithout(null);

  const options: RefundOption[] = [];
  for (const id of connected) {
    const node = passiveForClass(nodes.get(id)!, classes);
    if (!node.isNotable && !node.isKeystone) continue;
    const reached = reachableWithout(id);
    const alsoLost = [...connected]
      .filter((other) => other !== id && !reached.has(other))
      .map((other) => passiveForClass(nodes.get(other)!, classes).name);
    options.push({ name: node.name, stats: node.stats, alsoLost });
  }
  return options.sort(
    (a, b) => a.alsoLost.length - b.alsoLost.length || a.name.localeCompare(b.name),
  );
}
