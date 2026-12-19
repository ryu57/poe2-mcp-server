/**
 * Minimal reader for the Lua table literals in Path of Building's generated data files.
 *
 * It reads data, it does not run Lua: function bodies, calls and arithmetic become null.
 */

export type LuaValue = string | number | boolean | null | LuaTable;

/** A Lua table. Positional entries are keyed 1, 2, 3 and so on, as in Lua. */
export type LuaTable = Map<string | number, LuaValue>;

const IDENTIFIER = /[A-Za-z_][\w.]*/y;
const NUMBER = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const SPACE = /(?:\s+|--[^\n]*)*/y;
const OPENERS = '{([';
const CLOSERS = '})]';

class LuaReader {
  constructor(
    private readonly text: string,
    private pos: number,
  ) {}

  private match(pattern: RegExp): string | null {
    pattern.lastIndex = this.pos;
    const found = pattern.exec(this.text)?.[0] ?? null;
    if (found !== null) this.pos += found.length;
    return found;
  }

  private peek(): string {
    this.match(SPACE);
    return this.text[this.pos] ?? '';
  }

  private fail(what: string): never {
    throw new Error(`Unexpected Lua data at offset ${this.pos}: ${what}`);
  }

  private string(): string {
    const quote = this.text[this.pos++];
    let out = '';
    while (this.pos < this.text.length) {
      const char = this.text[this.pos++]!;
      if (char === quote) return out;
      if (char === '\\') {
        const escaped = this.text[this.pos++] ?? '';
        out += escaped === 'n' ? '\n' : escaped;
      } else {
        out += char;
      }
    }
    return this.fail('unterminated string');
  }

  /** Skip the rest of an expression, up to the comma or bracket that ends it. */
  private skipExpression(): void {
    let depth = 0;
    while (this.pos < this.text.length) {
      const char = this.peek();
      if (char === '"' || char === "'") {
        this.string();
        continue;
      }
      if (depth === 0 && (char === ',' || char === ';' || CLOSERS.includes(char))) return;
      if (OPENERS.includes(char)) depth++;
      else if (CLOSERS.includes(char)) depth--;
      this.pos++;
    }
  }

  /** Skip a function body: in generated files its `end` has the indent of the line it starts on. */
  private skipFunction(): void {
    const lineStart = this.text.lastIndexOf('\n', this.pos) + 1;
    const indent = /^[ \t]*/.exec(this.text.slice(lineStart, this.pos))![0];
    const end = this.text.indexOf(`\n${indent}end`, this.pos);
    if (end === -1) this.fail('function without end');
    this.pos = end + indent.length + 4;
  }

  value(): LuaValue {
    const char = this.peek();
    if (char === '{') return this.table();

    let value: LuaValue;
    if (char === '"' || char === "'") {
      value = this.string();
    } else {
      const number = this.match(NUMBER);
      const word = number === null ? this.match(IDENTIFIER) : null;
      if (number !== null) value = Number(number);
      else if (word === null) return this.fail(`"${char}"`);
      else if (word === 'function') {
        this.skipFunction();
        return null;
      } else if (word === 'true' || word === 'false') value = word === 'true';
      else if (word === 'nil') value = null;
      // Enum members such as SkillType.Attack are read as their own name
      else value = word.slice(word.lastIndexOf('.') + 1);
    }

    if (!',;}]'.includes(this.peek())) {
      this.skipExpression();
      return null;
    }
    return value;
  }

  table(): LuaTable {
    if (this.peek() !== '{') this.fail('expected a table');
    this.pos++;
    const table: LuaTable = new Map();
    let position = 1;

    while (this.peek() !== '}') {
      if (this.pos >= this.text.length) this.fail('unterminated table');
      let key: string | number | null = null;

      if (this.text[this.pos] === '[') {
        this.pos++;
        const parsed = this.value();
        if (typeof parsed !== 'string' && typeof parsed !== 'number') return this.fail('bad key');
        if (this.peek() !== ']') this.fail('expected ]');
        this.pos++;
        if (this.peek() !== '=') this.fail('expected =');
        this.pos++;
        key = parsed;
      } else {
        const start = this.pos;
        const word = this.match(IDENTIFIER);
        if (word !== null && this.peek() === '=') {
          this.pos++;
          key = word;
        } else {
          this.pos = start;
        }
      }

      table.set(key ?? position++, this.value());
      const separator = this.peek();
      if (separator === ',' || separator === ';') this.pos++;
      else if (separator !== '}') this.fail('expected , or }');
    }
    this.pos++;
    return table;
  }
}

/**
 * Read the table literal that starts at or after an offset.
 * @param text - Lua source
 * @param from - Offset to look from
 */
export function parseLuaTable(text: string, from = 0): LuaTable {
  const start = text.indexOf('{', from);
  if (start === -1) throw new Error('No Lua table found');
  return new LuaReader(text, start).table();
}

/** The nested table under a key, or an empty one. */
export function luaTable(table: LuaTable, key: string | number): LuaTable {
  const value = table.get(key);
  return value instanceof Map ? value : new Map();
}

/** The positional entries of a table, in order. */
export function luaList(table: LuaTable): LuaValue[] {
  const list: LuaValue[] = [];
  for (let i = 1; table.has(i); i++) list.push(table.get(i)!);
  return list;
}

/** The string under a key, or an empty one. */
export function luaString(table: LuaTable, key: string | number): string {
  const value = table.get(key);
  return typeof value === 'string' ? value : '';
}

/** The number under a key, or null. */
export function luaNumber(table: LuaTable, key: string | number): number | null {
  const value = table.get(key);
  return typeof value === 'number' ? value : null;
}
