# envguard

[![CI](https://github.com/Pratwhou/envguard/actions/workflows/ci.yml/badge.svg)](https://github.com/Pratwhou/envguard/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-%3E%3D22.6-339933.svg)](https://nodejs.org/)
[![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](package.json)

Zero-dependency TypeScript CLI to catch `.env` drift, validate typed env annotations, prevent accidental secret leaks, diff environments safely, and sync `.env.example` without exposing real credentials.

## Why envguard?

Every team eventually hits the same bugs:
- A teammate adds `REDIS_URL` to `.env` and forgets to update `.env.example` — production breaks on deploy.
- `PORT=abc` or a malformed URL slips through until runtime.
- Someone stages a `.env` or config file containing a real API key or DB password.
- Comparing `.env.staging` and `.env.production` prints raw secrets to your terminal.

`envguard` solves all four in one tiny CLI with **zero runtime dependencies**, running directly on Node.js native TypeScript execution (`>=22.6.0`).

## Quick Start

```bash
git clone https://github.com/Pratwhou/envguard.git
cd envguard
node ./bin/envguard.ts --help
```

Or run the test suite:

```bash
npm test
```

## Commands

### `envguard check` — Validate drift & typed annotations

Add lightweight schema annotations right in `.env.example`:

```dotenv
# Server port @type=port @required
PORT=3000

# Runtime mode @type=string @enum=development,test,production @required
NODE_ENV=development

# Optional telemetry endpoint @type=url @optional
OTEL_ENDPOINT=
```

Supported types: `string`, `int`, `number`, `bool`, `port`, `url`, `email`, `json`, plus `@required`, `@optional`, `@enum=a,b,c`, and `@pattern=<regex>`.

```bash
envguard check
envguard check --strict --format github
envguard check --env .env.local --example .env.example --format json
```

#### Standalone YAML rules

Run `envguard check --schema .env.schema.yaml` to validate a file without
adding annotations to `.env.example`. For example, save these rules in
`.env.schema.yaml`.

```yaml
PORT:
  type: port
  description: "Port for the local server"
MODE:
  enum: [development, test, production]
  required: true
BUILD_TAG:
  required: false
  pattern: '^v\d+$'
```

The check uses keys from both the schema and the example (the default
`.env.example` or the file given by `--example`). YAML overrides only the
fields it supplies, including any matching inline annotations. Keys are
required by default. Use `required: false` for an optional key.

The built-in reader supports this small YAML subset. Indent fields by two
spaces. Use plain, single-quoted or JSON double-quoted values. For `enum`,
use a bracketed list or one `- value` per line indented by four spaces.
Single quotes preserve backslashes in patterns. A missing file, an unknown
field or a malformed rule exits with code 2.

### `envguard scan` — Catch secret leaks before commit

Detects AWS access keys, GitHub tokens, Stripe live keys, API keys, Slack tokens, Discord bot tokens, private key headers, database URLs with embedded passwords, and high-entropy values on sensitive keys while ignoring placeholders like `changeme` or `YOUR_API_KEY`. Always masks previews (`first4****last4`).

```bash
envguard scan .env config/app.env
envguard scan --staged
envguard scan config/app.env --format sarif > envguard.sarif
```

#### GitHub code scanning

Run `scan --format sarif` from the repository root to get SARIF 2.1.0 with relative file locations and masked previews. A clean scan writes an empty results list. Findings still set exit code 1, so the [upload step](https://docs.github.com/en/code-security/how-tos/find-and-fix-code-vulnerabilities/integrate-with-existing-tools/upload-sarif-file) runs even if the scan fails.

This workflow expects envguard at `./bin/envguard.ts`. Replace `.env.example` with a tracked file in your repository. The first step after setup checks that the file exists so a missing input cannot silently produce a clean scan.

```yaml
name: Scan environment files
on: [push]
permissions:
  contents: read
  security-events: write
  actions: read
jobs:
  scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: test -f .env.example
      - id: scan
        run: node ./bin/envguard.ts scan .env.example --format sarif > envguard.sarif
      - uses: github/codeql-action/upload-sarif@v4
        if: ${{ !cancelled() && steps.scan.outcome != 'skipped' }}
        with:
          sarif_file: envguard.sarif
```

SARIF fully hides high-entropy values, which can include trailing comments. Signature-based findings include the scanner’s masked preview.

### `envguard sync` — Keep `.env.example` in sync safely

Appends newly added keys from `.env` into `.env.example` while preserving comments/section structure, keeping safe non-secret defaults (`PORT`, `NODE_ENV`, booleans), and redacting secrets and database passwords automatically.

```bash
envguard sync
envguard sync --check   # exit 1 in CI if .env.example is out of date
```

### `envguard diff` — Safe masked environment diffs

```bash
envguard diff .env.staging .env.production
envguard diff .env.staging .env.production --reveal
```

### `envguard init` — Generate a starter `.env.example`

```bash
envguard init
```

## Programmatic Usage

```ts
import { parseEnv, checkEnv, scanText, diffEnvs, syncExample } from './src/index.ts';

const example = parseEnv('# @type=port\nPORT=3000\n', '.env.example');
const env = parseEnv('PORT=99999\n', '.env');
const issues = checkEnv(env, example);
console.log(issues);
```

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) and check open `good first issue` tickets.

## License

GNU AGPLv3 © 2026 Pratwhou — see [LICENSE](LICENSE). Open-source contributions are welcome; derivative works and modified hosted services must remain open source under AGPLv3.
