export type RuleType =
  | 'string'
  | 'int'
  | 'number'
  | 'bool'
  | 'port'
  | 'url'
  | 'email'
  | 'json';

export interface RuleSpec {
  type?: RuleType;
  required?: boolean;
  optional?: boolean;
  enumValues?: string[];
  pattern?: string;
  defaultValue?: string;
  description?: string;
}

export interface EnvEntry {
  key: string;
  value: string;
  rawValue: string;
  line: number;
  exported: boolean;
  quoted: boolean;
  rule: RuleSpec;
}

export interface RawLine {
  line: number;
  kind: 'blank' | 'comment' | 'entry' | 'other';
  text: string;
  key?: string;
}

export interface DuplicateKey {
  key: string;
  line: number;
  firstLine: number;
}

export interface ParsedEnv {
  filePath: string;
  entries: Map<string, EnvEntry>;
  order: string[];
  duplicates: DuplicateKey[];
  lines: RawLine[];
}

export type Severity = 'error' | 'warning';

export interface CheckIssue {
  severity: Severity;
  code:
    | 'MISSING_KEY'
    | 'EMPTY_REQUIRED'
    | 'EXTRA_KEY'
    | 'DUPLICATE_KEY'
    | 'INVALID_TYPE'
    | 'INVALID_ENUM'
    | 'PATTERN_MISMATCH';
  key: string;
  file: string;
  line: number;
  message: string;
}

export interface SecretFinding {
  ruleId: string;
  severity: Severity;
  file: string;
  line: number;
  key?: string;
  preview: string;
  message: string;
}

export interface DiffEntry {
  key: string;
  status: 'added' | 'removed' | 'changed';
  left?: string;
  right?: string;
}

export interface SyncResult {
  content: string;
  addedKeys: string[];
  preservedKeys: string[];
  redactedKeys: string[];
}
