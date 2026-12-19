import { describe, it, expect } from 'vitest';
import { luaList, luaNumber, luaString, luaTable, parseLuaTable } from './lua.js';

describe('parseLuaTable', () => {
  it('reads keys, positions, nesting and comments', () => {
    const table = parseLuaTable(`-- header
return {
	name = "Shock \\"and\\" Awe", -- trailing comment
	["key with space"]=-1.5,
	[7]=true,
	list={ 10, "two", nil },
}`);
    expect(luaString(table, 'name')).toBe('Shock "and" Awe');
    expect(luaNumber(table, 'key with space')).toBe(-1.5);
    expect(table.get(7)).toBe(true);
    expect(luaList(luaTable(table, 'list'))).toEqual([10, 'two', null]);
  });

  it('reads enum members by name, as keys and values', () => {
    const table = parseLuaTable(
      '{ types = { [SkillType.Hit] = true, }, need = { SkillType.AND, } }',
    );
    expect(luaTable(table, 'types').get('Hit')).toBe(true);
    expect(luaList(luaTable(table, 'need'))).toEqual(['AND']);
  });

  it('skips code without losing what follows', () => {
    const table = parseLuaTable(`{
	damageFunc = function(skill, output)
		if output.x then
			return { 1 }
		end
	end,
	map = { mod("Damage", "MORE", { type = "x,}" }), },
	divided = 1 / 60,
	after = 5,
}`);
    expect(table.get('damageFunc')).toBeNull();
    expect(luaList(luaTable(table, 'map'))).toEqual([null]);
    expect(table.get('divided')).toBeNull();
    expect(table.get('after')).toBe(5);
  });

  it('starts at the first table after the offset', () => {
    const text = 'a = { v = 1 }\nb = { v = 2 }';
    expect(luaNumber(parseLuaTable(text, text.indexOf('b =')), 'v')).toBe(2);
  });

  it.each(['', '{ a = 1', '{ a = "x', '{ a = 1 ] }', '{ f = function() }'])(
    'rejects malformed input %j',
    (text) => {
      expect(() => parseLuaTable(text)).toThrow();
    },
  );
});
