export { parseEnv, parseEnvFile, parseRuleComment } from './parser.ts';
export { checkEnv } from './validator.ts';
export { scanText, scanFiles, maskSecret, isPlaceholderValue, shannonEntropy } from './scanner.ts';
export { diffEnvs } from './differ.ts';
export { syncExample } from './sync.ts';
export type {
  RuleType,
  RuleSpec,
  EnvEntry,
  ParsedEnv,
  CheckIssue,
  SecretFinding,
  DiffEntry,
  SyncResult,
} from './types.ts';
