import type { CheckIssue, DiffEntry, SecretFinding } from './types.ts';

export type OutputFormat = 'text' | 'json' | 'github';

const USE_COLOR = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;

function color(code: string, text: string): string {
  return USE_COLOR ? `\x1b[${code}m${text}\x1b[0m` : text;
}

export function formatCheckIssues(issues: CheckIssue[], format: OutputFormat): string {
  if (format === 'json') {
    return JSON.stringify(
      {
        ok: !issues.some((i) => i.severity === 'error'),
        errorCount: issues.filter((i) => i.severity === 'error').length,
        warningCount: issues.filter((i) => i.severity === 'warning').length,
        issues,
      },
      null,
      2,
    );
  }

  if (format === 'github') {
    return issues
      .map((i) => `::${i.severity} file=${i.file},line=${i.line},title=${i.code}::${i.message}`)
      .join('\n');
  }

  if (issues.length === 0) {
    return color('32', 'OK: No environment drift or validation issues found.');
  }

  const lines = issues.map((i) => {
    const tag = i.severity === 'error' ? color('31', 'ERROR') : color('33', 'WARN ');
    return `${tag} ${i.file}:${i.line} [${i.code}] ${i.message}`;
  });
  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.filter((i) => i.severity === 'warning').length;
  lines.push('');
  lines.push(`Found ${errors} error(s), ${warnings} warning(s).`);
  return lines.join('\n');
}

export function formatSecretFindings(findings: SecretFinding[], format: OutputFormat): string {
  if (format === 'json') {
    return JSON.stringify(
      {
        ok: !findings.some((f) => f.severity === 'error'),
        findingCount: findings.length,
        findings,
      },
      null,
      2,
    );
  }

  if (format === 'github') {
    return findings
      .map(
        (f) =>
          `::${f.severity} file=${f.file},line=${f.line},title=${f.ruleId}::${f.message} (${f.preview})`,
      )
      .join('\n');
  }

  if (findings.length === 0) {
    return color('32', 'OK: No leaked secrets detected.');
  }

  const lines = findings.map((f) => {
    const tag = f.severity === 'error' ? color('31', 'ERROR') : color('33', 'WARN ');
    const keyPart = f.key ? ` (${f.key})` : '';
    return `${tag} ${f.file}:${f.line} [${f.ruleId}]${keyPart} ${f.message} — preview: ${f.preview}`;
  });
  lines.push('');
  lines.push(`Detected ${findings.length} potential secret(s).`);
  return lines.join('\n');
}

export function formatDiff(diffs: DiffEntry[], format: OutputFormat): string {
  if (format === 'json') {
    return JSON.stringify({ changedCount: diffs.length, diffs }, null, 2);
  }

  if (diffs.length === 0) {
    return color('32', 'OK: Environments match.');
  }

  return diffs
    .map((d) => {
      if (d.status === 'added') return color('32', `+ ${d.key}=${d.right ?? ''}`);
      if (d.status === 'removed') return color('31', `- ${d.key}=${d.left ?? ''}`);
      return color('33', `~ ${d.key}: ${d.left ?? ''} -> ${d.right ?? ''}`);
    })
    .join('\n');
}
