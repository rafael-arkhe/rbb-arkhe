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


