# Contributing to envguard

Thanks for your interest in contributing to **envguard**!

## Development Setup

- Node.js `>= 22.6.0` (tested on Node 24+)
- No `npm install` needed — `envguard` has zero runtime dependencies.

## Guidelines

1. Keep TypeScript compatible with Node native type stripping (use `import type`, no `enum`, no `namespace`, no parameter properties).
2. Avoid adding runtime dependencies unless discussed in an issue first.
3. Add or update unit tests in `test/envguard.test.ts` for every behavior change.
4. Run `npm test` before opening a pull request.
5. Never commit real secrets — construct fake tokens dynamically inside tests.
