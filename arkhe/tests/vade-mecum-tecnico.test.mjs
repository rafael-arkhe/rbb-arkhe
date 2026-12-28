import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));

export const VADE_MECUM_CONTRACT = Object.freeze({
  documentPath: 'arkhe/docs/VADE-MECUM-TECNICO.md',
  consolidatedRemovedDocs: Object.freeze(['arkhe/docs/ROTEIRO-EXECUCAO-LOCAL.md']),
  requiredPointers: Object.freeze([
    { file: 'README.md', expectedLink: 'arkhe/docs/VADE-MECUM-TECNICO.md' },
    { file: 'arkhe/README.md', expectedLink: 'docs/VADE-MECUM-TECNICO.md' },
  ]),
  requiredWitnessPolicyTokens: Object.freeze([
    'WitnessPolicy',
    'verify_attested_checkpoint_with_policy',
  ]),
  requiredWitnessPolicyDocs: Object.freeze([
    'README.md',
    'arkhe/README.md',
    'arkhe/docs/VADE-MECUM-TECNICO.md',
  ]),
  requiredSections: Object.freeze([
    {
      id: 'protocolo-arkhe-evidence-3',
      label: 'Protocolo arkhe-evidence/3',
      headingPattern: /^##\s+.*arkhe-evidence\/3/im,
    },
    {
      id: 'custodia',
      label: 'Custódia (CLI, outbox store e garantias fail-closed)',
      headingPattern: /^##\s+.*Custódia/im,
    },
    {
      id: 'contratos',
      label: 'Contratos on-chain e interfaces de ancoragem',
      headingPattern: /^##\s+.*Contratos/im,
    },
    {
      id: 'comandos-locais-makefile',
      label: 'Comandos locais e Makefile',
      headingPattern: /^##\s+.*(?:Comandos locais|Makefile)/im,
    },
    {
      id: 'governanca-rbb',
      label: 'Governança RBB, pt-BR Governance, guardrails de CI e arquitetura canônica',
      headingPattern: /^##\s+.*Governança RBB/im,
    },
  ]),
  requiredMakeTargets: Object.freeze([
    'bootstrap',
    'validate',
    'compile',
    'test',
    'package',
    'verify',
    'install',
    'pipeline-local',
  ]),
  // Termos pt-PT bloqueados pelo glossário canônico (montados dinamicamente para não acionar léxico no teste).
  forbiddenPtPtTerms: Object.freeze([
    'fich' + 'eiro',
    'fich' + 'eiros',
    'regi' + 'sto',
    'regi' + 'stos',
    'arte' + 'facto',
    'arte' + 'factos',
    'con' + 'trolo',
    'con' + 'trolos',
    'utili' + 'zador',
    'utili' + 'zadores',
    'sec' + 'ção',
    'sec' + 'ções',
    'ac' + 'ção',
    'ac' + 'ções',
    'actua' + 'lizar',
    'actua' + 'lização',
  ]),
  ephemeralAllowedPaths: Object.freeze([
    'arkhe/test-results',
    'arkhe/.venv',
    'arkhe/protocol/target',
  ]),
});

export function parseMakefileTargets(makefileContent) {
  const targets = new Set();
  for (const line of makefileContent.split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z0-9_.-]+)\s*:/);
    if (!match) continue;
    const name = match[1];
    if (name.startsWith('.')) continue;
    targets.add(name);
  }
  return targets;
}

function slugifyHeading(text) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[`*_~]/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-');
}

function collectHeadingSlugs(markdown) {
  const slugs = new Set();
  let inFence = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const headingMatch = line.match(/^#{1,6}\s+(.+)$/);
    if (headingMatch) {
      slugs.add(slugifyHeading(headingMatch[1]));
    }
  }
  return slugs;
}

function stripFencedCodeBlocks(markdown) {
  return markdown.replace(/```[\s\S]*?```/g, '');
}

function isEphemeralAllowed(normalizedPath) {
  return VADE_MECUM_CONTRACT.ephemeralAllowedPaths.some(
    (prefix) => normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`),
  );
}

export function validateVadeMecumDocument(
  content,
  {
    repoRoot = REPO_ROOT,
    documentRelPath = VADE_MECUM_CONTRACT.documentPath,
    makefileTargets,
  } = {},
) {
  const errors = [];
  if (typeof content !== 'string' || content.trim().length === 0) {
    return { ok: false, errors: ['Documento do Vade Mecum Técnico está vazio ou ausente.'] };
  }

  const targets =
    makefileTargets ?? parseMakefileTargets(readFileSync(resolve(repoRoot, 'Makefile'), 'utf8'));
  const docAbsPath = resolve(repoRoot, documentRelPath);
  const docDir = dirname(docAbsPath);

  // 1. Seções obrigatórias
  for (const section of VADE_MECUM_CONTRACT.requiredSections) {
    if (!section.headingPattern.test(content)) {
      errors.push(`Seção obrigatória ausente: ${section.label} (${section.id})`);
    }
  }

  // 2. Links Markdown relativos e âncoras internas
  const headingSlugs = collectHeadingSlugs(content);
  const proseWithoutFences = stripFencedCodeBlocks(content);
  const linkRegex = /(?<!!)\[[^\]]+\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  for (const match of proseWithoutFences.matchAll(linkRegex)) {
    const rawTarget = match[1].trim();
    if (
      rawTarget.startsWith('http://') ||
      rawTarget.startsWith('https://') ||
      rawTarget.startsWith('mailto:')
    ) {
      continue;
    }
    if (rawTarget.startsWith('#')) {
      const anchor = decodeURIComponent(rawTarget.slice(1)).toLowerCase();
      if (!headingSlugs.has(anchor)) {
        errors.push(`Âncora interna quebrada no Vade Mecum: ${rawTarget}`);
      }
      continue;
    }
    const [filePart] = rawTarget.split('#');
    if (!filePart) continue;
    const resolvedPath = resolve(docDir, decodeURIComponent(filePart));
    const relFromRoot = relative(repoRoot, resolvedPath).replace(/\\/g, '/');
    if (relFromRoot.startsWith('..')) {
      errors.push(`Link relativo escapa da raiz do repositório: ${rawTarget}`);
      continue;
    }
    if (!existsSync(resolvedPath)) {
      errors.push(`Link relativo quebrado (destino inexistente): ${rawTarget} -> ${relFromRoot}`);
    }
  }

  // 3. Caminhos do repositório citados em código inline (crases)
  const repoPathPattern =
    /^(?:arkhe\/|\.github\/|contracts\/|governanca\/|documentos\/|arquitetura\/|artefatos\/|ops\/|scripts\/|src\/|verification\/)[A-Za-z0-9._/-]+$|^(?:Makefile|AGENTS\.md|README\.md|README-RBB\.md|\.pre-commit-config\.yaml)$/;
  const inlineCodeRegex = /`([^`\r\n]+)`/g;
  for (const match of proseWithoutFences.matchAll(inlineCodeRegex)) {
    const token = match[1].trim();
    if (token.includes(' ') || token.includes('*') || token.includes('<') || token.includes('{')) {
      continue;
    }
    if (!repoPathPattern.test(token)) continue;
    const normalized = token.replace(/\/+$/, '');
    if (isEphemeralAllowed(normalized)) continue;
    const diskPath = resolve(repoRoot, normalized);
    if (!existsSync(diskPath)) {
      errors.push(`Caminho de repositório inexistente citado em crases: ${token}`);
    }
  }

  // 4. Alvos `make <alvo>` citados no Vade Mecum
  const citedMakeTargets = new Set();
  const makeRegex = /\bmake\s+([a-zA-Z0-9_.-]+)\b/g;
  for (const match of content.matchAll(makeRegex)) {
    const targetName = match[1];
    citedMakeTargets.add(targetName);
    if (!targets.has(targetName)) {
      errors.push(`Alvo 'make ${targetName}' citado no Vade Mecum não existe no Makefile.`);
    }
  }
  for (const requiredTarget of VADE_MECUM_CONTRACT.requiredMakeTargets) {
    if (!citedMakeTargets.has(requiredTarget)) {
      errors.push(`Alvo obrigatório 'make ${requiredTarget}' não foi documentado no Vade Mecum.`);
    }
  }

  // 5. Conformidade pt-BR (ausência de termos pt-PT proibidos fora de blocos de código)
  for (const term of VADE_MECUM_CONTRACT.forbiddenPtPtTerms) {
    const regex = new RegExp(`\\b${term}\\b`, 'iu');
    if (regex.test(proseWithoutFences)) {
      errors.push(`Termo pt-PT proibido encontrado no Vade Mecum: '${term}'.`);
    }
  }
  const ptBrMarkers = /\b(?:evidências|custódia|verificação|governança|repositório|contratos)\b/i;
  if (!ptBrMarkers.test(proseWithoutFences)) {
    errors.push('Documento não apresenta vocabulário técnico esperado em pt-BR.');
  }

  // 6. Sincronização obrigatória da política externa de testemunhas (WitnessPolicy)
  for (const token of VADE_MECUM_CONTRACT.requiredWitnessPolicyTokens) {
    if (!content.includes(token)) {
      errors.push(`Símbolo obrigatório de política de testemunhas ausente no Vade Mecum: '${token}'.`);
    }
  }

  return { ok: errors.length === 0, errors, citedMakeTargets: [...citedMakeTargets].sort() };
}

function buildMinimalValidVadeMecum() {
  return [
    '# Vade Mecum Técnico — Arkhe-RBB',
    '',
    'Compêndio de referência técnica em português do Brasil para evidências, custódia, contratos, verificação e governança do repositório.',
    '',
    '## 1. Protocolo `arkhe-evidence/3`',
    'Ver [header.rs](../protocol/src/rbb/header.rs), `arkhe/protocol/Cargo.toml`, `WitnessPolicy` e `verify_attested_checkpoint_with_policy`.',
    '',
    '## 2. Custódia',
    'Ver [cli.mjs](../custody/cli.mjs) e `arkhe/custody/outbox-store.mjs`.',
    '',
    '## 3. Contratos',
    'Ver [ArkheCheckpointAnchor.sol](../contracts/ArkheCheckpointAnchor.sol).',
    '',
    '## 4. Comandos locais e `Makefile`',
    'Execute `make bootstrap`, `make validate`, `make compile`, `make test`, `make package`, `make verify`, `make install` e `make pipeline-local`.',
    '',
    '## 5. Governança RBB',
    'Ver [AGENTS.md](../../AGENTS.md) e `.github/ptbr-guard.json`.',
  ].join('\n');
}

test('validador fail-closed rejeita ausência de seção obrigatória', () => {
  const broken = buildMinimalValidVadeMecum().replace('## 3. Contratos', '## 3. Outros');
  const result = validateVadeMecumDocument(broken);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((err) => err.includes('Contratos')));
});

test('validador fail-closed rejeita link relativo quebrado e caminho inexistente em crases', () => {
  const broken =
    buildMinimalValidVadeMecum() +
    '\nVer [inexistente](../nao-existe.md) e `arkhe/custody/arquivo-fantasma.mjs`.\n';
  const result = validateVadeMecumDocument(broken);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((err) => err.includes('Link relativo quebrado')));
  assert.ok(result.errors.some((err) => err.includes('arquivo-fantasma.mjs')));
});

test('validador fail-closed rejeita alvo make inexistente no Makefile', () => {
  const broken = buildMinimalValidVadeMecum() + '\nExecute `make deploy-imaginario`.\n';
  const result = validateVadeMecumDocument(broken);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((err) => err.includes('deploy-imaginario')));
});

test('validador fail-closed rejeita termos pt-PT proibidos pelo glossário canônico', () => {
  const forbiddenWord = 'fich' + 'eiro';
  const broken = buildMinimalValidVadeMecum() + `\nEste ${forbiddenWord} viola o padrão pt-BR.\n`;
  const result = validateVadeMecumDocument(broken);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((err) => err.includes('Termo pt-PT proibido')));
});

test('validador fail-closed rejeita ausência de sincronização de WitnessPolicy', () => {
  const broken = buildMinimalValidVadeMecum()
    .replace('WitnessPolicy', 'PoliticaGenerica')
    .replace('verify_attested_checkpoint_with_policy', 'verify_checkpoint');
  const result = validateVadeMecumDocument(broken);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((err) => err.includes('WitnessPolicy')));
  assert.ok(result.errors.some((err) => err.includes('verify_attested_checkpoint_with_policy')));
});

test('Vade Mecum Técnico em arkhe/docs/VADE-MECUM-TECNICO.md atende integralmente ao contrato fail-closed', () => {
  const docAbsPath = resolve(REPO_ROOT, VADE_MECUM_CONTRACT.documentPath);
  assert.ok(
    existsSync(docAbsPath),
    `Vade Mecum Técnico obrigatório ausente em ${VADE_MECUM_CONTRACT.documentPath}`,
  );

  const content = readFileSync(docAbsPath, 'utf8');
  const result = validateVadeMecumDocument(content, { repoRoot: REPO_ROOT });
  assert.deepEqual(
    result.errors,
    [],
    `Falhas de consistência no Vade Mecum Técnico:\n- ${result.errors.join('\n- ')}`,
  );

  for (const removedDoc of VADE_MECUM_CONTRACT.consolidatedRemovedDocs) {
    assert.equal(
      existsSync(resolve(REPO_ROOT, removedDoc)),
      false,
      `Guia fragmentado redundante deve permanecer removido após consolidação: ${removedDoc}`,
    );
  }

  for (const pointer of VADE_MECUM_CONTRACT.requiredPointers) {
    const pointerContent = readFileSync(resolve(REPO_ROOT, pointer.file), 'utf8');
    assert.ok(
      pointerContent.includes(pointer.expectedLink),
      `${pointer.file} deve apontar para o compêndio único (${pointer.expectedLink})`,
    );
  }

  for (const docRelPath of VADE_MECUM_CONTRACT.requiredWitnessPolicyDocs) {
    const docContent = readFileSync(resolve(REPO_ROOT, docRelPath), 'utf8');
    for (const token of VADE_MECUM_CONTRACT.requiredWitnessPolicyTokens) {
      assert.ok(
        docContent.includes(token),
        `${docRelPath} deve documentar '${token}' de forma sincronizada com arkhe/protocol/src/rbb/trust.rs`,
      );
    }
  }
});

function validateRelativeMarkdownLinks(content, docRelPath, repoRoot = REPO_ROOT) {
  const errors = [];
  const docAbsPath = resolve(repoRoot, docRelPath);
  const docDir = dirname(docAbsPath);
  const proseWithoutFences = stripFencedCodeBlocks(content);
  const linkRegex = /(?<!!)\[[^\]]+\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

  for (const match of proseWithoutFences.matchAll(linkRegex)) {
    const rawTarget = match[1].trim();
    if (
      rawTarget.startsWith('http://') ||
      rawTarget.startsWith('https://') ||
      rawTarget.startsWith('mailto:') ||
      rawTarget.startsWith('#')
    ) {
      continue;
    }
    const [filePart] = rawTarget.split('#');
    if (!filePart) continue;
    const resolvedPath = resolve(docDir, decodeURIComponent(filePart));
    const relFromRoot = relative(repoRoot, resolvedPath).replace(/\\/g, '/');
    if (relFromRoot.startsWith('..')) {
      errors.push(`Link relativo escapa da raiz do repositório em ${docRelPath}: ${rawTarget}`);
      continue;
    }
    if (!existsSync(resolvedPath)) {
      errors.push(
        `Link relativo quebrado em ${docRelPath} (destino inexistente): ${rawTarget} -> ${relFromRoot}`,
      );
    }
  }

  return errors;
}

test('arkhe/README.md e Vade Mecum Técnico sincronizam WitnessPolicy, verify_attested_checkpoint_with_policy e links relativos', () => {
  const arkheReadmePath = 'arkhe/README.md';
  const arkheReadme = readFileSync(resolve(REPO_ROOT, arkheReadmePath), 'utf8');
  const vadeMecum = readFileSync(resolve(REPO_ROOT, VADE_MECUM_CONTRACT.documentPath), 'utf8');

  assert.equal(
    arkheReadme.includes('D:\\arkhe'),
    false,
    'arkhe/README.md não deve conter referência ao caminho local Windows D:\\arkhe',
  );

  for (const symbol of ['WitnessPolicy', 'verify_attested_checkpoint_with_policy']) {
    assert.ok(
      arkheReadme.includes(symbol),
      `arkhe/README.md deve documentar ${symbol}`,
    );
    assert.ok(
      vadeMecum.includes(symbol),
      `arkhe/docs/VADE-MECUM-TECNICO.md deve documentar ${symbol}`,
    );
  }

  assert.ok(
    vadeMecum.includes('arkhe/protocol/tests/rbb_trust.rs'),
    'arkhe/docs/VADE-MECUM-TECNICO.md deve referenciar a suíte arkhe/protocol/tests/rbb_trust.rs',
  );

  const readmeLinkErrors = validateRelativeMarkdownLinks(arkheReadme, arkheReadmePath);
  assert.deepEqual(
    readmeLinkErrors,
    [],
    `Links relativos quebrados em ${arkheReadmePath}:\n- ${readmeLinkErrors.join('\n- ')}`,
  );
});

