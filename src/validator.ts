import type { Schema } from './schema.ts';
import type { CheckIssue, ParsedEnv, RuleSpec, RuleType } from './types.ts';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INT_RE = /^-?\d+$/;
const NUMBER_RE = /^-?\d+(?:\.\d+)?$/;
const BOOL_VALUES = new Set(['true', 'false', '1', '0', 'yes', 'no', 'on', 'off']);

function validateType(type: RuleType, value: string): string | null {
  switch (type) {
    case 'string':
      return null;
    case 'int':
      return INT_RE.test(value) ? null : `expected integer, got "${value}"`;
    case 'number':
      return NUMBER_RE.test(value) ? null : `expected number, got "${value}"`;
    case 'bool':
      return BOOL_VALUES.has(value.toLowerCase())
        ? null
        : `expected boolean (true/false/1/0/yes/no/on/off), got "${value}"`;
    case 'port': {
      if (!INT_RE.test(value)) {
        return `expected port number (1-65535), got "${value}"`;
      }
      const n = Number(value);
      return n >= 1 && n <= 65535 ? null : `port must be between 1 and 65535, got ${n}`;
    }
    case 'url': {
      try {
        const parsed = new URL(value);
        return parsed.protocol ? null : `invalid URL "${value}"`;
      } catch {
        return `expected valid URL, got "${value}"`;
      }
    }
    case 'email':
      return EMAIL_RE.test(value) ? null : `expected valid email address, got "${value}"`;
    case 'json': {
      try {
        JSON.parse(value);
        return null;
      } catch {
        return `expected valid JSON, got "${value}"`;
      }
    }
  }
}

export interface CheckOptions {
  strict?: boolean;
  allowEmpty?: boolean;
  schema?: Schema;
}

function validateValueAgainstRule(
  key: string,
  value: string,
  rule: RuleSpec,
  file: string,
  line: number,
  issues: CheckIssue[],
): void {
  if (value === '') {
    return;
  }

  if (rule.type) {
    const err = validateType(rule.type, value);
    if (err) {
      issues.push({
        severity: 'error',
        code: 'INVALID_TYPE',
        key,
        file,
        line,
        message: `${key}: ${err}`,
      });
    }
  }

  if (rule.enumValues && rule.enumValues.length > 0 && !rule.enumValues.includes(value)) {
    issues.push({
      severity: 'error',
      code: 'INVALID_ENUM',
      key,
      file,
      line,
      message: `${key}: expected one of [${rule.enumValues.join(', ')}], got "${value}"`,
    });
  }

  if (rule.pattern) {
    try {
      const re = new RegExp(rule.pattern);
      if (!re.test(value)) {
        issues.push({
          severity: 'error',
          code: 'PATTERN_MISMATCH',
          key,
          file,
          line,
          message: `${key}: value does not match pattern /${rule.pattern}/`,
        });
      }
    } catch {
      issues.push({
        severity: 'error',
        code: 'PATTERN_MISMATCH',
        key,
        file,
        line,
        message: `${key}: invalid regex pattern /${rule.pattern}/ in schema annotation`,
      });
    }
  }
}

export function checkEnv(
  envParsed: ParsedEnv,
  exampleParsed?: ParsedEnv,
  options: CheckOptions = {},
): CheckIssue[] {
  const issues: CheckIssue[] = [];
  const strict = Boolean(options.strict);
  const allowEmpty = Boolean(options.allowEmpty);

  for (const dup of envParsed.duplicates) {
    issues.push({
      severity: strict ? 'error' : 'warning',
      code: 'DUPLICATE_KEY',
      key: dup.key,
      file: envParsed.filePath,
      line: dup.line,
      message: `${dup.key}: duplicate key (first defined on line ${dup.firstLine})`,
    });
  }

  if (exampleParsed) {
    for (const dup of exampleParsed.duplicates) {
      issues.push({
        severity: strict ? 'error' : 'warning',
        code: 'DUPLICATE_KEY',
        key: dup.key,
        file: exampleParsed.filePath,
        line: dup.line,
        message: `${dup.key}: duplicate key in example file (first defined on line ${dup.firstLine})`,
      });
    }
  }

  const { schema } = options;
  if (exampleParsed || schema) {
    const keys = new Set(exampleParsed?.order);
    for (const key of schema?.entries.keys() ?? []) keys.add(key);
    for (const key of keys) {
      const example = exampleParsed?.entries.get(key);
      const declaration = schema?.entries.get(key);
      const source = declaration ?? example;
      if (!source) continue;
      const isOptional = declaration?.rule.optional ?? (example?.rule.optional && !example.rule.required);
      const envEntry = envParsed.entries.get(key);

      if (!envEntry) {
        if (!isOptional) {
          const file = declaration ? schema?.filePath : exampleParsed?.filePath;
          issues.push({
            severity: 'error',
            code: 'MISSING_KEY',
            key,
            file: envParsed.filePath,
            line: source.line,
            message: `${key}: missing required variable (declared in ${file}:${source.line})`,
          });
        }
        continue;
      }

      if (envEntry.value === '' && !isOptional && !allowEmpty) {
        issues.push({
          severity: 'error',
          code: 'EMPTY_REQUIRED',
          key,
          file: envParsed.filePath,
          line: envEntry.line,
          message: `${key}: value is empty`,
        });
        continue;
      }

      const mergedRule: RuleSpec = { ...example?.rule, ...envEntry.rule, ...declaration?.rule };
      validateValueAgainstRule(key, envEntry.value, mergedRule, envParsed.filePath, envEntry.line, issues);
    }

    const sources = [exampleParsed?.filePath, schema?.filePath].filter(Boolean).join(' and ');
    for (const key of envParsed.order) {
      if (!keys.has(key)) {
        const envEntry = envParsed.entries.get(key);
        if (!envEntry) continue;
        issues.push({
          severity: strict ? 'error' : 'warning',
          code: 'EXTRA_KEY',
          key,
          file: envParsed.filePath,
          line: envEntry.line,
          message: `${key}: present in ${envParsed.filePath} but missing from ${sources}`,
        });
      }
    }
  } else {
    for (const key of envParsed.order) {
      const envEntry = envParsed.entries.get(key);
      if (!envEntry) continue;
      if (envEntry.value === '' && envEntry.rule.required && !allowEmpty) {
        issues.push({
          severity: 'error',
          code: 'EMPTY_REQUIRED',
          key,
          file: envParsed.filePath,
          line: envEntry.line,
          message: `${key}: marked @required but value is empty`,
        });
      }
      validateValueAgainstRule(key, envEntry.value, envEntry.rule, envParsed.filePath, envEntry.line, issues);
    }
  }

  return issues;
}
