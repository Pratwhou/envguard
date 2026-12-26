import fs from 'node:fs';
import type { DuplicateKey, EnvEntry, ParsedEnv, RawLine, RuleSpec, RuleType } from './types.ts';

export const VALID_TYPES = new Set<string>([
  'string',
  'int',
  'number',
  'bool',
  'port',
  'url',
  'email',
  'json',
]);

const KEY_LINE_RE = /^(\s*)(export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)(\s*=\s*)([\s\S]*)$/;

export function parseRuleComment(commentLine: string): RuleSpec {
  const rule: RuleSpec = {};
  const trimmed = commentLine.trim();
  if (!trimmed.startsWith('#')) {
    return rule;
  }

  const body = trimmed.slice(1).trim();
  if (!body.includes('@')) {
    return rule;
  }

  // Extract description text before the first @ directive, if any.
  const firstTagIdx = body.indexOf('@');
  if (firstTagIdx > 0) {
    const desc = body.slice(0, firstTagIdx).trim().replace(/[-:]+$/, '').trim();
    if (desc.length > 0) {
      rule.description = desc;
    }
  }

  const tagSection = body.slice(firstTagIdx);
  const tagRe = /@([a-zA-Z]+)(?:=("[^"]*"|'[^']*'|[^\s]+))?/g;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(tagSection)) !== null) {
    const name = match[1].toLowerCase();
    let val = match[2];
    if (val && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
      val = val.slice(1, -1);
    }
    if (name === 'type' && val && VALID_TYPES.has(val.toLowerCase())) {
      rule.type = val.toLowerCase() as RuleType;
    } else if (name === 'required') {
      rule.required = true;
      rule.optional = false;
    } else if (name === 'optional') {
      rule.optional = true;
      rule.required = false;
    } else if (name === 'enum' && val) {
      rule.enumValues = val
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
    } else if (name === 'pattern' && val) {
      rule.pattern = val;
    } else if (name === 'default' && val !== undefined) {
      rule.defaultValue = val;
    }
  }

  return rule;
}

function unescapeDoubleQuoted(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === 'n') {
        out += '\n';
        i++;
      } else if (next === 'r') {
        out += '\r';
        i++;
      } else if (next === 't') {
        out += '\t';
        i++;
      } else if (next === '"') {
        out += '"';
        i++;
      } else if (next === '\\') {
        out += '\\';
        i++;
      } else if (next === '$') {
        out += '$';
        i++;
      } else {
        out += next;
        i++;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

function stripInlineComment(value: string): string {
  // Only treat '#' preceded by whitespace as starting an inline comment.
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '#' && (i === 0 || /\s/.test(value[i - 1]))) {
      return value.slice(0, i).trimEnd();
    }
  }
  return value.trimEnd();
}

function findClosingQuote(text: string, quote: string): number {
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\' && quote === '"') {
      i++;
      continue;
    }
    if (ch === quote) {
      return i;
    }
  }
  return -1;
}

function expandVariables(input: string, env: Map<string, EnvEntry>): string {
  return input.replace(/\$\{([A-Za-z_][A-Za-z0-9_.-]*)(?::-(.*?))?\}/g, (_full, ref: string, fallback?: string) => {
    const found = env.get(ref);
    if (found && found.value !== '') {
      return found.value;
    }
    if (fallback !== undefined) {
      return fallback;
    }
    return '';
  });
}

export function parseEnv(content: string, filePath = '.env'): ParsedEnv {
  const normalized = content.replace(/\r\n/g, '\n');
  const rawLines = normalized.split('\n');
  const entries = new Map<string, EnvEntry>();
  const order: string[] = [];
  const duplicates: DuplicateKey[] = [];
  const lines: RawLine[] = [];

  let pendingRule: RuleSpec = {};
  let hasPendingRule = false;

  for (let i = 0; i < rawLines.length; i++) {
    const lineNum = i + 1;
    const raw = rawLines[i];
    const trimmed = raw.trim();

    if (trimmed === '') {
      lines.push({ line: lineNum, kind: 'blank', text: raw });
      pendingRule = {};
      hasPendingRule = false;
      continue;
    }

    if (trimmed.startsWith('#')) {
      lines.push({ line: lineNum, kind: 'comment', text: raw });
      const parsedRule = parseRuleComment(trimmed);
      if (Object.keys(parsedRule).length > 0) {
        pendingRule = { ...pendingRule, ...parsedRule };
        hasPendingRule = true;
      }
      continue;
    }

    const match = KEY_LINE_RE.exec(raw);
    if (!match) {
      lines.push({ line: lineNum, kind: 'other', text: raw });
      pendingRule = {};
      hasPendingRule = false;
      continue;
    }

    const exported = Boolean(match[2]);
    const key = match[3];
    let rest = match[5];
    let value = '';
    let rawValue = rest;
    let quoted = false;
    let isSingleQuoted = false;

    const firstChar = rest.trimStart()[0];
    if (firstChar === '"' || firstChar === "'" || firstChar === '`') {
      quoted = true;
      isSingleQuoted = firstChar === "'";
      const leadingIdx = rest.indexOf(firstChar);
      let inner = rest.slice(leadingIdx + 1);
      let closeIdx = findClosingQuote(inner, firstChar);

      // Multi-line quoted value support (double-quoted or backtick)
      while (closeIdx === -1 && i + 1 < rawLines.length && firstChar !== "'") {
        i++;
        const nextLine = rawLines[i];
        inner += '\n' + nextLine;
        rawValue += '\n' + nextLine;
        closeIdx = findClosingQuote(inner, firstChar);
      }

      if (closeIdx !== -1) {
        const quotedContent = inner.slice(0, closeIdx);
        value = firstChar === '"' ? unescapeDoubleQuoted(quotedContent) : quotedContent;
        rawValue = `${firstChar}${quotedContent}${firstChar}`;
      } else {
        value = inner;
      }
    } else {
      const stripped = stripInlineComment(rest);
      rawValue = stripped.trim();
      value = rawValue;
    }

    if (!isSingleQuoted) {
      value = expandVariables(value, entries);
    }

    const rule = hasPendingRule ? pendingRule : {};
    pendingRule = {};
    hasPendingRule = false;

    const existing = entries.get(key);
    if (existing) {
      duplicates.push({ key, line: lineNum, firstLine: existing.line });
    } else {
      order.push(key);
    }

    const entry: EnvEntry = {
      key,
      value,
      rawValue,
      line: lineNum,
      exported,
      quoted,
      rule,
    };
    entries.set(key, entry);
    lines.push({ line: lineNum, kind: 'entry', text: raw, key });
  }

  return { filePath, entries, order, duplicates, lines };
}

export function parseEnvFile(filePath: string): ParsedEnv {
  const content = fs.readFileSync(filePath, 'utf8');
  return parseEnv(content, filePath);
}
