/** Reads the part of the Dataview query language that Worldbook supports. It never runs code. */

export type Expression =
  | { kind: 'value'; value: string | number | boolean | null }
  | { kind: 'date'; text: string }
  | { kind: 'today'; hasTime: boolean }
  | { kind: 'field'; name: string }
  | { kind: 'file'; part: FilePart }
  | { kind: 'row' }
  | { kind: 'list'; items: Expression[] }
  | { kind: 'member'; of: Expression; key: Expression }
  | { kind: 'not'; of: Expression }
  | { kind: 'call'; name: QueryFunction; items: Expression[] }
  /** `filter(of, (parameter) => condition)`. The condition is read like any other value. */
  | { kind: 'filter'; of: Expression; parameter: string; condition: Expression }
  | { kind: 'operation'; operator: Operator; left: Expression; right: Expression };

export type Operator = '=' | '!=' | '<' | '<=' | '>' | '>=' | 'and' | 'or';

const FILE_PARTS = ['name', 'path', 'link'] as const;
export type FilePart = typeof FILE_PARTS[number];

/** Fewest and most values that each function takes. */
const FUNCTIONS = {
  contains: [2, 2], icontains: [2, 2], econtains: [2, 2], length: [1, 1], lower: [1, 1],
  upper: [1, 1], startswith: [2, 2], endswith: [2, 2], join: [1, 2], default: [2, 2],
  choice: [3, 3], date: [1, 1], list: [0, Infinity], link: [1, 2],
} as const;
export type QueryFunction = keyof typeof FUNCTIONS;

/** Places to look for entries. */
export type QuerySource =
  | { kind: 'folder'; path: string }
  | { kind: 'not'; of: QuerySource }
  | { kind: 'and' | 'or'; left: QuerySource; right: QuerySource };

export interface QueryColumn {
  title: string;
  value: Expression;
}

export type QueryStep =
  | { kind: 'where'; condition: Expression }
  | { kind: 'sort'; keys: { value: Expression; isDescending: boolean }[] }
  | { kind: 'limit'; count: number }
  /** Puts entries with the same value into one row. */
  | { kind: 'group'; by: QueryColumn }
  /** Makes one row of each item of a list. */
  | { kind: 'flatten'; by: QueryColumn };

export interface Query {
  kind: 'table' | 'list';
  /** False after `WITHOUT ID`. */
  showsEntry: boolean;
  /** A list has one column at most. */
  columns: QueryColumn[];
  source?: QuerySource;
  /** Steps run in the order in which they are written. */
  steps: QueryStep[];
}

export type QueryProblemCode =
  | 'query-empty'
  | 'query-incomplete'
  | 'kind-unknown'
  | 'unsupported'
  | 'function-unknown'
  | 'argument-count'
  | 'condition-expected'
  | 'text-unclosed'
  | 'unexpected'
  | 'folder-expected'
  | 'from-misplaced'
  | 'date-invalid'
  | 'limit-invalid'
  | 'too-deep';

export interface QueryProblem {
  code: QueryProblemCode;
  /** The part of the query that the message talks about. */
  text: string;
  /** Line and column within the query, counted from 1. */
  line: number;
  column: number;
}

export type QueryParseResult =
  | { query: Query; problem?: undefined }
  | { query?: undefined; problem: QueryProblem };

interface Token {
  kind: 'word' | 'number' | 'text' | 'date' | 'symbol' | 'end';
  /** The value of a text, and otherwise what is written. */
  text: string;
  start: number;
  end: number;
}

const COMMANDS = ['FROM', 'WHERE', 'SORT', 'LIMIT', 'GROUP', 'FLATTEN'];
const RESERVED = ['AND', 'OR', 'AS'];
const MAX_DEPTH = 100;
/** Words with a meaning of their own, so `=>` cannot give them another one. */
const FIXED_NAMES = ['file', 'this', 'true', 'false', 'null'];

const DATE = /^(\d{4})-(\d{2})(?:-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?)?$/;

/** Milliseconds for sorting, or undefined when the text is not a date of the calendar. */
export function readDate(text: string): number | undefined {
  const [, year, month, day = '1', hour = '0', minute = '0', second = '0'] = DATE.exec(text) ?? [];
  if (!year) {
    return undefined;
  }
  const date = new Date(0);
  date.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  date.setUTCHours(Number(hour), Number(minute), Number(second));
  return date.getUTCMonth() === Number(month) - 1 && date.getUTCDate() === Number(day) &&
    Number(hour) < 24 && Number(minute) < 60 && Number(second) < 60
    ? date.getTime()
    : undefined;
}

class QueryError extends Error {
  constructor(
    readonly code: QueryProblemCode,
    readonly text: string,
    readonly offset: number,
  ) {
    super(code);
  }
}

const SPACE = /(?:\s|\/\/[^\n]*)+/y;
const TOKENS: readonly [Token['kind'], RegExp][] = [
  ['date', /\d{4}-\d{2}(?:-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?)?)?(?![\d-])/y],
  ['number', /\d+(?:\.\d+)?/y],
  ['word', /[\p{L}\p{Extended_Pictographic}_][\p{L}\p{M}\p{N}\p{Extended_Pictographic}_-]*/uy],
  ['symbol', /=>|!=|<=|>=|[=<>!&|(),.[\]{}+\-*/%#:]/y],
];

function readText(source: string, start: number): Token {
  let text = '';
  for (let at = start + 1; at < source.length; at++) {
    const character = source[at]!;
    if (character === '"') {
      return { kind: 'text', text, start, end: at + 1 };
    }
    // Other escapes stay as written, so that a pattern or path keeps its backslash.
    text += character === '\\' && /["\\]/.test(source[at + 1] ?? '') ? source[++at] : character;
  }
  throw new QueryError('text-unclosed', source.slice(start).split('\n')[0]!.trim(), start);
}

function readTokens(source: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  const match = (pattern: RegExp) => {
    pattern.lastIndex = at;
    return pattern.exec(source)?.[0];
  };
  for (;;) {
    at += match(SPACE)?.length ?? 0;
    if (at >= source.length) {
      tokens.push({ kind: 'end', text: '', start: source.length, end: source.length });
      return tokens;
    }
    let token: Token | undefined;
    if (source[at] === '"') {
      token = readText(source, at);
    } else {
      for (const [kind, pattern] of TOKENS) {
        const text = match(pattern);
        if (text) {
          token = { kind, text, start: at, end: at + text.length };
          break;
        }
      }
    }
    if (!token) {
      throw new QueryError('unexpected', String.fromCodePoint(source.codePointAt(at)!), at);
    }
    tokens.push(token);
    at = token.end;
  }
}

function isFilePart(part: string | undefined): part is FilePart {
  return (FILE_PARTS as readonly (string | undefined)[]).includes(part);
}

class QueryReader {
  private position = 0;
  private depth = 0;
  private readonly tokens: Token[];
  /** True when values can be whole entries, whose `file` is then read like `rows.file.link`. */
  private usesEntries = false;
  private filePartProblem?: QueryError;

  constructor(private readonly source: string) {
    this.tokens = readTokens(source);
  }

  read(): Query {
    const first = this.take();
    if (first.kind === 'end') {
      throw new QueryError('query-empty', '', first.start);
    }
    const kind = first.kind === 'word' ? first.text.toUpperCase() : '';
    if (kind === 'TASK' || kind === 'CALENDAR') {
      throw new QueryError('unsupported', kind, first.start);
    }
    if (kind !== 'TABLE' && kind !== 'LIST') {
      throw new QueryError('kind-unknown', first.text, first.start);
    }
    const showsEntry = !(this.isWord('WITHOUT') && this.isWord('ID', 1));
    if (!showsEntry) {
      this.position += 2;
    }
    const columns: QueryColumn[] = [];
    if (this.peek().kind !== 'end' && !this.isCommand()) {
      do {
        columns.push(this.readColumn());
      } while (kind === 'TABLE' && this.skip(','));
    }
    if (!showsEntry && !columns.length) {
      this.fail();
    }
    const query: Query = {
      kind: kind === 'TABLE' ? 'table' : 'list', showsEntry, columns, steps: [],
    };
    while (this.peek().kind !== 'end') {
      this.readCommand(query);
    }
    if (this.usesEntries && this.filePartProblem) {
      throw this.filePartProblem;
    }
    return query;
  }

  private peek(ahead = 0): Token {
    return this.tokens[Math.min(this.position + ahead, this.tokens.length - 1)]!;
  }

  private take(): Token {
    const token = this.peek();
    this.position++;
    return token;
  }

  private isWord(word: string, ahead = 0): boolean {
    const { kind, text } = this.peek(ahead);
    return kind === 'word' && text.toUpperCase() === word;
  }

  private isSymbol(symbol: string): boolean {
    const { kind, text } = this.peek();
    return kind === 'symbol' && text === symbol;
  }

  private skip(symbol: string): boolean {
    const isFound = this.isSymbol(symbol);
    this.position += isFound ? 1 : 0;
    return isFound;
  }

  private expect(symbol: string): void {
    if (!this.skip(symbol)) {
      this.fail();
    }
  }

  private fail(): never {
    const { kind, text, start } = this.peek();
    throw new QueryError(kind === 'end' ? 'query-incomplete'
      : this.isSymbol('=>') ? 'unsupported' : 'unexpected', text, start);
  }

  /**
   * Fields can have the name of a command, such as the `from` of a relationship. What follows tells
   * them apart: a command is followed by its own content.
   */
  private isCommand(ahead = 0): boolean {
    const token = this.peek(ahead);
    if (token.kind !== 'word' || !COMMANDS.includes(token.text.toUpperCase())) {
      return false;
    }
    if (token.text.toUpperCase() === 'GROUP') {
      return this.isWord('BY', ahead + 1);
    }
    const next = this.peek(ahead + 1);
    if (next.kind === 'symbol') {
      return ['(', '-', '!', '[', '#'].includes(next.text);
    }
    if (next.kind !== 'word') {
      return true;
    }
    const word = next.text.toUpperCase();
    return ![...RESERVED, 'ASC', 'ASCENDING', 'DESC', 'DESCENDING'].includes(word) &&
      !(COMMANDS.includes(word) && this.source.slice(token.end, next.start).includes('\n'));
  }

  private readColumn(): QueryColumn {
    const { start } = this.peek();
    const value = this.readExpression();
    const written = this.source.slice(start, this.tokens[this.position - 1]!.end);
    if (!this.isWord('AS')) {
      return { title: written.replace(/\s+/g, ' '), value };
    }
    this.take();
    const { kind, text } = this.peek();
    if (kind !== 'word' && kind !== 'text') {
      this.fail();
    }
    this.take();
    return { title: text, value };
  }

  private readCommand(query: Query): void {
    const { kind, text, start } = this.peek();
    const command = kind === 'word' ? text.toUpperCase() : '';
    if (!COMMANDS.includes(command)) {
      this.fail();
    }
    this.take();
    if (command === 'GROUP' || command === 'FLATTEN') {
      if (command === 'GROUP') {
        if (!this.isWord('BY')) {
          this.fail();
        }
        this.take();
      }
      this.usesEntries = true;
      query.steps.push({ kind: command === 'GROUP' ? 'group' : 'flatten', by: this.readColumn() });
    } else if (command === 'FROM') {
      if (query.source || query.steps.length) {
        throw new QueryError('from-misplaced', text, start);
      }
      query.source = this.readSource();
    } else if (command === 'WHERE') {
      query.steps.push({ kind: 'where', condition: this.readExpression() });
    } else if (command === 'LIMIT') {
      const count = this.peek();
      if (count.kind === 'end') {
        this.fail();
      }
      if (count.kind !== 'number' || count.text.includes('.')) {
        throw new QueryError('limit-invalid', count.text, count.start);
      }
      this.take();
      query.steps.push({ kind: 'limit', count: Number(count.text) });
    } else {
      const keys: { value: Expression; isDescending: boolean }[] = [];
      do {
        const value = this.readExpression();
        const isDescending = this.isWord('DESC') || this.isWord('DESCENDING');
        if (isDescending || this.isWord('ASC') || this.isWord('ASCENDING')) {
          this.take();
        }
        keys.push({ value, isDescending });
      } while (this.skip(','));
      query.steps.push({ kind: 'sort', keys });
    }
  }

  /** `AND` and `OR` have the same rank and are read from left to right, as in Dataview. */
  private readLogic(): 'and' | 'or' | undefined {
    const logic = this.isWord('AND') || this.isSymbol('&') ? 'and'
      : this.isWord('OR') || this.isSymbol('|') ? 'or' : undefined;
    this.position += logic ? 1 : 0;
    return logic;
  }

  private nest<T>(read: () => T): T {
    if (++this.depth > MAX_DEPTH) {
      const { text, start } = this.peek();
      throw new QueryError('too-deep', text, start);
    }
    const result = read();
    this.depth--;
    return result;
  }

  private readSource(): QuerySource {
    let left = this.readSourcePart();
    for (let kind = this.readLogic(); kind; kind = this.readLogic()) {
      left = { kind, left, right: this.readSourcePart() };
    }
    return left;
  }

  private readSourcePart(): QuerySource {
    return this.nest(() => {
      if (this.skip('-') || this.skip('!')) {
        return { kind: 'not', of: this.readSourcePart() };
      }
      if (this.skip('(')) {
        const source = this.readSource();
        this.expect(')');
        return source;
      }
      const { kind, text, start } = this.peek();
      if (kind === 'text') {
        this.take();
        return { kind: 'folder', path: text.replace(/^\/+|\/+$/g, '') };
      }
      if (kind === 'symbol' && (text === '#' || text === '[')) {
        throw new QueryError('unsupported', text === '#' ? '#' : '[[ ]]', start);
      }
      if (kind === 'word' && text.toLowerCase() === 'outgoing') {
        throw new QueryError('unsupported', text, start);
      }
      throw new QueryError(kind === 'end' ? 'query-incomplete' : 'folder-expected', text, start);
    });
  }

  private readExpression(): Expression {
    return this.nest(() => {
      let left = this.readComparison();
      for (let operator = this.readLogic(); operator; operator = this.readLogic()) {
        left = { kind: 'operation', operator, left, right: this.readComparison() };
      }
      return left;
    });
  }

  private readComparison(): Expression {
    let left = this.readPart();
    for (;;) {
      const { kind, text, start } = this.peek();
      if (kind !== 'symbol') {
        return left;
      }
      if (['+', '-', '*', '/', '%'].includes(text)) {
        throw new QueryError('unsupported', text, start);
      }
      if (!['=', '!=', '<', '<=', '>', '>='].includes(text)) {
        return left;
      }
      this.take();
      left = { kind: 'operation', operator: text as Operator, left, right: this.readPart() };
    }
  }

  /** Like in Dataview, `!` belongs to the value right after it. */
  private readPart(): Expression {
    return this.nest(() => {
      if (this.skip('!')) {
        return { kind: 'not', of: this.readPart() };
      }
      let value = this.readValue();
      for (;;) {
        if (this.skip('.')) {
          const { kind, text, start } = this.peek();
          if (kind !== 'word') {
            this.fail();
          }
          this.take();
          if (text === 'file') {
            const part = this.isSymbol('.') ? this.peek(1).text : undefined;
            if (!isFilePart(part)) {
              this.filePartProblem ??=
                new QueryError('unsupported', part ? 'file.' + part : 'file', start);
            }
          }
          value = { kind: 'member', of: value, key: { kind: 'value', value: text } };
        } else if (this.skip('[')) {
          const key = this.readExpression();
          this.expect(']');
          value = { kind: 'member', of: value, key };
        } else {
          return value;
        }
      }
    });
  }

  private readValue(): Expression {
    const { kind, text, start } = this.peek();
    if (kind === 'text') {
      this.take();
      return { kind: 'value', value: text };
    }
    if (kind === 'number') {
      this.take();
      return { kind: 'value', value: Number(text) };
    }
    if (kind === 'symbol') {
      if (this.skip('-')) {
        const { kind: next, text: digits } = this.peek();
        if (next !== 'number') {
          throw new QueryError('unsupported', '-', start);
        }
        this.take();
        return { kind: 'value', value: -Number(digits) };
      }
      if (this.skip('(')) {
        const value = this.readExpression();
        this.expect(')');
        return value;
      }
      if (this.skip('[')) {
        if (this.isSymbol('[')) {
          throw new QueryError('unsupported', '[[ ]]', start);
        }
        return { kind: 'list', items: this.readItems(']') };
      }
      if (text === '{' || text === '#') {
        throw new QueryError('unsupported', text, start);
      }
    }
    if (kind !== 'word' || RESERVED.includes(text.toUpperCase()) ||
        // A value has to follow here, so the last word can only be a field.
        this.isCommand() && this.peek(1).kind !== 'end') {
      this.fail();
    }
    this.take();
    if (this.skip('(')) {
      return this.readCall(text, start);
    }
    const word = text.toLowerCase();
    if (word === 'true' || word === 'false') {
      return { kind: 'value', value: word === 'true' };
    }
    if (word === 'null') {
      return { kind: 'value', value: null };
    }
    if (text === 'file') {
      return this.readFilePart(start);
    }
    if (text === 'this') {
      throw new QueryError('unsupported', text, start);
    }
    return text === 'row' ? { kind: 'row' } : { kind: 'field', name: text };
  }

  private readFilePart(start: number): Expression {
    const [dot, name] = [this.peek(), this.peek(1)];
    const part = dot.kind === 'symbol' && dot.text === '.' && name.kind === 'word'
      ? name.text : undefined;
    if (!isFilePart(part)) {
      throw new QueryError('unsupported', part ? 'file.' + part : 'file', start);
    }
    this.position += 2;
    return { kind: 'file', part };
  }

  private readItems(close: string): Expression[] {
    const items: Expression[] = [];
    if (!this.skip(close)) {
      do {
        items.push(this.readExpression());
      } while (this.skip(','));
      this.expect(close);
    }
    return items;
  }

  private readFilter(written: string, start: number): Expression {
    const countProblem = new QueryError('argument-count', written, start);
    if (this.isSymbol(')')) {
      throw countProblem;
    }
    const of = this.readExpression();
    if (!this.skip(',')) {
      this.expect(')');
      throw countProblem;
    }
    const isSymbol = (symbol: string, ahead: number) =>
      this.peek(ahead).kind === 'symbol' && this.peek(ahead).text === symbol;
    const { kind, text: parameter } = this.peek(1);
    if (!isSymbol('(', 0) || kind !== 'word' || !isSymbol(')', 2) || !isSymbol('=>', 3)) {
      const next = this.peek();
      throw new QueryError(
        next.kind === 'end' ? 'query-incomplete' : 'condition-expected', written, next.start);
    }
    this.take();
    if (FIXED_NAMES.includes(parameter.toLowerCase()) ||
        RESERVED.includes(parameter.toUpperCase())) {
      this.fail();
    }
    this.position += 3;
    this.usesEntries = true;
    const condition = this.readExpression();
    if (this.isSymbol(',')) {
      throw countProblem;
    }
    this.expect(')');
    return { kind: 'filter', of, parameter, condition };
  }

  private readCall(written: string, start: number): Expression {
    const name = written.toLowerCase();
    if (name === 'filter') {
      return this.readFilter(written, start);
    }
    if (!Object.hasOwn(FUNCTIONS, name)) {
      throw new QueryError('function-unknown', written, start);
    }
    if (name === 'date' && (this.peek().kind === 'date' ||
        this.peek(1).kind === 'symbol' && this.peek(1).text === ')')) {
      const { kind, text, start: at } = this.peek();
      const word = kind === 'word' ? text.toLowerCase() : '';
      if (kind === 'date' && readDate(text) === undefined) {
        throw new QueryError('date-invalid', text, at);
      }
      if (kind === 'date' || word === 'today' || word === 'now') {
        this.take();
        this.expect(')');
        return kind === 'date' ? { kind, text } : { kind: 'today', hasTime: word === 'now' };
      }
      if (['tomorrow', 'yesterday', 'sow', 'eow', 'som', 'eom', 'soy', 'eoy'].includes(word)) {
        throw new QueryError('unsupported', 'date(' + text + ')', start);
      }
    }
    const items = this.readItems(')');
    const [fewest, most] = FUNCTIONS[name as QueryFunction];
    if (items.length < fewest || items.length > most) {
      throw new QueryError('argument-count', written, start);
    }
    return { kind: 'call', name: name as QueryFunction, items };
  }
}

/** Reads a query without its fence. The first problem stops it, so there are no partial results. */
export function parseQuery(source: string): QueryParseResult {
  try {
    return { query: new QueryReader(source).read() };
  } catch (error) {
    if (!(error instanceof QueryError)) {
      throw error;
    }
    const before = source.slice(0, error.offset).split('\n');
    return {
      problem: {
        code: error.code, text: error.text,
        line: before.length, column: before.at(-1)!.length + 1,
      },
    };
  }
}
