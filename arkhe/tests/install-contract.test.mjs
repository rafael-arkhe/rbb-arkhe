import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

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
  const provenance = JSON.parse(readFileSync(new URL('../PROVENANCE.json', import.meta.url), 'utf8'));
  assert.ok(Array.isArray(provenance.files) && provenance.files.length > 0, 'PROVENANCE.json must list files');

  const missing = [];
  const mismatched = [];
  for (const entry of provenance.files) {
    assert.equal(typeof entry.destination, 'string', 'entry.destination must be a string');
    assert.match(entry.source_sha256, /^[0-9a-f]{64}$/, `${entry.destination}: source_sha256 must be 64 lowercase hex chars`);
    assert.equal(typeof entry.adapted, 'boolean', `${entry.destination}: adapted must be boolean`);

    const diskPath = resolve(REPO_ROOT, entry.destination);
    if (!existsSync(diskPath)) {
      missing.push(entry.destination);
      continue;
    }

    if (entry.adapted === false) {
      const rawBytes = readFileSync(diskPath);
      const actualSha256 = createHash('sha256').update(rawBytes).digest('hex');
      if (actualSha256 !== entry.source_sha256) {
        // Windows checkouts with core.autocrlf=true convert LF-stored text blobs to CRLF on disk.
        const lfBytes = Buffer.from(rawBytes.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
        const lfSha256 = createHash('sha256').update(lfBytes).digest('hex');
        if (lfSha256 !== entry.source_sha256) {
          mismatched.push(`${entry.destination} (expected ${entry.source_sha256}, got ${actualSha256})`);
        }
      }
    }
  }

  assert.deepEqual(missing, [], `PROVENANCE.json destinations missing on disk: ${missing.join(', ')}`);
  assert.deepEqual(
    mismatched,
    [],
    `PROVENANCE.json adapted:false entries differ from disk SHA-256: ${mismatched.join('; ')}`,
  );
});

test('arkhe/run-tests.sh covers custody-pilot, custody-replay, custody-benchmark and results.json', () => {
  const script = readFileSync(new URL('../run-tests.sh', import.meta.url), 'utf8');
  assert.match(script, /\bcustody-pilot\b/, 'run-tests.sh must include custody-pilot stage');
  assert.match(script, /arkhe\/custody\/evm-pilot\.mjs/, 'run-tests.sh must execute arkhe/custody/evm-pilot.mjs');

  assert.match(script, /\bcustody-replay\b/, 'run-tests.sh must include custody-replay stage');
  assert.match(
    script,
    /arkhe\/custody\/cli\.mjs['"]?\s+['"]?verify['"]?\s+['"]?arkhe\/test-results\/custody\/package\.json['"]?\s+['"]?arkhe\/test-results\/custody\/trust\.json/,
    'run-tests.sh must execute custody-replay verification via arkhe/custody/cli.mjs',
  );

  assert.match(script, /\bcustody-benchmark\b/, 'run-tests.sh must include custody-benchmark stage');
  assert.match(script, /arkhe\/custody\/benchmark\.mjs/, 'run-tests.sh must execute arkhe/custody/benchmark.mjs');

  assert.match(
    script,
    /ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=1/,
    'run-tests.sh must scope ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=1 for local custody stages',
  );
  assert.doesNotMatch(
    script,
    /^\s*export\s+ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=/m,
    'run-tests.sh must not globally export ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS',
  );

  assert.match(script, /--features\s+rbb-pqc/, 'run-tests.sh must enable --features rbb-pqc');
  assert.match(
    script,
    /clippy[^\n]*--lib\s+--tests\s+--examples\s+--locked[^\n]*-D\s+warnings/,
    'run-tests.sh must run clippy with --lib --tests --examples --locked -- -D warnings',
  );
  assert.match(script, /results\.json/, 'run-tests.sh must write arkhe/test-results/results.json');
});

test('ops/verification/wsl/README.md references only existing scripts', () => {
  const readmePath = resolve(REPO_ROOT, 'ops/verification/wsl/README.md');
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
    const targetPath = resolve(REPO_ROOT, normalized);
    assert.ok(
      existsSync(targetPath),
      `ops/verification/wsl/README.md references missing script: ${ref}`,
    );
  }
});

test('scripts/verify-afir-wsl.ps1 and WSL README target arkhe-afir and tests/vectors/afir_retrieval_v1.json', () => {
  const script = readFileSync(resolve(REPO_ROOT, 'scripts/verify-afir-wsl.ps1'), 'utf8');
  const readme = readFileSync(resolve(REPO_ROOT, 'ops/verification/wsl/README.md'), 'utf8');

  assert.match(
    script,
    /cargo run --locked --offline --quiet -p arkhe-afir --example afir_retrieval_vectors > \/scratch\/afir-retrieval-v1\.json/,
    'verify-afir-wsl.ps1 must run -p arkhe-afir --example afir_retrieval_vectors',
  );
  assert.match(
    script,
    /cmp \/scratch\/afir-retrieval-v1\.json tests\/vectors\/afir_retrieval_v1\.json/,
    'verify-afir-wsl.ps1 must compare generated vector with tests/vectors/afir_retrieval_v1.json',
  );
  assert.equal(
    script.includes('-p arkhe-verify-core --example afir_retrieval_vectors'),
    false,
    'verify-afir-wsl.ps1 must not run nonexistent arkhe-verify-core afir_retrieval_vectors example',
  );
  assert.equal(
    script.includes('verification/vectors/afir/afir-retrieval-v1.json'),
    false,
    'verify-afir-wsl.ps1 must not reference dead path verification/vectors/afir/afir-retrieval-v1.json',
  );

  assert.ok(
    readme.includes('-p arkhe-afir --example afir_retrieval_vectors') &&
      readme.includes('tests/vectors/afir_retrieval_v1.json'),
    'ops/verification/wsl/README.md must document arkhe-afir and tests/vectors/afir_retrieval_v1.json',
  );
  assert.equal(
    readme.includes('verification/vectors/afir/afir-retrieval-v1.json'),
    false,
    'ops/verification/wsl/README.md must not reference dead path verification/vectors/afir/afir-retrieval-v1.json',
  );
});

test('scripts/verify-afir-wsl.ps1 and ops/verification/wsl/README.md align with rafael-arkhe/arkhe-chain', () => {
  const scriptPath = resolve(REPO_ROOT, 'scripts/verify-afir-wsl.ps1');
  const script = readFileSync(scriptPath, 'utf8');
  const readmePath = resolve(REPO_ROOT, 'ops/verification/wsl/README.md');
  const readme = readFileSync(readmePath, 'utf8');

  assert.doesNotMatch(
    script,
    /-p\s+arkhe-verify-core\s+--example\s+afir_retrieval_vectors/,
    'scripts/verify-afir-wsl.ps1 must not invoke nonexistent arkhe-verify-core example afir_retrieval_vectors',
  );
  assert.equal(
    script.includes('verification/vectors/afir/afir-retrieval-v1.json'),
    false,
    'scripts/verify-afir-wsl.ps1 must not reference nonexistent verification/vectors/afir/afir-retrieval-v1.json',
  );

  assert.match(
    script,
    /cargo\s+test\s+--locked\s+--offline\s+-p\s+arkhe-afir\s+-p\s+arkhe-verify-core\s+-p\s+arkhe-verify-cli\s+-p\s+arkhe-verify-wasm/,
    'scripts/verify-afir-wsl.ps1 must test arkhe-afir, arkhe-verify-core, arkhe-verify-cli and arkhe-verify-wasm',
  );
  assert.match(
    script,
    /cargo\s+test\s+--locked\s+--offline\s+-p\s+arkhe-verify-core\s+--features\s+rbb-pqc\s+--test\s+unified_golden_vectors/,
    'scripts/verify-afir-wsl.ps1 must run arkhe-verify-core unified_golden_vectors with rbb-pqc',
  );
  assert.match(
    script,
    /cargo\s+run\s+--locked\s+--offline\s+--quiet\s+-p\s+arkhe-afir\s+--example\s+afir_retrieval_vectors/,
    'scripts/verify-afir-wsl.ps1 must run afir_retrieval_vectors example from arkhe-afir',
  );
  assert.match(
    script,
    /"status".*"PASS"/,
    'scripts/verify-afir-wsl.ps1 must validate status == PASS in afir_retrieval_vectors output',
  );
  assert.match(
    script,
    /"signed_wire_bytes".*3449/,
    'scripts/verify-afir-wsl.ps1 must validate signed_wire_bytes == 3449 in afir_retrieval_vectors output',
  );
  assert.match(
    script,
    /sha256sum\s+tests\/vectors\/afir_mldsa65_v1\.json\s+tests\/vectors\/akg_unified_v1\.json/,
    'scripts/verify-afir-wsl.ps1 must checksum canonical vectors tests/vectors/afir_mldsa65_v1.json and tests/vectors/akg_unified_v1.json',
  );

  assert.ok(
    readme.includes('rafael-arkhe/arkhe-chain'),
    'ops/verification/wsl/README.md must reference canonical repository rafael-arkhe/arkhe-chain',
  );
  for (const crate of ['arkhe-afir', 'arkhe-verify-core', 'arkhe-verify-cli', 'arkhe-verify-wasm']) {
    assert.ok(
      readme.includes(crate),
      `ops/verification/wsl/README.md must document canonical crate ${crate}`,
    );
  }
  assert.ok(
    readme.includes('tests/vectors/afir_mldsa65_v1.json') &&
      readme.includes('tests/vectors/akg_unified_v1.json'),
    'ops/verification/wsl/README.md must document canonical vectors tests/vectors/afir_mldsa65_v1.json and tests/vectors/akg_unified_v1.json',
  );
  assert.equal(
    readme.includes('afir-retrieval-v1.json'),
    false,
    'ops/verification/wsl/README.md must not reference obsolete afir-retrieval-v1.json',
  );
});

test('Makefile raiz expõe pipeline de 7 estágios (1–6 + pipeline-local) e arkhe-tests.yml declara cache por lockfile', () => {
  const makefilePath = resolve(REPO_ROOT, 'Makefile');
  assert.ok(existsSync(makefilePath), 'Makefile canônico deve existir na raiz do repositório');

  const makefile = readFileSync(makefilePath, 'utf8');
  const requiredTargets = [
    'bootstrap',
    'validate',
    'compile',
    'test',
    'package',
    'verify',
    'install',
    'pipeline-local',
  ];

  const phonyLine = makefile.match(/^\.PHONY:\s*(.+)$/m);
  assert.ok(phonyLine, 'Makefile deve declarar .PHONY com os estágios do pipeline');
  for (const target of requiredTargets) {
    assert.match(
      phonyLine[1],
      new RegExp(`\\b${target}\\b`),
      `Makefile .PHONY deve declarar o alvo '${target}'`,
    );
    assert.match(
      makefile,
      new RegExp(`^${target}:`, 'm'),
      `Makefile deve definir a regra '${target}:'`,
    );
  }

  const bootstrapBlockMatch = makefile.match(/^bootstrap:[^\n]*\n((?:\t[^\n]*\n?)+)/m);
  assert.ok(bootstrapBlockMatch, 'Makefile deve definir receita não vazia para o alvo bootstrap:');
  const bootstrapRecipe = bootstrapBlockMatch[1];
  assert.match(
    bootstrapRecipe,
    /cargo\s+\$\(CARGO_TOOLCHAIN\)\s+fetch\s+--manifest-path\s+\$\(CARGO_MANIFEST\)\s+--locked/,
    'Alvo bootstrap deve executar cargo $(CARGO_TOOLCHAIN) fetch --manifest-path $(CARGO_MANIFEST) --locked',
  );
  assert.match(
    bootstrapRecipe,
    /npm\s+--prefix\s+arkhe\s+ci\s+--ignore-scripts\s+--no-audit\s+--no-fund/,
    'Alvo bootstrap deve executar npm --prefix arkhe ci --ignore-scripts --no-audit --no-fund',
  );
  assert.match(
    makefile,
    /^VENV_DIR\s*:=\s*arkhe\/\.venv\b/m,
    'Makefile deve definir VENV_DIR := arkhe/.venv',
  );
  assert.match(
    bootstrapRecipe,
    /\[\s*!\s*-x\s+\$\(VENV_PYTHON\)\s*\][\s\S]*\$\(PYTHON\)\s+-m\s+venv\s+\$\(VENV_DIR\)/,
    'Alvo bootstrap deve criar arkhe/.venv ($(VENV_DIR)) de forma idempotente quando $(VENV_PYTHON) não existir',
  );
  assert.match(
    bootstrapRecipe,
    /\$\(VENV_PYTHON\)\s+-m\s+pip\s+install\s+-r\s+arkhe\/python\/requirements\.txt/,
    'Alvo bootstrap deve instalar arkhe/python/requirements.txt em arkhe/.venv de forma idempotente',
  );

  const rootReadme = readFileSync(resolve(REPO_ROOT, 'README.md'), 'utf8');
  assert.match(
    rootReadme,
    /\bmake\s+bootstrap\b/,
    'README.md deve documentar make bootstrap',
  );
  assert.match(
    rootReadme,
    /\bmake\s+pipeline-local\b/,
    'README.md deve documentar make pipeline-local',
  );

  assert.match(
    makefile,
    /^pipeline-local:\s*validate\s+compile\s+test\s+package\s+verify\s+install\b/m,
    'pipeline-local deve encadear os estágios fail-closed 1–6 em ordem (validate compile test package verify install)',
  );
  assert.match(makefile, /\bruff\b/, 'Estágio validate deve executar ruff');
  assert.match(makefile, /audit_guardrails\.py/, 'Estágio validate deve referenciar audit_guardrails.py');
  assert.match(makefile, /cargo[^\n]*clippy[^\n]*--locked/, 'Estágio validate deve executar cargo clippy --locked');
  assert.match(makefile, /cargo[^\n]*build[^\n]*--examples[^\n]*--locked/, 'Estágio compile deve executar cargo build --examples --locked');
  assert.match(makefile, /cargo[^\n]*test[^\n]*--locked/, 'Estágio test deve executar cargo test --locked');
  assert.match(makefile, /npm\s+--prefix\s+arkhe\s+test/, 'Estágio test deve executar npm --prefix arkhe test');
  assert.match(makefile, /arkhe\/custody\/evm-pilot\.mjs/, 'Estágio package deve executar arkhe/custody/evm-pilot.mjs');
  assert.match(makefile, /arkhe\/custody\/cli\.mjs\s+verify/, 'Estágio verify deve executar arkhe/custody/cli.mjs verify');
  assert.match(makefile, /arkhe\/custody\/benchmark\.mjs\s+1000/, 'Estágio verify deve executar arkhe/custody/benchmark.mjs 1000');
  assert.match(makefile, /arkhe\/run-tests\.sh/, 'Estágio verify deve reutilizar arkhe/run-tests.sh');
  assert.match(
    makefile,
    /npm\s+--prefix\s+arkhe\s+ci\s+--ignore-scripts\s+--no-audit\s+--no-fund/,
    'Estágio install deve executar npm --prefix arkhe ci --ignore-scripts --no-audit --no-fund',
  );
  assert.doesNotMatch(
    makefile,
    /^\s*export\s+ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=/m,
    'Makefile não deve exportar globalmente ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS',
  );

  const workflowPath = resolve(REPO_ROOT, '.github/workflows/arkhe-tests.yml');
  const workflow = readFileSync(workflowPath, 'utf8');

  const rustCacheMatches = workflow.match(/uses:\s*Swatinem\/rust-cache@[0-9a-f]{40}\b/g) ?? [];
  assert.equal(
    rustCacheMatches.length,
    2,
    'arkhe-tests.yml deve declarar Swatinem/rust-cache fixado por SHA-40 nos jobs Windows e Linux',
  );

  const rustWorkspaceMatches = workflow.match(/workspaces:\s*['"]?arkhe\/protocol\b/g) ?? [];
  assert.equal(
    rustWorkspaceMatches.length,
    2,
    'arkhe-tests.yml deve apontar workspaces do rust-cache para arkhe/protocol nos jobs Windows e Linux',
  );

  const npmCacheMatches = workflow.match(/cache:\s*['"]?npm['"]?/g) ?? [];
  assert.equal(
    npmCacheMatches.length,
    2,
    'arkhe-tests.yml deve declarar cache: npm no setup-node nos jobs Windows e Linux',
  );
  const npmLockMatches = workflow.match(/cache-dependency-path:\s*['"]?arkhe\/package-lock\.json['"]?/g) ?? [];
  assert.equal(
    npmLockMatches.length,
    2,
    'arkhe-tests.yml deve travar cache npm em arkhe/package-lock.json nos jobs Windows e Linux',
  );

  const pipCacheMatches = workflow.match(/cache:\s*['"]?pip['"]?/g) ?? [];
  assert.equal(
    pipCacheMatches.length,
    2,
    'arkhe-tests.yml deve declarar cache: pip no setup-python nos jobs Windows e Linux',
  );
  const pipReqMatches = workflow.match(/cache-dependency-path:\s*['"]?arkhe\/python\/requirements\.txt['"]?/g) ?? [];
  assert.equal(
    pipReqMatches.length,
    2,
    'arkhe-tests.yml deve travar cache pip em arkhe/python/requirements.txt nos jobs Windows e Linux',
  );
});

test('workflows em .github/workflows fixam uses por SHA-40, declaram permissions read-only e mantêm architecture-registry-guard.yml e dora-metrics.yml com concurrency caller- e SHAs sincronizados', () => {
  const workflowsDir = resolve(REPO_ROOT, '.github/workflows');
  const workflowFiles = readdirSync(workflowsDir)
    .filter((file) => file.endsWith('.yml'))
    .sort();

  assert.ok(
    workflowFiles.length > 0,
    'Deve existir ao menos um arquivo .yml em .github/workflows/',
  );

  for (const file of workflowFiles) {
    const content = readFileSync(resolve(workflowsDir, file), 'utf8');

    const permissionsBlock = content.match(/^permissions:\s*\n((?:[ \t]+\S[^\n]*\n?)+)/m);
    assert.ok(
      permissionsBlock,
      `${file} deve declarar bloco permissions: no nível raiz do workflow`,
    );

    const permissionLines = permissionsBlock[1]
      .split(/\r?\n/)
      .map((line) => line.replace(/#.*$/, '').trim())
      .filter(Boolean);
    assert.ok(
      permissionLines.includes('contents: read'),
      `${file} deve declarar permissions: contents: read`,
    );
    for (const permLine of permissionLines) {
      assert.match(
        permLine,
        /^[a-z-]+:\s*read$/,
        `${file} deve manter permissões estritamente somente leitura (encontrado: ${permLine})`,
      );
    }
    assert.doesNotMatch(
      content,
      /^\s*(?:permissions:\s*write-all|[a-z-]+:\s*write)\b/m,
      `${file} não deve declarar permissões de escrita`,
    );

    const externalUses = [];
    for (const rawLine of content.split(/\r?\n/)) {
      const cleanLine = rawLine.replace(/#.*$/, '').trim();
      const usesMatch = cleanLine.match(/^(?:-\s*)?uses:\s*['"]?([^'"\s]+)['"]?$/);
      if (!usesMatch) continue;
      const target = usesMatch[1];
      if (!target.startsWith('./')) {
        externalUses.push(target);
      }
    }

    assert.ok(
      externalUses.length > 0,
      `${file} deve declarar ao menos um uses: externo fixado por SHA-40`,
    );
    for (const target of externalUses) {
      assert.match(
        target,
        /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_./-]+)?@[0-9a-f]{40}$/,
        `${file} deve fixar uses: externo por SHA hexadecimal de 40 caracteres (encontrado: ${target})`,
      );
    }
  }

  const extractCallerConcurrencyGroup = (content, file) => {
    const concurrencyBlock = content.match(/^concurrency:\s*\n((?:[ \t]+\S[^\n]*\n?)+)/m);
    assert.ok(concurrencyBlock, `${file} deve declarar bloco concurrency:`);
    const groupMatch = concurrencyBlock[1].match(/^[ \t]+group:\s*['"]?([^\n'"]+)['"]?\s*$/m);
    assert.ok(groupMatch, `${file} deve declarar concurrency.group`);
    const groupValue = groupMatch[1].replace(/#.*$/, '').trim();
    assert.match(
      groupValue,
      /^caller-/,
      `${file} deve declarar concurrency.group com prefixo caller- (encontrado: ${groupValue})`,
    );
    return groupValue;
  };

  const archGuardContent = readFileSync(
    resolve(workflowsDir, 'architecture-registry-guard.yml'),
    'utf8',
  );
  extractCallerConcurrencyGroup(archGuardContent, 'architecture-registry-guard.yml');
  const archUsesMatch = archGuardContent.match(
    /^[ \t]+uses:\s*rafael-arkhe\/arkhe-chain\/\.github\/workflows\/reusable-architecture-guard\.yml@([0-9a-f]{40})\b/m,
  );
  assert.ok(
    archUsesMatch,
    'architecture-registry-guard.yml deve fixar reusable-architecture-guard.yml por SHA de 40 caracteres',
  );
  const archRegistryRefMatch = archGuardContent.match(
    /^[ \t]+registry_ref:\s*['"]?([0-9a-f]{40})['"]?\s*(?:#.*)?$/m,
  );
  assert.ok(
    archRegistryRefMatch,
    'architecture-registry-guard.yml deve declarar with.registry_ref com SHA de 40 caracteres',
  );
  assert.equal(
    archUsesMatch[1],
    archRegistryRefMatch[1],
    'architecture-registry-guard.yml deve manter uses: e with.registry_ref sincronizados com o mesmo SHA-40',
  );
  assert.notEqual(
    archUsesMatch[1],
    'b3596f943b7dd21c582e5008553dad910736fe95',
    'architecture-registry-guard.yml não pode regredir para o SHA obsoleto b3596f943b7dd21c582e5008553dad910736fe95',
  );

  const doraContent = readFileSync(resolve(workflowsDir, 'dora-metrics.yml'), 'utf8');
  extractCallerConcurrencyGroup(doraContent, 'dora-metrics.yml');
  const doraUsesMatch = doraContent.match(
    /^[ \t]+uses:\s*rafael-arkhe\/arkhe\/\.github\/workflows\/reusable-dora-metrics\.yml@([0-9a-f]{40})\b/m,
  );
  assert.ok(
    doraUsesMatch,
    'dora-metrics.yml deve fixar reusable-dora-metrics.yml por SHA de 40 caracteres',
  );
  const doraHubRefMatch = doraContent.match(
    /^[ \t]+hub_ref:\s*['"]?([0-9a-f]{40})['"]?\s*(?:#.*)?$/m,
  );
  assert.ok(
    doraHubRefMatch,
    'dora-metrics.yml deve declarar with.hub_ref com SHA de 40 caracteres',
  );
  assert.equal(
    doraUsesMatch[1],
    doraHubRefMatch[1],
    'dora-metrics.yml deve manter uses: e with.hub_ref sincronizados com o mesmo SHA-40',
  );
  assert.notEqual(
    doraUsesMatch[1],
    '9dc3988da0b2cde7984c13772c49f4559d088250',
    'dora-metrics.yml não pode regredir para o SHA obsoleto 9dc3988da0b2cde7984c13772c49f4559d088250',
  );
});

const DORA_USES_RE =
  /^[ \t]+uses:\s*rafael-arkhe\/arkhe\/\.github\/workflows\/reusable-dora-metrics\.yml@([0-9a-f]{40})\b/m;
const DORA_HUB_REF_RE = /^[ \t]+hub_ref:\s*['"]?([0-9a-f]{40})['"]?\s*(?:#.*)?$/m;
const DENYLIST_DORA_SHAS = new Set([
  '9dc3988da0b2cde7984c13772c49f4559d088250',
  'da5bb1e39158a8cec5cb6ea2aff2dd05344d6c49',
]);

test('test_dora_workflow_pin_matches_hub_ref_and_excludes_buggy_revision', () => {
  const workflowPath = resolve(REPO_ROOT, '.github/workflows/dora-metrics.yml');
  assert.ok(existsSync(workflowPath), `Workflow ausente: ${workflowPath}`);
  const content = readFileSync(workflowPath, 'utf8');

  const usesMatch = content.match(DORA_USES_RE);
  assert.ok(
    usesMatch,
    'dora-metrics.yml deve fixar reusable-dora-metrics.yml por SHA hexadecimal completo de 40 caracteres',
  );
  const hubRefMatch = content.match(DORA_HUB_REF_RE);
  assert.ok(
    hubRefMatch,
    'dora-metrics.yml deve declarar with.hub_ref com SHA hexadecimal completo de 40 caracteres',
  );

  const usesSha = usesMatch[1];
  const hubRefSha = hubRefMatch[1];
  assert.equal(
    usesSha,
    hubRefSha,
    `Drift detectado em dora-metrics.yml: uses@${usesSha} != hub_ref=${hubRefSha}`,
  );
  assert.equal(
    DENYLIST_DORA_SHAS.has(usesSha),
    false,
    `dora-metrics.yml referencia SHA DORA obsoleto com viés multi-workflow: ${usesSha}`,
  );
});

const CBOR_CORPUS_DIR_REL = 'docs/contracts/vectors/arkhe-polyglot-cbor-corpus-v0.1';
const CBOR_CORPUS_SSOT_REPO = 'rafael-arkhe/arkhe-os';
const CBOR_CORPUS_SSOT_REF =
  'rafael-arkhe/arkhe-os#538@5f8dad4d8909d1e56a25f77ad8cd1ee557ba2539';
const CBOR_CORPUS_AOS_VECTORS_REF =
  'rafael-arkhe/arkhe-os:docs/contracts/vectors/aos-cp-vectors-v0.1.json';
const CBOR_CORPUS_AOS_VECTORS_SHA256 =
  '187753cde13f297885bfa87de151adeb5d6142018fbe849489811f43030200d5';
const CBOR_CORPUS_AOS_CDDL_REF = 'rafael-arkhe/arkhe-os:docs/contracts/aos-core-v0.1.cddl';
const CBOR_CORPUS_AOS_CDDL_SHA256 =
  '256f2b8b2afe6ff326b3b443f5cdafdbcd544a81273b2213b8dd09fd1b924a5a';

const CBOR_CORPUS_REQUIRED_LOCKS = Object.freeze([
  'PARSERS_NOT_AUTHORIZED',
  'IMPLEMENTATION_NOT_AUTHORIZED',
  'TESTS_NOT_RUN',
  'HOMOLOGATION_NOT_ESTABLISHED',
  'FREEZE_NOT_AUTHORIZED',
]);

const CBOR_CORPUS_EXPECTED_FIXTURES = Object.freeze([
  // 15 fixtures positivas (ACCEPT)
  ['CBOR-V001', 'positive', 'a4010002170318180418ff', 11, 'baf952194ce5a1f53e2a2fa769196290a3ca23aeaa3f0f89ffe18da430b9e79d', 'ACCEPT', null, null],
  ['CBOR-V002', 'positive', 'a4011901000219ffff031a00010000041affffffff', 21, 'adeb8f03d3ba37dbb871e172fc37c046e6187cd04d9d101aa072caf8b973be99', 'ACCEPT', null, null],
  ['CBOR-V003', 'positive', 'a2011b0000000100000000021bffffffffffffffff', 21, '3de3db1ac8c5092116db3bf33844ff34a710e8d0aa5651d197679945d2e367f7', 'ACCEPT', null, null],
  ['CBOR-V004', 'positive', 'a601200227033704381805387f06397fff', 17, '8428fa79bf0a259e9be762d1ed945961067b0ee4656ff74c758c3e44b4689e1a', 'ACCEPT', null, null],
  ['CBOR-V005', 'positive', 'a2013a7fffffff023b7fffffffffffffff', 17, '8910e18fb89b959fd9d63e065eb4e67b228a8f860ee5eb61c63232891d9f7e16', 'ACCEPT', null, null],
  ['CBOR-V006', 'positive', 'a301f402f503f6', 7, '1b6c122009daf15ec73d7f4d92ae0674041dd35611e6b1aa2c20c2beb007a8d4', 'ACCEPT', null, null],
  ['CBOR-V007', 'positive', 'a2016002781f6170706c69636174696f6e2f616f732d6361706162696c6974792b63626f72', 37, 'e54a97c947454a29b8993486bec9006200bf566ae354a3767c030b91b3e7b2a5', 'ACCEPT', null, null],
  ['CBOR-V008', 'positive', 'a1017361c3a7c3a36f2d63616ec3b46e6963612dc3a9', 22, '8a696deff259668e3403af124fb4991e14efe9675497a6462b3b79de01e2f7e7', 'ACCEPT', null, null],
  ['CBOR-V009', 'positive', 'a101500194b1a0000170008000000000000001', 19, 'ca48ef829d16a9266ef5931e161d11da52a95d2783c34328cce760fe3324816a', 'ACCEPT', null, null],
  ['CBOR-V010', 'positive', 'a1015820e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 36, 'f718881bf15d2d89053939ece9a10607a7412098d10ccbb01685fe9da24cc67a', 'ACCEPT', null, null],
  ['CBOR-V011', 'positive', 'a50001010218180320042705', 12, '00f07f42e6f9156b7b48291f800dafeff018c001e95f1966553a002d4573fbcb', 'ACCEPT', null, null],
  ['CBOR-V012', 'positive', 'a301800284000118181901000382647265616466766572696679', 26, '6be3a792d5eea7f1ab9457439a062c6b7db8c4113b4bc3c68791b245567957d4', 'ACCEPT', null, null],
  ['CBOR-V013', 'positive', 'a3011b0000019b69684600021b0000019b69684600031b0000019b699f3480', 31, '4488f8e5a89a356a068ecc1fa16d4eef5ef656c6b5725ed3287a17d2e6806dfc', 'ACCEPT', null, null],
  ['CBOR-V014', 'positive', 'a3012703781f6170706c69636174696f6e2f616f732d6361706162696c6974792b63626f720446616f732d6b31', 45, 'e971540cf7e8b96642d772a89ea09a18b63be36e59f1a2bc0cef347bc3a0503a', 'ACCEPT', null, null],
  ['CBOR-V015', 'positive', 'a6016943424f522d56303131027141524b48452d43424f522d4331344e2d31037763616e6f6e6963616c2d696e742d6b65792d6f726465720466414343455054054ca5000101021818032004270506582000f07f42e6f9156b7b48291f800dafeff018c001e95f1966553a002d4573fbcb', 113, 'c006f38c81068d3777d91c2ff28bd8c0b92f2d9ac1c0a8dd7d0d59293d6c2bf6', 'ACCEPT', null, null],
  // 19 fixtures negativas (REJECT)
  ['CBOR-N001', 'negative', '9f0102ff', 4, '10042c3edefb97db7a72f24c6b7ea96c062e35a8b7c03b0185ff991ef98772b2', 'REJECT', 'ERR_CBOR_INDEFINITE_LENGTH', 'cbor_parser_syntax'],
  ['CBOR-N002', 'negative', 'a1616101', 4, 'eb989b4a620fd259ae02181bdab4fc3eb6dc6b45eb7322999bb1416bce318926', 'REJECT', 'ERR_CBOR_NON_INTEGER_MAP_KEY', 'cbor_parser_syntax'],
  ['CBOR-N003', 'negative', '1800', 2, '78a23af8da46b1b37e8767921a2d3f528fdc8eca37cea8aea775fd2b283d3776', 'REJECT', 'ERR_CBOR_NON_MINIMAL_INT', 'cbor_parser_syntax'],
  ['CBOR-N004', 'negative', '7800', 2, '14f825b2bbc32dd8d196367fa8776873069c12a8954d8da7513aa7704ddd09eb', 'REJECT', 'ERR_CBOR_NON_MINIMAL_LENGTH', 'cbor_parser_syntax'],
  ['CBOR-N005', 'negative', 'fb3ff0000000000000', 9, 'f3bffba2b0bbc80a1c4ba39c789bb8e1eef08dc2792e4beb0fbaff1369b7a035', 'REJECT', 'ERR_CBOR_FLOAT_FORBIDDEN', 'cbor_parser_syntax'],
  ['CBOR-N006', 'negative', '82f97e00f97c00', 7, '2831ef6b77a7561f1aa753d4346e377ac8b2db6aedf3b07426720eecc8382867', 'REJECT', 'ERR_CBOR_FLOAT_SPECIAL_FORBIDDEN', 'cbor_parser_syntax'],
  ['CBOR-N007', 'negative', 'f7', 1, '50868f20258bbc9cce0da2719e8654c108733dd2f663b8737c574ec0ead93eb3', 'REJECT', 'ERR_CBOR_SIMPLE_VALUE_FORBIDDEN', 'cbor_parser_syntax'],
  ['CBOR-N008', 'negative', '62fffe', 3, 'a1e572db6f261cf955f50e5f238ff2b1d1499b9be33ef6afa9dfcbe2042f9383', 'REJECT', 'ERR_CBOR_INVALID_UTF8', 'cbor_parser_syntax'],
  ['CBOR-N009', 'negative', '6365cc81', 4, 'daf8719f463a8018c94c6e70fdef01d6358ca282c10e781a52be5923beaa8a8a', 'REJECT', 'ERR_CBOR_NON_NFC_UTF8', 'cbor_parser_syntax'],
  ['CBOR-N010', 'negative', 'a201010102', 5, 'c54bc636361c1c2b3c5ae000daaff6ed420ec5d31fc4e54af4426b0ba8da0191', 'REJECT', 'ERR_CBOR_DUPLICATE_MAP_KEY', 'cbor_parser_syntax'],
  ['CBOR-N011', 'negative', 'a202010102', 5, '47a131922938021285077511c54a9a4c5627d7d7d101df42b53528a23cdedff7', 'REJECT', 'ERR_CBOR_UNSORTED_MAP_KEYS', 'cbor_parser_syntax'],
  ['CBOR-N012', 'negative', 'd28440a04040', 6, '4b4254586399c38b45cb8558093253433fd1136be2447c75fa914fa99383a549', 'REJECT', 'ERR_CBOR_TAG_FORBIDDEN', 'cbor_parser_syntax'],
  ['CBOR-N013', 'negative', '0102', 2, 'a12871fee210fb8619291eaea194581cbd2531e4b23759d225f6806923f63222', 'REJECT', 'ERR_CBOR_TRAILING_BYTES', 'cbor_parser_syntax'],
  ['CBOR-N014', 'negative', '440102', 3, 'f2db57d50599cc76a078bc76e707dad0e4c271d77143a0e26dba041368c1f993', 'REJECT', 'ERR_CBOR_TRUNCATED_INPUT', 'cbor_parser_syntax'],
  ['CBOR-N015', 'negative', 'a101f5', 3, '93aa01564560af8f8342363476740734e97c7d523d17e1b4f8cf616b38ebe466', 'REJECT', 'ERR_SCHEMA_TYPE_MISMATCH_BOOL_AS_INT', 'schema_profile_validation'],
  ['CBOR-N016', 'negative', 'a2010118636a756e6578706563746564', 16, '76ce6608def1ecf5280ba1e27c031b3b72aada0488f82cd1ce8da8e274ef6cfe', 'REJECT', 'ERR_SCHEMA_UNKNOWN_FIELD', 'schema_profile_validation'],
  ['CBOR-N017', 'negative', '81818181818181818181818181818181818181818181818181818181818181818100', 34, 'fd042da871e00a808667891ad5249c631acd89c5490d06c9ca8065a1bd3314f4', 'REJECT', 'ERR_SCHEMA_DEPTH_LIMIT_EXCEEDED', 'schema_profile_validation'],
  ['CBOR-N018', 'negative', 'a101190100', 5, 'e5d91d2e8865d6dc22f3b3905831d5611146e2c4d53721c7f87599296a5d37cc', 'REJECT', 'ERR_SCHEMA_INT_OUT_OF_RANGE', 'schema_profile_validation'],
  ['CBOR-N019', 'negative', 'a1011bffffffffffffffff', 11, 'b738efd5f6364dcdf4b684643932d98281c08c07750396aebd5bab5516cc7566', 'REJECT', 'ERR_SCHEMA_TIMESTAMP_OUT_OF_RANGE', 'schema_profile_validation'],
]);

function validatePolyglotCborCorpusGovernance({
  manifest,
  errorRegistry,
  traceability,
  generationReport,
  diskFilesByRelPath,
}) {
  const errors = [];

  if (manifest.package_id !== 'ARKHE-POLYGLOT-CBOR-CONFORMANCE-CORPUS-v0.1') {
    errors.push(`package_id inválido em manifest.json: ${manifest.package_id}`);
  }
  if (manifest.status !== 'FIXTURE_PACKAGE_DRAFT') {
    errors.push(`status inválido em manifest.json: ${manifest.status}`);
  }
  if (manifest.ssot_repository !== CBOR_CORPUS_SSOT_REPO) {
    errors.push(`ssot_repository inválido em manifest.json: ${manifest.ssot_repository}`);
  }
  if (manifest.ssot_reference !== CBOR_CORPUS_SSOT_REF) {
    errors.push(`ssot_reference inválido em manifest.json: ${manifest.ssot_reference}`);
  }

  for (const lockName of CBOR_CORPUS_REQUIRED_LOCKS) {
    if (manifest.governance_locks?.[lockName] !== true) {
      errors.push(`Trava de governança obrigatória ausente ou falsa em manifest.json: ${lockName}`);
    }
  }

  if (
    manifest.counts?.positive !== 15 ||
    manifest.counts?.negative !== 19 ||
    manifest.counts?.total !== 34
  ) {
    errors.push(`Contagem inválida em manifest.json: ${JSON.stringify(manifest.counts)}`);
  }

  if (
    manifest.reconciliation?.aos_cp_vectors_path !== CBOR_CORPUS_AOS_VECTORS_REF ||
    manifest.reconciliation?.aos_cp_vectors_sha256 !== CBOR_CORPUS_AOS_VECTORS_SHA256 ||
    manifest.reconciliation?.aos_core_cddl_path !== CBOR_CORPUS_AOS_CDDL_REF ||
    manifest.reconciliation?.aos_core_cddl_sha256 !== CBOR_CORPUS_AOS_CDDL_SHA256 ||
    manifest.reconciliation?.competing_standard_created !== false ||
    manifest.reconciliation?.existing_vectors_modified !== false
  ) {
    errors.push('Reconciliação com AOS-CBOR-C14N-1 em manifest.json violada ou incompleta.');
  }

  const manifestFixtures = Array.isArray(manifest.fixtures) ? manifest.fixtures : [];
  if (manifestFixtures.length !== 34) {
    errors.push(`manifest.json deve declarar exatamente 34 fixtures (encontrado: ${manifestFixtures.length})`);
  }

  const manifestById = new Map(manifestFixtures.map((entry) => [entry.id, entry]));
  for (const [
    id,
    classification,
    expectedHex,
    expectedByteLength,
    expectedSha256,
    expectedResult,
    expectedErrorCode,
    expectedErrorLayer,
  ] of CBOR_CORPUS_EXPECTED_FIXTURES) {
    const entry = manifestById.get(id);
    if (!entry) {
      errors.push(`Fixture ausente em manifest.json: ${id}`);
      continue;
    }
    const expectedPath = `fixtures/${classification}/${id}.cbor`;
    if (
      entry.path !== expectedPath ||
      entry.classification !== classification ||
      entry.hex !== expectedHex ||
      entry.byte_length !== expectedByteLength ||
      entry.sha256 !== expectedSha256 ||
      entry.expected_result !== expectedResult ||
      entry.expected_error_code !== expectedErrorCode ||
      entry.error_layer !== expectedErrorLayer
    ) {
      errors.push(`Metadados divergentes em manifest.json para ${id}`);
    }

    const rawBytes = diskFilesByRelPath.get(expectedPath);
    if (!rawBytes) {
      errors.push(`Arquivo binário ausente em disco: ${expectedPath}`);
      continue;
    }
    const actualHex = rawBytes.toString('hex');
    const actualSha256 = createHash('sha256').update(rawBytes).digest('hex');
    if (
      actualHex !== expectedHex ||
      rawBytes.length !== expectedByteLength ||
      actualSha256 !== expectedSha256
    ) {
      errors.push(
        `Divergência binária em ${expectedPath}: hex=${actualHex} len=${rawBytes.length} sha256=${actualSha256}`,
      );
    }
  }

  // Regra normativa obrigatória CBOR-N018
  const n018Amendment = manifest.normative_amendments?.['CBOR-N018'];
  if (
    !n018Amendment ||
    n018Amendment.expected_error_code !== 'ERR_SCHEMA_INT_OUT_OF_RANGE' ||
    n018Amendment.error_layer !== 'schema_profile_validation' ||
    n018Amendment.forbidden_error_layer !== 'cbor_parser_syntax'
  ) {
    errors.push('Correção normativa obrigatória CBOR-N018 ausente ou inválida em manifest.json.');
  }

  const syntaxIds = errorRegistry.layers?.cbor_parser_syntax?.fixture_ids ?? [];
  const schemaIds = errorRegistry.layers?.schema_profile_validation?.fixture_ids ?? [];
  if (syntaxIds.length !== 14 || syntaxIds.includes('CBOR-N018')) {
    errors.push('error-registry.json: cbor_parser_syntax deve conter 14 fixtures e nunca CBOR-N018.');
  }
  if (schemaIds.length !== 5 || !schemaIds.includes('CBOR-N018')) {
    errors.push('error-registry.json: schema_profile_validation deve conter 5 fixtures incluindo CBOR-N018.');
  }

  const n018Rule = (errorRegistry.normative_rules ?? []).find(
    (rule) => rule.rule_id === 'CBOR-N018-SCHEMA-LAYER-BOUNDARY',
  );
  if (
    !n018Rule ||
    n018Rule.fixture_id !== 'CBOR-N018' ||
    n018Rule.required_error_code !== 'ERR_SCHEMA_INT_OUT_OF_RANGE' ||
    n018Rule.required_error_layer !== 'schema_profile_validation' ||
    n018Rule.forbidden_error_layer !== 'cbor_parser_syntax'
  ) {
    errors.push('error-registry.json: regra normativa CBOR-N018-SCHEMA-LAYER-BOUNDARY inválida.');
  }

  const n018Trace = (traceability.fixture_traceability ?? []).find(
    (item) => item.fixture_id === 'CBOR-N018',
  );
  if (
    traceability.coverage_summary?.total_fixtures_mapped !== 34 ||
    (traceability.fixture_traceability ?? []).length !== 34 ||
    !n018Trace ||
    n018Trace.error_layer !== 'schema_profile_validation' ||
    n018Trace.normative_layer_classification !== 'schema_profile_validation' ||
    n018Trace.forbidden_layer_classification !== 'cbor_parser_syntax'
  ) {
    errors.push('traceability.json: mapeamento das 34 fixtures ou regra CBOR-N018 inválido.');
  }

  // Governança epistêmica estrita em generation-report.json (CORPUS-I04, CORPUS-I07)
  const reportLocks = new Set(generationReport.governance_locks ?? []);
  if (
    generationReport.execution_status !== 'NOT_RUN' ||
    generationReport.parsers_authorized !== false ||
    generationReport.implementation_authorized !== false ||
    generationReport.freeze_authorized !== false ||
    generationReport.homologation_status !== 'NOT_ESTABLISHED' ||
    !Array.isArray(generationReport.parser_runs) ||
    generationReport.parser_runs.length !== 0 ||
    !Array.isArray(generationReport.interop_results) ||
    generationReport.interop_results.length !== 0 ||
    generationReport.fixture_counts?.positive !== 15 ||
    generationReport.fixture_counts?.negative !== 19 ||
    generationReport.fixture_counts?.total !== 34 ||
    !CBOR_CORPUS_REQUIRED_LOCKS.every((lockName) => reportLocks.has(lockName))
  ) {
    errors.push(
      'generation-report.json viola travas de não-autorização ou estado NOT_RUN / parser_runs=[] / interop_results=[].',
    );
  }

  return { ok: errors.length === 0, errors };
}

test('test_arkhe_polyglot_cbor_conformance_corpus_v0_1_mirror_integrity_and_governance', () => {
  const corpusRoot = resolve(REPO_ROOT, CBOR_CORPUS_DIR_REL);
  assert.ok(
    existsSync(corpusRoot),
    `Pacote de fixtures obrigatório ausente: ${CBOR_CORPUS_DIR_REL}`,
  );

  const readJson = (fileName) => {
    const filePath = resolve(corpusRoot, fileName);
    assert.ok(existsSync(filePath), `Arquivo JSON obrigatório ausente: ${fileName}`);
    return JSON.parse(readFileSync(filePath, 'utf8'));
  };

  const manifest = readJson('manifest.json');
  const errorRegistry = readJson('error-registry.json');
  const traceability = readJson('traceability.json');
  const generationReport = readJson('generation-report.json');

  const posFiles = readdirSync(resolve(corpusRoot, 'fixtures/positive'))
    .filter((name) => name.endsWith('.cbor'))
    .sort();
  const negFiles = readdirSync(resolve(corpusRoot, 'fixtures/negative'))
    .filter((name) => name.endsWith('.cbor'))
    .sort();

  assert.equal(posFiles.length, 15, 'Deve existir exatamente 15 fixtures positivas (.cbor)');
  assert.equal(negFiles.length, 19, 'Deve existir exatamente 19 fixtures negativas (.cbor)');
  assert.equal(posFiles.length + negFiles.length, 34, 'Total de fixtures .cbor deve ser 34');

  const diskFilesByRelPath = new Map();
  for (const name of posFiles) {
    const rel = `fixtures/positive/${name}`;
    diskFilesByRelPath.set(rel, readFileSync(resolve(corpusRoot, rel)));
  }
  for (const name of negFiles) {
    const rel = `fixtures/negative/${name}`;
    diskFilesByRelPath.set(rel, readFileSync(resolve(corpusRoot, rel)));
  }

  const validResult = validatePolyglotCborCorpusGovernance({
    manifest,
    errorRegistry,
    traceability,
    generationReport,
    diskFilesByRelPath,
  });
  assert.deepEqual(
    validResult.errors,
    [],
    `Falhas de integridade/governança no espelho CBOR:\n- ${validResult.errors.join('\n- ')}`,
  );

  // Verificação negativa fail-closed 1: corrupção de bytes em fixture deve falhar imediatamente
  const corruptedDisk = new Map(diskFilesByRelPath);
  corruptedDisk.set('fixtures/positive/CBOR-V001.cbor', Buffer.from('00', 'hex'));
  const corruptedResult = validatePolyglotCborCorpusGovernance({
    manifest,
    errorRegistry,
    traceability,
    generationReport,
    diskFilesByRelPath: corruptedDisk,
  });
  assert.equal(corruptedResult.ok, false, 'Corrupção binária de fixture deve falhar imediatamente');

  // Verificação negativa fail-closed 2: reclassificação indevida de CBOR-N018 para cbor_parser_syntax deve falhar
  const badLayerManifest = structuredClone(manifest);
  badLayerManifest.fixtures.find((item) => item.id === 'CBOR-N018').error_layer =
    'cbor_parser_syntax';
  const badLayerResult = validatePolyglotCborCorpusGovernance({
    manifest: badLayerManifest,
    errorRegistry,
    traceability,
    generationReport,
    diskFilesByRelPath,
  });
  assert.equal(
    badLayerResult.ok,
    false,
    'Classificação de CBOR-N018 em cbor_parser_syntax deve falhar imediatamente',
  );

  // Verificação negativa fail-closed 3: violação de PARSERS_NOT_AUTHORIZED ou simulação em generation-report.json deve falhar
  const badReport = structuredClone(generationReport);
  badReport.execution_status = 'COMPLETED';
  badReport.parser_runs = [{ language: 'rust', status: 'simulated' }];
  const badReportResult = validatePolyglotCborCorpusGovernance({
    manifest,
    errorRegistry,
    traceability,
    generationReport: badReport,
    diskFilesByRelPath,
  });
  assert.equal(
    badReportResult.ok,
    false,
    'Simulação de execução de parser em generation-report.json deve falhar imediatamente',
  );
});