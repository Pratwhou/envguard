import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { parseSchema } from '../src/schema.ts';
import {
  checkEnv,
  diffEnvs,
  isPlaceholderValue,
  maskSecret,
  parseEnv,
  parseRuleComment,
  scanText,
  shannonEntropy,
  syncExample,
} from '../src/index.ts';

const BIN = path.resolve(import.meta.dirname, '..', 'bin', 'envguard.ts');

function runBin(args: string[], cwd?: string): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [BIN, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err: unknown) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return {
      status: e.status ?? 1,
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? '',
    };
  }
}

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'envguard-test-'));
}

describe('parseEnv & parseRuleComment', () => {
  it('parses basic entries, comments, and blank lines', () => {
    const parsed = parseEnv('# Header\nFOO=bar\n\nBAZ=123\n');
    assert.deepEqual(parsed.order, ['FOO', 'BAZ']);
    assert.equal(parsed.entries.get('FOO')?.value, 'bar');
    assert.equal(parsed.entries.get('BAZ')?.value, '123');
    assert.equal(parsed.duplicates.length, 0);
  });

  it('supports export prefix and inline comments', () => {
    const parsed = parseEnv('export HOST=127.0.0.1 # local host\nTAG=v1#alpha\n');
    assert.equal(parsed.entries.get('HOST')?.exported, true);
    assert.equal(parsed.entries.get('HOST')?.value, '127.0.0.1');
    assert.equal(parsed.entries.get('TAG')?.value, 'v1#alpha');
  });

  it('supports single, double, and backtick quotes with escapes', () => {
    const parsed = parseEnv(
      [
        'A="hello\\nworld\\t\\"ok\\""',
        "B='literal\\nvalue'",
        'C=`backtick value`',
      ].join('\n'),
    );
    assert.equal(parsed.entries.get('A')?.value, 'hello\nworld\t"ok"');
    assert.equal(parsed.entries.get('B')?.value, 'literal\\nvalue');
    assert.equal(parsed.entries.get('C')?.value, 'backtick value');
  });

  it('supports multi-line double-quoted values', () => {
    const parsed = parseEnv('MULTI="line1\nline2\nline3"\nAFTER=yes\n');
    assert.equal(parsed.entries.get('MULTI')?.value, 'line1\nline2\nline3');
    assert.equal(parsed.entries.get('AFTER')?.value, 'yes');
  });

  it('expands ${VAR} and ${VAR:-default} except inside single quotes', () => {
    const parsed = parseEnv(
      [
        'HOST=example.com',
        'URL="https://${HOST}/api"',
        'FALLBACK=${MISSING_VAR:-default-val}',
        "RAW='${HOST}'",
      ].join('\n'),
    );
    assert.equal(parsed.entries.get('URL')?.value, 'https://example.com/api');
    assert.equal(parsed.entries.get('FALLBACK')?.value, 'default-val');
    assert.equal(parsed.entries.get('RAW')?.value, '${HOST}');
  });

  it('tracks duplicate keys with exact line numbers', () => {
    const parsed = parseEnv('PORT=3000\nHOST=localhost\nPORT=8080\n');
    assert.equal(parsed.duplicates.length, 1);
    assert.deepEqual(parsed.duplicates[0], { key: 'PORT', line: 3, firstLine: 1 });
    assert.equal(parsed.entries.get('PORT')?.value, '8080');
  });

  it('parses schema annotations on comment lines above keys', () => {
    const rule = parseRuleComment(
      '# Runtime environment @type=string @enum=dev,staging,prod @required',
    );
    assert.equal(rule.description, 'Runtime environment');
    assert.equal(rule.type, 'string');
    assert.deepEqual(rule.enumValues, ['dev', 'staging', 'prod']);
    assert.equal(rule.required, true);
  });

  it('parses @pattern and @optional annotations', () => {
    const rule = parseRuleComment('# @type=string @pattern="^v\\d+\\.\\d+$" @optional');
    assert.equal(rule.type, 'string');
    assert.equal(rule.pattern, '^v\\d+\\.\\d+$');
    assert.equal(rule.optional, true);
  });
});

describe('checkEnv', () => {
  it('detects missing required keys and ignores missing optional keys', () => {
    const example = parseEnv(
      [
        '# @type=port @required',
        'PORT=3000',
        '# @optional',
        'SENTRY_DSN=',
      ].join('\n'),
      '.env.example',
    );
    const env = parseEnv('OTHER=1\n', '.env');
    const issues = checkEnv(env, example);
    assert.ok(issues.some((i) => i.code === 'MISSING_KEY' && i.key === 'PORT'));
    assert.ok(!issues.some((i) => i.key === 'SENTRY_DSN'));
    assert.ok(issues.some((i) => i.code === 'EXTRA_KEY' && i.key === 'OTHER' && i.severity === 'warning'));
  });

  it('treats extra keys and duplicates as errors in strict mode', () => {
    const example = parseEnv('PORT=3000\n', '.env.example');
    const env = parseEnv('PORT=3000\nPORT=4000\nEXTRA=1\n', '.env');
    const issues = checkEnv(env, example, { strict: true });
    assert.ok(issues.some((i) => i.code === 'DUPLICATE_KEY' && i.severity === 'error'));
    assert.ok(issues.some((i) => i.code === 'EXTRA_KEY' && i.severity === 'error'));
  });

  it('validates all supported @type rules', () => {
    const example = parseEnv(
      [
        '# @type=int',
        'INT_OK=1',
        '# @type=int',
        'INT_BAD=1',
        '# @type=number',
        'NUM_BAD=1',
        '# @type=port',
        'PORT_BAD=3000',
        '# @type=bool',
        'BOOL_BAD=false',
        '# @type=url',
        'URL_BAD=https://example.com',
        '# @type=email',
        'EMAIL_BAD=a@b.com',
        '# @type=json',
        'JSON_BAD={}',
      ].join('\n'),
      '.env.example',
    );
    const env = parseEnv(
      [
        'INT_OK=42',
        'INT_BAD=3.14',
        'NUM_BAD=abc',
        'PORT_BAD=99999',
        'BOOL_BAD=maybe',
        'URL_BAD=not-a-url',
        'EMAIL_BAD=not-an-email',
        'JSON_BAD={bad}',
      ].join('\n'),
      '.env',
    );
    const issues = checkEnv(env, example);
    const invalidKeys = issues.filter((i) => i.code === 'INVALID_TYPE').map((i) => i.key);
    assert.deepEqual(invalidKeys, [
      'INT_BAD',
      'NUM_BAD',
      'PORT_BAD',
      'BOOL_BAD',
      'URL_BAD',
      'EMAIL_BAD',
      'JSON_BAD',
    ]);
  });

  it('validates @enum and @pattern rules', () => {
    const example = parseEnv(
      [
        '# @enum=development,test,production',
        'NODE_ENV=development',
        '# @pattern=^app_[a-z0-9]+$',
        'APP_ID=app_demo1',
      ].join('\n'),
      '.env.example',
    );
    const env = parseEnv('NODE_ENV=prod\nAPP_ID=INVALID\n', '.env');
    const issues = checkEnv(env, example);
    assert.ok(issues.some((i) => i.code === 'INVALID_ENUM' && i.key === 'NODE_ENV'));
    assert.ok(issues.some((i) => i.code === 'PATTERN_MISMATCH' && i.key === 'APP_ID'));
  });

  it('reports empty required values unless --allow-empty is enabled', () => {
    const example = parseEnv('API_URL=https://example.com\n', '.env.example');
    const env = parseEnv('API_URL=\n', '.env');
    assert.ok(checkEnv(env, example).some((i) => i.code === 'EMPTY_REQUIRED'));
    assert.equal(checkEnv(env, example, { allowEmpty: true }).length, 0);
  });

  it('validates standalone .env annotations without an example file', () => {
    const env = parseEnv('# @type=port @required\nPORT=0\n', '.env');
    const issues = checkEnv(env);
    assert.equal(issues.length, 1);
    assert.equal(issues[0].code, 'INVALID_TYPE');
  });
});

describe('scanner', () => {
  it('masks secrets safely without leaking raw values', () => {
    assert.equal(maskSecret(''), '');
    assert.equal(maskSecret('abcd'), '****');
    assert.equal(maskSecret('12345678'), '12****78');
    assert.equal(maskSecret('abcdefghijklmnop'), 'abcd****mnop');
  });

  it('detects common secret signatures and masks previews', () => {
    const fakeAws = 'AKIA' + '1234567890ABCDEF';
    const fakeGh = 'ghp_' + 'a1b2c3d4e5'.repeat(4);
    const fakeStripe = 'sk_' + 'live_' + '9z8y7x6w5v4u3t2s1r0q';
    const text = [
      `AWS_ACCESS_KEY_ID=${fakeAws}`,
      `GITHUB_TOKEN=${fakeGh}`,
      `STRIPE_KEY=${fakeStripe}`,
    ].join('\n');

    const findings = scanText(text, 'test.env');
    assert.equal(findings.length, 3);
    assert.equal(findings[0].ruleId, 'aws-access-key');
    assert.equal(findings[1].ruleId, 'github-pat');
    assert.equal(findings[2].ruleId, 'stripe-live-key');
    for (const f of findings) {
      assert.ok(f.preview.includes('****'));
      assert.ok(!f.preview.includes(fakeAws));
      assert.ok(!f.preview.includes(fakeGh));
      assert.ok(!f.preview.includes(fakeStripe));
    }
  });

  it('detects embedded database URL passwords while ignoring placeholders', () => {
    const realUrl = `postgres://admin:${'Sup3rS3cretPw!'}@db.internal:5432/prod`;
    const sampleUrl = 'postgres://user:changeme@localhost:5432/dev';
    const findings = scanText(`DATABASE_URL=${realUrl}\nDEV_DB=${sampleUrl}\n`, '.env');
    assert.equal(findings.length, 1);
    assert.equal(findings[0].ruleId, 'db-url-with-password');
    assert.equal(findings[0].key, 'DATABASE_URL');
  });

  it('detects high-entropy values on sensitive keys and ignores placeholders', () => {
    assert.equal(isPlaceholderValue('YOUR_API_KEY'), true);
    assert.equal(isPlaceholderValue('<secret>'), true);
    assert.equal(isPlaceholderValue('${ENV_TOKEN}'), true);
    assert.ok(shannonEntropy('aB3$kL9!pQ2@zX7#mR5') >= 3.5);

    const text = [
      'APP_SECRET=aB3$kL9!pQ2@zX7#mR5',
      'OTHER_SECRET=changeme',
      'EMPTY_TOKEN=',
    ].join('\n');
    const findings = scanText(text, '.env');
    assert.equal(findings.length, 1);
    assert.equal(findings[0].ruleId, 'high-entropy-secret');
    assert.equal(findings[0].severity, 'warning');
  });

  it('detects private key headers', () => {
    const header = '-----BEGIN ' + 'RSA PRIVATE KEY-----';
    const findings = scanText(header, 'id_rsa');
    assert.equal(findings.length, 1);
    assert.equal(findings[0].ruleId, 'private-key-header');
  });

  it('ignores comment lines during secret scan', () => {
    const commented = '# AWS_ACCESS_KEY_ID=' + 'AKIA' + '1234567890ABCDEF';
    assert.equal(scanText(commented, '.env').length, 0);
  });
});

describe('diffEnvs', () => {
  it('reports added, removed, and changed keys masked by default', () => {
    const left = parseEnv('SHARED=oldsecret1234\nONLY_LEFT=alpha123456\nSAME=same\n');
    const right = parseEnv('SHARED=newsecret5678\nONLY_RIGHT=beta1234567\nSAME=same\n');
    const masked = diffEnvs(left, right);
    assert.equal(masked.length, 3);
    assert.deepEqual(
      masked.map((d) => [d.key, d.status]),
      [
        ['ONLY_LEFT', 'removed'],
        ['ONLY_RIGHT', 'added'],
        ['SHARED', 'changed'],
      ],
    );
    assert.ok(masked[2].left?.includes('****'));
    assert.ok(masked[2].right?.includes('****'));

    const revealed = diffEnvs(left, right, { reveal: true });
    assert.equal(revealed[2].left, 'oldsecret1234');
    assert.equal(revealed[2].right, 'newsecret5678');
  });
});

describe('syncExample', () => {
  it('preserves existing comments and redacts newly added secrets and DB credentials', () => {
    const existing = parseEnv('# App config\nPORT=3000\n', '.env.example');
    const env = parseEnv(
      [
        'PORT=8080',
        'NODE_ENV=production',
        'API_SECRET=superSecretValue99999',
        'DATABASE_URL=postgres://admin:realPass99@db.example.com:5432/app',
        'FEATURE_FLAG=true',
      ].join('\n'),
      '.env',
    );
    const result = syncExample(env, existing);
    assert.ok(result.content.startsWith('# App config\nPORT=3000\n'));
    assert.ok(result.content.includes('NODE_ENV=production'));
    assert.ok(result.content.includes('FEATURE_FLAG=true'));
    assert.ok(result.content.includes('API_SECRET=YOUR_API_SECRET'));
    assert.ok(result.content.includes('DATABASE_URL=postgres://USER:PASSWORD@db.example.com:5432/app'));
    assert.ok(!result.content.includes('superSecretValue99999'));
    assert.ok(!result.content.includes('realPass99'));
    assert.deepEqual(result.addedKeys, ['NODE_ENV', 'API_SECRET', 'DATABASE_URL', 'FEATURE_FLAG']);
  });
});

describe('YAML schema', () => {
  it('reads quoted scalars, comments, patterns and both enum styles', () => {
    const schema = parseSchema([
      '\uFEFFMODE:',
      '  description: "Mode: #1" # retained hash',
      '  enum: [dev, "test,local", \'it\'\'s prod\']',
      '  required: false',
      'TAG:',
      "  pattern: '^v\\d+$'",
      '  type: string',
      '  enum:',
      '    - v1',
      '    - v2',
    ].join('\r\n'), 'rules.yaml');
    assert.deepEqual(schema.entries.get('MODE')?.rule, {
      description: 'Mode: #1', enumValues: ['dev', 'test,local', "it's prod"], required: false, optional: true,
    });
    assert.deepEqual(schema.entries.get('TAG')?.rule, {
      pattern: '^v\\d+$', type: 'string', enumValues: ['v1', 'v2'],
    });
  });

  it('keeps apostrophes inside plain scalars and still recognizes comments and commas', () => {
    const schema = parseSchema([
      'NAME:',
      "  enum: [O'Brien, Alice]",
      "  pattern: ^O'Brien$ # team",
      "  description: It's ready # comment",
      'USER:',
      "  pattern: ^['a-z]+$ # allowed",
    ].join('\n'), 'rules.yaml');
    assert.deepEqual(schema.entries.get('NAME')?.rule, {
      enumValues: ["O'Brien", 'Alice'], pattern: "^O'Brien$", description: "It's ready",
    });
    assert.equal(schema.entries.get('USER')?.rule.pattern, "^['a-z]+$");
  });

  it('rejects malformed or unsupported rules with a file and line', () => {
    for (const bad of [
      '  type: bogus', '  required: sometimes', '  enum: []', '  enum: [dev, ]',
      '  enum:', '  unknown: true', '  pattern: "["', '  description: "open',
      '  type: port\n  type: int', '  type: bool\nKEY:', '  type: string\n    required: false',
    ]) {
      assert.throws(() => parseSchema('KEY:\n' + bad, 'rules.yaml'), /rules\.yaml:[23]/);
    }
  });

  it('combines example and YAML rules by field and preserves their source locations', () => {
    const example = parseEnv('# @type=port @required\nPORT=80\n# @optional\nMODE=dev\nOTHER=', 'example');
    const schema = parseSchema('PORT:\n  required: false\nMODE:\n  required: true\nNEW:\n  type: bool', 'rules.yaml');
    const issues = checkEnv(parseEnv('PORT=bad\n# @type=string\nNEW=nope\nEXTRA=x'), example, { schema, strict: true });
    assert.deepEqual(issues.map(i => [i.key, i.code]), [
      ['PORT', 'INVALID_TYPE'], ['MODE', 'MISSING_KEY'], ['OTHER', 'MISSING_KEY'],
      ['NEW', 'INVALID_TYPE'], ['EXTRA', 'EXTRA_KEY'],
    ]);
    assert.match(issues[1].message, /rules\.yaml:3/);
    assert.match(issues[2].message, /example:5/);
    assert.equal(issues[4].severity, 'error');
    assert.deepEqual(checkEnv(parseEnv('MODE=dev\nOTHER=x\nNEW=true'), example, { schema }), []);
  });
});

describe('CLI end-to-end', () => {
  it('checks a standalone YAML schema and reports configuration errors separately', (t) => {
    const dir = makeTempDir();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, '.env'), 'MODE=other\nTAG=bad\n');
    fs.writeFileSync(path.join(dir, 'rules.yaml'), "MODE:\n  enum: [dev, test]\nTAG:\n  pattern: '^v\\d+$'\n");
    const result = runBin(['check', '--schema', 'rules.yaml', '--format', 'json'], dir);
    assert.equal(result.status, 1);
    assert.deepEqual(JSON.parse(result.stdout).issues.map((i: { code: string }) => i.code), ['INVALID_ENUM', 'PATTERN_MISMATCH']);
    fs.writeFileSync(path.join(dir, '.env'), 'MODE=test\nTAG=v2\n');
    assert.equal(runBin(['check', '--schema=rules.yaml'], dir).status, 0);
    fs.writeFileSync(path.join(dir, '.env.example'), 'EXAMPLE_ONLY=\n');
    assert.match(runBin(['check', '--schema', 'rules.yaml'], dir).stdout, /EXAMPLE_ONLY/);
    assert.equal(runBin(['check', '--schema'], dir).status, 2);
    assert.equal(runBin(['check', '--schema', 'missing.yaml'], dir).status, 2);
    fs.writeFileSync(path.join(dir, 'rules.yaml'), 'MODE:\n  typo: string\n');
    assert.match(runBin(['check', '--schema', 'rules.yaml'], dir).stderr, /rules\.yaml:2/);
  });

  it('prints help and version', () => {
    const help = runBin(['--help']);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /envguard v1\.0\.0/);

    const ver = runBin(['--version']);
    assert.equal(ver.status, 0);
    assert.equal(ver.stdout.trim(), '1.0.0');
  });

  it('runs check with JSON and GitHub Actions formats', () => {
    const dir = makeTempDir();
    try {
      fs.writeFileSync(path.join(dir, '.env.example'), '# @type=port\nPORT=3000\nAPI_KEY=demo\n');
      fs.writeFileSync(path.join(dir, '.env'), 'PORT=notaport\n');

      const jsonRes = runBin(['check', '--format', 'json'], dir);
      assert.equal(jsonRes.status, 1);
      const parsed = JSON.parse(jsonRes.stdout) as { ok: boolean; errorCount: number };
      assert.equal(parsed.ok, false);
      assert.equal(parsed.errorCount, 2);

      const ghRes = runBin(['check', '--format', 'github'], dir);
      assert.equal(ghRes.status, 1);
      assert.match(ghRes.stdout, /::error file=\.env/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs sync --check and sync safely in temp directory', () => {
    const dir = makeTempDir();
    try {
      fs.writeFileSync(path.join(dir, '.env'), 'PORT=4000\nSECRET_KEY=verySecret12345678\n');
      fs.writeFileSync(path.join(dir, '.env.example'), 'PORT=3000\n');

      const outOfSync = runBin(['sync', '--check'], dir);
      assert.equal(outOfSync.status, 1);

      const synced = runBin(['sync'], dir);
      assert.equal(synced.status, 0);
      const exampleContent = fs.readFileSync(path.join(dir, '.env.example'), 'utf8');
      assert.ok(exampleContent.includes('SECRET_KEY=YOUR_SECRET_KEY'));
      assert.ok(!exampleContent.includes('verySecret12345678'));

      const inSync = runBin(['sync', '--check'], dir);
      assert.equal(inSync.status, 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('emits SARIF locations and masked previews for scan errors and warnings', () => {
    const dir = makeTempDir();
    try {
      const aws = 'AKIA' + '1234567890ABCDEF';
      const password = 'aB2#cD4!' + 'eF6$gH8%';
      const name = 'config #1.env';
      fs.writeFileSync(path.join(dir, name), `PORT=3000\nAWS_KEY=${aws}\nPASSWORD=${password}\nSECOND=${aws}\n`);
      const result = runBin(['scan', name, '--format', 'sarif'], dir);
      assert.equal(result.status, 1);
      assert.equal(result.stderr, '');
      assert.ok(!result.stdout.includes(aws));
      assert.ok(!result.stdout.includes(password));
      const report = JSON.parse(result.stdout);
      assert.equal(report.version, '2.1.0');
      const [run] = report.runs;
      assert.equal(run.tool.driver.name, 'envguard');
      assert.deepEqual(run.tool.driver.rules.map((r: { id: string }) => r.id), ['aws-access-key', 'high-entropy-secret']);
      assert.equal(run.results.length, 3);
      const [error, warning] = run.results;
      assert.equal(error.ruleId, 'aws-access-key');
      assert.equal(error.level, 'error');
      assert.ok(error.message.text.includes(maskSecret(aws)));
      assert.deepEqual(error.locations[0].physicalLocation, {
        artifactLocation: { uri: 'config%20%231.env' },
        region: { startLine: 2 },
      });
      assert.equal(warning.ruleId, 'high-entropy-secret');
      assert.equal(warning.level, 'warning');
      assert.ok(warning.message.text.includes('****'));
      assert.equal(warning.locations[0].physicalLocation.region.startLine, 3);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not expose a short value next to a long inline comment in SARIF', () => {
    const dir = makeTempDir();
    try {
      const pin = '48' + '29';
      fs.writeFileSync(path.join(dir, '.env'), `PASSWORD=${pin} # synthetic example\nAPI_KEY="${pin}" # another example\n`);
      const result = runBin(['scan', '--format', 'sarif'], dir);
      assert.equal(result.status, 1);
      assert.ok(!result.stdout.includes(pin));
      const findings = JSON.parse(result.stdout).runs[0].results;
      assert.equal(findings.length, 2);
      for (const finding of findings) assert.ok(finding.message.text.includes('****'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns an empty SARIF run for a clean scan and rejects SARIF on other commands', () => {
    const dir = makeTempDir();
    try {
      fs.writeFileSync(path.join(dir, '.env'), 'PORT=3000\n');
      const clean = runBin(['scan', '--format', 'sarif'], dir);
      assert.equal(clean.status, 0);
      assert.deepEqual(JSON.parse(clean.stdout).runs[0].results, []);
      for (const command of ['check', 'diff', 'sync']) {
        const result = runBin([command, '--format', 'sarif'], dir);
        assert.equal(result.status, 2);
        assert.match(result.stderr, /Invalid --format/);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs scan and diff end-to-end', () => {
    const dir = makeTempDir();
    try {
      const fakeKey = 'AKIA' + '1234567890ABCDEF';
      fs.writeFileSync(path.join(dir, 'a.env'), `PORT=3000\nAWS_KEY=${fakeKey}\n`);
      fs.writeFileSync(path.join(dir, 'b.env'), 'PORT=4000\n');

      const scanRes = runBin(['scan', path.join(dir, 'a.env')], dir);
      assert.equal(scanRes.status, 1);
      assert.ok(!scanRes.stdout.includes(fakeKey));
      assert.match(scanRes.stdout, /aws-access-key/);

      const diffRes = runBin(['diff', path.join(dir, 'a.env'), path.join(dir, 'b.env')], dir);
      assert.equal(diffRes.status, 1);
      assert.ok(!diffRes.stdout.includes(fakeKey));
      assert.match(diffRes.stdout, /- AWS_KEY=/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs init and refuses overwrite without --force', () => {
    const dir = makeTempDir();
    try {
      assert.equal(runBin(['init'], dir).status, 0);
      assert.equal(runBin(['init'], dir).status, 2);
      assert.equal(runBin(['init', '--force'], dir).status, 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
