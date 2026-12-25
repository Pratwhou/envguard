import { scanText } from './scanner.ts';
import type { ParsedEnv, SyncResult } from './types.ts';

const SAFE_VALUE_KEYS = new Set<string>([
  'NODE_ENV',
  'APP_ENV',
  'PORT',
  'HOST',
  'HOSTNAME',
  'LOG_LEVEL',
  'LOG_FORMAT',
  'DEBUG',
  'TZ',
  'TIMEOUT_MS',
  'REGION',
  'AWS_REGION',
]);

const SENSITIVE_KEY_RE = /(SECRET|TOKEN|PASSWORD|PASSWD|PWD|API_KEY|APIKEY|PRIVATE_KEY|ACCESS_KEY|AUTH|KEY|WEBHOOK|CREDENTIAL|DSN|DATABASE_URL|REDIS_URL)/i;
const URL_WITH_CREDS_RE = /^([a-z][a-z0-9+.-]*:\/\/)([^:@/\s]+):([^@/\s]+)@(.+)$/i;

function safePlaceholderFor(key: string, value: string): { text: string; redacted: boolean } {
  if (value === '') {
    return { text: '', redacted: false };
  }

  // Redact embedded credentials in URLs while keeping scheme and host shape readable.
  const urlMatch = URL_WITH_CREDS_RE.exec(value);
  if (urlMatch) {
    return { text: `${urlMatch[1]}USER:PASSWORD@${urlMatch[4]}`, redacted: true };
  }

  // Signature scan catch-all for secrets even under harmless key names.
  if (scanText(`${key}=${value}`, 'sync').some((f) => f.severity === 'error')) {
    return { text: `YOUR_${key.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`, redacted: true };
  }

  if (SENSITIVE_KEY_RE.test(key)) {
    return { text: `YOUR_${key.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`, redacted: true };
  }

  if (SAFE_VALUE_KEYS.has(key.toUpperCase())) {
    return { text: value, redacted: false };
  }

  if (/^(true|false|0|1)$/i.test(value) || /^\d{1,5}$/.test(value)) {
    return { text: value, redacted: false };
  }

  return { text: `YOUR_${key.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`, redacted: true };
}

export function syncExample(envParsed: ParsedEnv, existingExample?: ParsedEnv): SyncResult {
  const outputLines: string[] = [];
  const addedKeys: string[] = [];
  const preservedKeys: string[] = [];
  const redactedKeys: string[] = [];
  const emittedKeys = new Set<string>();

  if (existingExample) {
    for (const raw of existingExample.lines) {
      if (raw.kind === 'entry' && raw.key) {
        emittedKeys.add(raw.key);
        preservedKeys.push(raw.key);
      }
      outputLines.push(raw.text);
    }
    // Trim trailing blank lines before appending newly discovered keys.
    while (outputLines.length > 0 && outputLines[outputLines.length - 1].trim() === '') {
      outputLines.pop();
    }
  }

  const newKeys = envParsed.order.filter((k) => !emittedKeys.has(k));
  if (newKeys.length > 0) {
    if (outputLines.length > 0) {
      outputLines.push('');
      outputLines.push('# Added by envguard sync');
    }

    for (const key of newKeys) {
      const entry = envParsed.entries.get(key);
      if (!entry) continue;
      const { text, redacted } = safePlaceholderFor(key, entry.value);
      outputLines.push(`${key}=${text}`);
      addedKeys.push(key);
      if (redacted) {
        redactedKeys.push(key);
      }
    }
  }

  return {
    content: outputLines.join('\n') + '\n',
    addedKeys,
    preservedKeys,
    redactedKeys,
  };
}
