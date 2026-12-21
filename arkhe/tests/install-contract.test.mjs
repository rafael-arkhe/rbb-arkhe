import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

test('Ganache Darwin-only watcher remains optional for clean Windows/Linux npm ci', () => {
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  const watcher = lock.packages['node_modules/ganache/node_modules/chokidar'];
  const fsevents = lock.packages['node_modules/ganache/node_modules/fsevents'];
  assert.equal(watcher.optionalDependencies.fsevents, '~2.3.2');
  assert.deepEqual(fsevents.os, ['darwin']);
  assert.equal(fsevents.optional, true, 'npm 10 rejects required Darwin-only fsevents on Windows');
  assert.equal(fsevents.version, '2.3.2');
  assert.ok(fsevents.integrity.startsWith('sha512-'));
});

test('PROVENANCE.json adapted:false entries match disk SHA-256 and all destinations exist', () => {
  const provenance = JSON.parse(
    readFileSync(new URL('../PROVENANCE.json', import.meta.url), 'utf8'),
  );
  assert.ok(Array.isArray(provenance.files) && provenance.files.length > 0);

  for (const entry of provenance.files) {
    assert.equal(typeof entry.destination, 'string');
    const destinationPath = resolve(repoRoot, entry.destination);
    assert.ok(
      existsSync(destinationPath),
      `PROVENANCE.json destination missing on disk: ${entry.destination}`,
    );

    if (entry.adapted === false) {
      const bytes = readFileSync(destinationPath);
      const rawSha256 = createHash('sha256').update(bytes).digest('hex');
      let matched = rawSha256 === entry.source_sha256;
      if (!matched && process.platform === 'win32') {
        const lfBytes = Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
        const lfSha256 = createHash('sha256').update(lfBytes).digest('hex');
        matched = lfSha256 === entry.source_sha256;
      }
      assert.ok(
        matched,
        `PROVENANCE.json adapted:false SHA-256 mismatch for ${entry.destination}: expected ${entry.source_sha256}, got ${rawSha256}`,
      );
    }
  }
});

test('arkhe/run-tests.sh covers custody-pilot, custody-replay, custody-benchmark and results.json', () => {
  const script = readFileSync(new URL('../run-tests.sh', import.meta.url), 'utf8');
  for (const requiredToken of [
    'custody-pilot',
    'arkhe/custody/evm-pilot.mjs',
    'custody-replay',
    'arkhe/custody/cli.mjs',
    'arkhe/test-results/custody/package.json',
    'arkhe/test-results/custody/trust.json',
    'custody-benchmark',
    'arkhe/custody/benchmark.mjs',
    'ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS',
    '--features rbb-pqc',
    '--lib --tests --examples --locked -- -D warnings',
    'results.json',
  ]) {
    assert.ok(
      script.includes(requiredToken),
      `arkhe/run-tests.sh must include ${requiredToken} for parity with arkhe/run-tests.ps1`,
    );
  }
});

test('ops/verification/wsl/README.md references only existing scripts', () => {
  const readmePath = resolve(repoRoot, 'ops/verification/wsl/README.md');
  const readme = readFileSync(readmePath, 'utf8');
  const scriptPattern =
    /(?:\.\/)?(?:scripts|ops\/verification\/wsl|arkhe)\/[A-Za-z0-9._/-]+\.(?:ps1|sh|py|cjs|mjs)/g;
  const matches = [...new Set(readme.match(scriptPattern) ?? [])];

  assert.ok(matches.length > 0, 'Expected at least one script reference in ops/verification/wsl/README.md');
  assert.ok(
    readme.includes('arkhe/run-tests.sh') && readme.includes('arkhe/run-tests.ps1'),
    'ops/verification/wsl/README.md must reference arkhe/run-tests.sh and arkhe/run-tests.ps1',
  );
  assert.equal(
    readme.includes('ops/verification/wsl/run-cuda-inference.py'),
    false,
    'ops/verification/wsl/README.md must not reference nonexistent ops/verification/wsl/run-cuda-inference.py',
  );

  for (const ref of matches) {
    const normalized = ref.replace(/^\.\//, '');
    const targetPath = resolve(repoRoot, normalized);
    assert.ok(
      existsSync(targetPath),
      `ops/verification/wsl/README.md references missing script: ${ref}`,
    );
  }
});
