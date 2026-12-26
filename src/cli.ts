import fs from 'node:fs';
import path from 'node:path';
import { diffEnvs } from './differ.ts';
import { formatCheckIssues, formatDiff, formatSecretFindings } from './formatter.ts';
import type { OutputFormat } from './formatter.ts';
import { parseEnvFile } from './parser.ts';
import { parseSchema } from './schema.ts';
import { getStagedFiles, scanFiles } from './scanner.ts';
import { syncExample } from './sync.ts';
import { checkEnv } from './validator.ts';

const VERSION = '1.0.0';

const HELP_TEXT = `envguard v${VERSION} — Zero-dependency .env drift, schema & secret guard

Usage:
  envguard check [options]              Validate .env against .env.example and @type annotations
  envguard scan [files...] [options]    Scan files (or git staged files) for secret leaks
  envguard sync [options]               Sync missing keys from .env into .env.example (redacted)
  envguard diff <left> <right> [opts]   Diff two env files with values masked by default
  envguard init                         Create a starter .env.example with schema annotations

Common Options:
  --env <path>        Path to env file (default: .env)
  --example <path>    Path to example/schema file (default: .env.example)
  --schema <path>     YAML rules for check, alone or with --example
  --format <fmt>      Output format: text | json | github | sarif (scan only, default: text)
  --strict            Treat drift warnings and duplicates as errors (check)
  --allow-empty       Allow empty required variables (check)
  --staged            Scan git staged files (scan)
  --check             Exit non-zero if .env.example would change (sync)
  --reveal            Show unmasked values (diff)
  --help, -h          Show this help text
  --version, -v       Show version
`;

interface ParsedArgs {
  command?: string;
  positionals: string[];
  flags: Map<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      flags.set('help', true);
    } else if (token === '-v' || token === '--version') {
      flags.set('version', true);
    } else if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        flags.set(token.slice(2, eqIdx), token.slice(eqIdx + 1));
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('-') && (key === 'env' || key === 'example' || key === 'format' || key === 'schema')) {
          flags.set(key, next);
          i++;
        } else {
          flags.set(key, true);
        }
      }
    } else {
      positionals.push(token);
    }
  }

  return {
    command: positionals[0],
    positionals: positionals.slice(1),
    flags,
  };
}

function getStringFlag(flags: Map<string, string | boolean>, name: string, fallback: string): string {
  const val = flags.get(name);
  return typeof val === 'string' && val.length > 0 ? val : fallback;
}

function parseFormat(raw: string, command: string): OutputFormat {
  if (command === 'scan' && raw === 'sarif') return raw;
  if (raw === 'json' || raw === 'github' || raw === 'text') return raw;
  const formats = command === 'scan' ? 'text, json, github, or sarif' : 'text, json, or github';
  throw new Error(`Invalid --format "${raw}". Expected ${formats}.`);
}

const STARTER_EXAMPLE = `# Server port (1-65535) @type=port @required
PORT=3000

# Runtime mode @type=string @enum=development,test,production @required
NODE_ENV=development

# Public application URL @type=url @required
APP_URL=http://localhost:3000

# Enable verbose logging @type=bool @optional
DEBUG=false

# Database connection string @type=url @required
DATABASE_URL=postgres://USER:PASSWORD@localhost:5432/app
`;

export function runCli(argv: string[]): number {
  const { command, positionals, flags } = parseArgs(argv);

  if (flags.get('version')) {
    console.log(VERSION);
    return 0;
  }

  if (flags.get('help') || !command) {
    console.log(HELP_TEXT.trimEnd());
    return 0;
  }

  const format = parseFormat(getStringFlag(flags, 'format', 'text'), command);

  switch (command) {
    case 'check': {
      const envPath = getStringFlag(flags, 'env', '.env');
      const examplePath = getStringFlag(flags, 'example', '.env.example');
      if (!fs.existsSync(envPath)) {
        console.error(`Error: env file not found: ${envPath}`);
        return 2;
      }
      const envParsed = parseEnvFile(envPath);
      const exampleParsed = fs.existsSync(examplePath) ? parseEnvFile(examplePath) : undefined;
      const schemaPath = getStringFlag(flags, 'schema', '');
      if (flags.has('schema') && !schemaPath) throw new Error('--schema requires a file path');
      const issues = checkEnv(envParsed, exampleParsed, {
        schema: schemaPath ? parseSchema(fs.readFileSync(schemaPath, 'utf8'), schemaPath) : undefined,
        strict: Boolean(flags.get('strict')),
        allowEmpty: Boolean(flags.get('allow-empty')),
      });
      const rendered = formatCheckIssues(issues, format);
      if (rendered) console.log(rendered);
      return issues.some((i) => i.severity === 'error') ? 1 : 0;
    }

    case 'scan': {
      let targets: string[] = [];
      if (flags.get('staged')) {
        targets = getStagedFiles(process.cwd());
      } else if (positionals.length > 0) {
        targets = positionals.map((p) => path.resolve(p));
      } else if (fs.existsSync('.env')) {
        targets = [path.resolve('.env')];
      }
      const findings = scanFiles(targets);
      const rendered = formatSecretFindings(findings, format);
      if (rendered) console.log(rendered);
      return findings.length > 0 ? 1 : 0;
    }

    case 'sync': {
      const envPath = getStringFlag(flags, 'env', '.env');
      const examplePath = getStringFlag(flags, 'example', '.env.example');
      if (!fs.existsSync(envPath)) {
        console.error(`Error: env file not found: ${envPath}`);
        return 2;
      }
      const envParsed = parseEnvFile(envPath);
      const existing = fs.existsSync(examplePath) ? parseEnvFile(examplePath) : undefined;
      const result = syncExample(envParsed, existing);
      const checkOnly = Boolean(flags.get('check'));

      if (checkOnly) {
        if (result.addedKeys.length > 0) {
          console.error(
            `Out of sync: ${result.addedKeys.length} key(s) missing from ${examplePath}: ${result.addedKeys.join(', ')}`,
          );
          return 1;
        }
        console.log(`OK: ${examplePath} is in sync with ${envPath}.`);
        return 0;
      }

      fs.writeFileSync(examplePath, result.content, 'utf8');
      if (format === 'json') {
        console.log(JSON.stringify({ examplePath, addedKeys: result.addedKeys, redactedKeys: result.redactedKeys }, null, 2));
      } else {
        console.log(
          `Synced ${examplePath}: added ${result.addedKeys.length} key(s), redacted ${result.redactedKeys.length} value(s).`,
        );
      }
      return 0;
    }

    case 'diff': {
      if (positionals.length < 2) {
        console.error('Usage: envguard diff <left> <right> [--reveal] [--format text|json]');
        return 2;
      }
      const leftPath = positionals[0];
      const rightPath = positionals[1];
      if (!fs.existsSync(leftPath) || !fs.existsSync(rightPath)) {
        console.error(`Error: both files must exist (${leftPath}, ${rightPath}).`);
        return 2;
      }
      const diffs = diffEnvs(parseEnvFile(leftPath), parseEnvFile(rightPath), {
        reveal: Boolean(flags.get('reveal')),
      });
      console.log(formatDiff(diffs, format));
      return diffs.length > 0 ? 1 : 0;
    }

    case 'init': {
      const target = getStringFlag(flags, 'example', '.env.example');
      if (fs.existsSync(target) && !flags.get('force')) {
        console.error(`Error: ${target} already exists. Pass --force to overwrite.`);
        return 2;
      }
      fs.writeFileSync(target, STARTER_EXAMPLE, 'utf8');
      console.log(`Created starter ${target}`);
      return 0;
    }

    default:
      console.error(`Unknown command: ${command}\nRun "envguard --help" for usage.`);
      return 2;
  }
}
