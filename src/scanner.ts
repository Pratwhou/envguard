import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { SecretFinding } from './types.ts';

interface SignatureRule {
  id: string;
  regex: RegExp;
  message: string;
}

const SIGNATURE_RULES: SignatureRule[] = [
  {
    id: 'aws-access-key',
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
    message: 'Possible AWS access key ID',
  },
  {
    id: 'github-pat',
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/,
    message: 'Possible GitHub personal access token',
  },
  {
    id: 'github-fine-grained-pat',
    regex: /\bgithub_pat_[A-Za-z0-9_]{60,}\b/,
    message: 'Possible GitHub fine-grained token',
  },
  {
    id: 'stripe-live-key',
    regex: /\b(?:sk|rk)_live_[0-9A-Za-z]{20,}\b/,
    message: 'Possible Stripe live secret key',
  },
  {
    id: 'openai-anthropic-key',
    regex: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{32,}\b/,
    message: 'Possible API secret key',
  },
  {
    id: 'slack-token',
    regex: /\bxox[baprs]-[0-9A-Za-z-]{20,}\b/,
    message: 'Possible Slack token',
  },
  {
    id: 'discord-bot-token',
    regex: /\b[MN][A-Za-z\d]{23,28}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,38}\b/,
    message: 'Possible Discord bot token',
  },
  {
    id: 'private-key-header',
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/,
    message: 'Private key material detected',
  },
  {
    id: 'db-url-with-password',
    regex: /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp):\/\/[^:\s/]+:([^@\s/]+)@[^\s/]+/i,
    message: 'Database or broker URL contains embedded credentials',
  },
];

const SENSITIVE_KEY_RE = /(SECRET|TOKEN|PASSWORD|PASSWD|PWD|API_KEY|APIKEY|PRIVATE_KEY|ACCESS_KEY|AUTH_KEY|CLIENT_SECRET|WEBHOOK_URL|SIGNING_KEY)/i;

const PLACEHOLDER_RE = /^(?:changeme|change[-_]?me|replace[-_]?me|your[-_a-z0-9]*|example|placeholder|dummy|sample|test[-_]?value|todo|tbd|none|null|redacted|xxx+|\*+|<[^>]+>|\$\{[^}]+\}|password|secret|token|localhost|127\.0\.0\.1)$/i;

const KV_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.+?)\s*$/;

export function maskSecret(value: string): string {
  const cleaned = value.trim();
  if (cleaned.length === 0) return '';
  if (cleaned.length <= 6) return '****';
  if (cleaned.length <= 10) return `${cleaned.slice(0, 2)}****${cleaned.slice(-2)}`;
  return `${cleaned.slice(0, 4)}****${cleaned.slice(-4)}`;
}

export function isPlaceholderValue(value: string): boolean {
  const unquoted = stripOuterQuotes(value.trim());
  if (unquoted.length === 0) return true;
  if (PLACEHOLDER_RE.test(unquoted)) return true;
  if (/^your[_-]/i.test(unquoted)) return true;
  if (/^<.*>$/.test(unquoted)) return true;
  if (/^(.)\1{5,}$/.test(unquoted)) return true;
  return false;
}

function stripOuterQuotes(v: string): string {
  if (
    v.length >= 2 &&
    ((v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'")) ||
      (v.startsWith('`') && v.endsWith('`')))
  ) {
    return v.slice(1, -1);
  }
  return v;
}

export function shannonEntropy(input: string): number {
  if (input.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const ch of input) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / input.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

export function scanText(content: string, filePath = '<input>'): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const lines = content.replace(/\r\n/g, '\n').split('\n');

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const raw = lines[i];
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith('//')) {
      continue;
    }

    const kv = KV_RE.exec(raw);
    const key = kv ? kv[1] : undefined;
    let matchedSignature = false;

    for (const rule of SIGNATURE_RULES) {
      const m = rule.regex.exec(raw);
      if (!m) continue;

      if (rule.id === 'db-url-with-password') {
        const pwd = m[1] ?? '';
        if (isPlaceholderValue(pwd)) {
          continue;
        }
      }

      findings.push({
        ruleId: rule.id,
        severity: 'error',
        file: filePath,
        line: lineNum,
        key,
        preview: maskSecret(rule.id === 'db-url-with-password' ? (m[1] ?? m[0]) : m[0]),
        message: rule.message,
      });
      matchedSignature = true;
      break;
    }

    if (!matchedSignature && kv && key && SENSITIVE_KEY_RE.test(key)) {
      const val = stripOuterQuotes(kv[2].trim());
      if (isPlaceholderValue(val)) continue;
      if (val.length >= 16 && shannonEntropy(val) >= 3.5) {
        findings.push({
          ruleId: 'high-entropy-secret',
          severity: 'warning',
          file: filePath,
          line: lineNum,
          key,
          preview: maskSecret(val),
          message: `High-entropy value assigned to sensitive key "${key}"`,
        });
      }
    }
  }

  return findings;
}

export function scanFiles(filePaths: string[]): SecretFinding[] {
  const all: SecretFinding[] = [];
  for (const fp of filePaths) {
    if (!fs.existsSync(fp)) continue;
    const stat = fs.statSync(fp);
    if (!stat.isFile()) continue;
    // Skip very large files (> 2 MB) to keep scans fast.
    if (stat.size > 2 * 1024 * 1024) continue;
    const content = fs.readFileSync(fp, 'utf8');
    // Skip binary files containing NUL bytes.
    if (content.includes('\u0000')) continue;
    all.push(...scanText(content, fp));
  }
  return all;
}

export function getStagedFiles(cwd = process.cwd()): string[] {
  const out = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACM'], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((rel) => path.resolve(cwd, rel));
}
