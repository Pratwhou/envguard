import { maskSecret } from './scanner.ts';
import type { DiffEntry, ParsedEnv } from './types.ts';

export interface DiffOptions {
  reveal?: boolean;
}

function formatDiffValue(value: string, reveal: boolean): string {
  if (value === '') return '';
  return reveal ? value : maskSecret(value);
}

export function diffEnvs(left: ParsedEnv, right: ParsedEnv, options: DiffOptions = {}): DiffEntry[] {
  const reveal = Boolean(options.reveal);
  const allKeys = new Set<string>([...left.entries.keys(), ...right.entries.keys()]);
  const sortedKeys = [...allKeys].sort((a, b) => a.localeCompare(b));
  const diffs: DiffEntry[] = [];

  for (const key of sortedKeys) {
    const l = left.entries.get(key);
    const r = right.entries.get(key);

    if (!l && r) {
      diffs.push({ key, status: 'added', right: formatDiffValue(r.value, reveal) });
    } else if (l && !r) {
      diffs.push({ key, status: 'removed', left: formatDiffValue(l.value, reveal) });
    } else if (l && r && l.value !== r.value) {
      diffs.push({
        key,
        status: 'changed',
        left: formatDiffValue(l.value, reveal),
        right: formatDiffValue(r.value, reveal),
      });
    }
  }

  return diffs;
}
