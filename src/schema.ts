import { VALID_TYPES } from './parser.ts';
import type { RuleSpec, RuleType } from './types.ts';

export interface Schema {
  filePath: string;
  entries: Map<string, { line: number; rule: RuleSpec }>;
}

// Only split comments and list items outside quoted scalars.
function splitOutsideQuotes(text: string, separator: '#' | ','): string[] {
  const parts: string[] = [];
  let start = 0;
  let quote = '';
  const prefix = separator === '#' ? (/^(?:  enum: +\[|  [A-Za-z]+: +|    - +)/.exec(text)?.[0] ?? '') : '';
  const list = separator === ',' || prefix.endsWith('[');
  let atScalarStart = true;
  for (let i = prefix.length; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (quote === '"' && c === '\\') i++;
      else if (quote === "'" && c === "'" && text[i + 1] === "'") i++;
      else if (c === quote) quote = '';
    } else if (atScalarStart && (c === '"' || c === "'")) {
      quote = c;
    } else if (c === separator) {
      if (separator === '#') {
        if (i === 0 || /\s/.test(text[i - 1])) return [text.slice(0, i)];
      } else {
        parts.push(text.slice(start, i));
        start = i + 1;
      }
    }
    if (!quote && !/\s/.test(c)) atScalarStart = list && c === ',';
  }
  parts.push(text.slice(start));
  return parts;
}

function scalar(raw: string): string {
  const value = raw.trim();
  if (value.startsWith('"')) return JSON.parse(value);
  if (/^'(?:[^']|'')*'$/.test(value)) return value.slice(1, -1).replace(/''/g, "'");
  if (!value || "'[]{}|>&*!".includes(value[0])) throw new Error('Expected a plain or quoted scalar');
  return value;
}

function setField(rule: RuleSpec, key: string, raw: string): void {
  const field = key === 'enum' ? 'enumValues' : key;
  if (Object.hasOwn(rule, field)) throw new Error('Duplicate field ' + key);
  switch (key) {
    case 'type': {
      const type = scalar(raw);
      if (!VALID_TYPES.has(type)) throw new Error('Unknown rule type');
      rule.type = type as RuleType;
      break;
    }
    case 'required':
      if (raw !== 'true' && raw !== 'false') throw new Error('Expected required: true or false');
      rule.required = raw === 'true';
      rule.optional = !rule.required;
      break;
    case 'enum':
      if (!raw) rule.enumValues = [];
      else if (raw.startsWith('[') && raw.endsWith(']')) {
        rule.enumValues = splitOutsideQuotes(raw.slice(1, -1), ',').map(scalar);
      } else throw new Error('Expected an enum list');
      break;
    case 'pattern':
      rule.pattern = scalar(raw);
      new RegExp(rule.pattern);
      break;
    case 'description':
      rule.description = scalar(raw);
      break;
    default:
      throw new Error('Unknown schema field ' + key);
  }
}

export function parseSchema(text: string, filePath: string): Schema {
  const entries: Schema['entries'] = new Map();
  let rule: RuleSpec | undefined;
  let enumLine = 0;
  function finishEnum(): void {
    if (enumLine && !rule?.enumValues?.length) throw new Error(filePath + ':' + enumLine + ': Empty enum');
    enumLine = 0;
  }
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const line = splitOutsideQuotes(raw, '#')[0].trimEnd();
    if (!line) continue;
    const key = /^([A-Za-z_][A-Za-z0-9_.-]*):$/.exec(line)?.[1];
    const item = /^    - (.+)$/.exec(line);
    if (!item) finishEnum();
    try {
      if (key) {
        if (entries.has(key)) throw new Error('Duplicate key ' + key);
        rule = {};
        entries.set(key, { line: index + 1, rule });
      } else if (item && enumLine && rule?.enumValues) {
        rule.enumValues.push(scalar(item[1]));
      } else {
        const field = /^  ([A-Za-z]+):(?: +(.+))?$/.exec(line);
        if (!rule || !field) throw new Error('Expected a key or a field indented by two spaces');
        setField(rule, field[1], field[2] ?? '');
        enumLine = field[1] === 'enum' && !field[2] ? index + 1 : 0;
      }
    } catch (error) {
      throw new Error(filePath + ':' + (index + 1) + ': ' + (error instanceof Error ? error.message : String(error)));
    }
  }
  finishEnum();
  return { filePath, entries };
}
