import { describe, it, expect } from 'vitest';
import { findReachable, findRefunds, matchesTerm, sumStats } from './planner.js';
import type { PassiveNode } from './passives.js';
import type { PobPassiveTree } from './pob.js';

function node(name: string, stats: string[], extra: Partial<PassiveNode> = {}): PassiveNode {
  return {
    name,
    stats,
    ascendancy: null,
    isKeystone: false,
    isNotable: false,
    isJewelSocket: false,
    options: [],
    connections: [],
    isClassStart: false,
    isRestricted: false,
    ...extra,
  };
}

/**
 * 1 start - 2 - 3 Guard (notable) - 4 - 5 Bulwark (notable)
 *                                 \ 6 - 5
 *                 3 - 7 locked - 8 Hidden,  2 - 9 (weapon set 1) - 10 Swift,  4 - 11 socket
 */
const NODES = new Map<number, PassiveNode>([
  [1, node('DUELIST', [], { isClassStart: true, connections: [2] })],
  [2, node('Armour', ['10% increased Armour'], { connections: [3, 9] })],
  [3, node('Guard', ['20% increased Armour'], { isNotable: true, connections: [4, 6, 7] })],
  [4, node('Life', ['5% increased Life'], { connections: [5, 11] })],
  [5, node('Bulwark', ['30% increased Armour'], { isNotable: true })],
  [6, node('Armour', ['10% increased Armour'], { connections: [5] })],
  [7, node('Locked', ['1% increased Armour'], { isRestricted: true, connections: [8] })],
  [8, node('Hidden', ['99% increased Armour'], { isNotable: true })],
  [9, node('Speed', ['3% increased Attack Speed'], { connections: [10] })],
  [
    10,
    node('Swift', ['9% increased Attack Speed'], {
      isNotable: true,
      options: [
        { effectId: null, forClass: 'Duelist', name: 'Sure', stats: ['9% increased Accuracy'] },
      ],
    }),
  ],
  [11, node('Socket', [], { isJewelSocket: true })],
]);

function tree(allocatedNodes: number[], weaponSetNodes: Record<number, number> = {}) {
  return { version: '1_0', allocatedNodes, weaponSetNodes } as PobPassiveTree;
}

const find = (allocated: PobPassiveTree, terms: string[], points = 6, classes = ['Duelist']) =>
  findReachable(allocated, NODES, classes, terms, points);

describe('findReachable', () => {
  it('prefers the equally short route with more matching passives', () => {
    expect(find(tree([1, 2, 3]), ['increased armour'])).toEqual([
      {
        name: 'Bulwark',
        stats: ['30% increased Armour'],
        cost: 2,
        totals: ['40% increased Armour'],
      },
    ]);
  });

  it('follows links backwards and respects the point limit', () => {
    expect(find(tree([1, 2, 3, 6, 5]), ['jewel socket']).map((p) => p.cost)).toEqual([2]);
    expect(find(tree([1, 2, 3]), ['bulwark'], 1)).toEqual([]);
  });

  it('uses the version of a passive the class gets', () => {
    expect(find(tree([1, 2]), ['accuracy']).map((p) => p.name)).toEqual(['Sure']);
    expect(find(tree([1, 2]), ['attack speed'])).toEqual([]);
    expect(find(tree([1, 2]), ['attack speed'], 6, ['Monk']).map((p) => p.name)).toEqual(['Swift']);
  });

  it('does not start from passives of a single weapon set', () => {
    expect(find(tree([1, 2, 9], { 9: 1 }), ['sure'])).toEqual([]);
  });
});

describe('findRefunds', () => {
  it('lists what each notable holds up, least first', () => {
    expect(findRefunds(tree([1, 2, 3, 4, 5]), NODES, ['Duelist'])).toEqual([
      { name: 'Bulwark', stats: ['30% increased Armour'], alsoLost: [] },
      { name: 'Guard', stats: ['20% increased Armour'], alsoLost: ['Life', 'Bulwark'] },
    ]);
  });

  it('ignores loops and passives granted off the tree', () => {
    const refunds = findRefunds(tree([1, 2, 3, 4, 6, 5, 8]), NODES, ['Duelist'])!;
    expect(refunds.map((r) => r.name)).toEqual(['Bulwark', 'Guard']);
  });

  it('returns null without a class start', () => {
    expect(findRefunds(tree([2, 3]), NODES, [])).toBeNull();
  });
});

describe('matchesTerm', () => {
  it.each([
    { term: 'guard', expected: true },
    { term: 'armour increased', expected: true },
    { term: 'armour evasion', expected: false },
    { term: 'jewel socket', expected: false },
  ])('"$term" is $expected', ({ term, expected }) => {
    expect(matchesTerm(NODES.get(3)!, term)).toBe(expected);
  });
});

describe('sumStats', () => {
  it('adds stats that differ in one number and keeps the rest apart', () => {
    expect(
      sumStats([
        '10% increased Armour',
        '2.5% increased Armour',
        'Adds 1 to 5',
        'Immune',
        'Immune',
      ]),
    ).toEqual(['12.5% increased Armour', 'Adds 1 to 5', 'Immune']);
  });
});
