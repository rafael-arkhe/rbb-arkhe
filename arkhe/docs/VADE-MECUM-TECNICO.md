# Vade Mecum Técnico — `rafael-arkhe/rbb-arkhe`

Compêndio único de referência técnica rápida em português do Brasil (`pt-BR`) para o repositório **`rafael-arkhe/rbb-arkhe`** (branch base `master`). Consolida o protocolo `arkhe-evidence/3`, o módulo de custódia fail-closed, os contratos on-chain e interfaces, os comandos locais do `Makefile` e os controles de governança RBB, `pt-BR Governance`, CI e arquitetura canônica.

> **Nota de escopo:** este compêndio substitui guias locais fragmentados (como o antigo `ROTEIRO-EXECUCAO-LOCAL.md`) e documenta exclusivamente artefatos, caminhos, contratos e comandos verificados no estado atual do repositório. Ele **não** cobre o Vade Mecum Jurídico-Normativo nem declara prontidão de produção ou homologação institucional na Rede Blockchain Brasil (RBB).

## Navegação rápida

- [1. Protocolo `arkhe-evidence/3`](#1-protocolo-arkhe-evidence3)
- [2. Custódia (`arkhe/custody/`)](#2-custódia-arkhecustody)
- [3. Contratos on-chain e interfaces de ancoragem](#3-contratos-on-chain-e-interfaces-de-ancoragem)
- [4. Comandos locais e `Makefile`](#4-comandos-locais-e-makefile)
- [5. Governança RBB, `pt-BR Governance`, guardrails de CI e arquitetura canônica](#5-governança-rbb-pt-br-governance-guardrails-de-ci-e-arquitetura-canônica)

---

## 1. Protocolo `arkhe-evidence/3`

O núcleo do candidato **`arkhe-evidence/3` (revisão 2)** reside na crate autocontida `arkhe-rbb-core` em [`arkhe/protocol/Cargo.toml`](../protocol/Cargo.toml), com código-fonte em [`arkhe/protocol/src/rbb/mod.rs`](../protocol/src/rbb/mod.rs), [`arkhe/protocol/src/rbb/header.rs`](../protocol/src/rbb/header.rs), [`arkhe/protocol/src/rbb/mmr.rs`](../protocol/src/rbb/mmr.rs) e [`arkhe/protocol/src/rbb/trust.rs`](../protocol/src/rbb/trust.rs).

### 1.1 Cabeçalho ABI e envelope híbrido

| Parâmetro | Valor canônico | Fonte verificada |
|---|---|---|
| Versão do protocolo (`protocol_version`) | `3` | `arkhe/protocol/src/rbb/header.rs` |
| Perfil criptográfico (`profile_id`) | `1` (Ed25519 AND ML-DSA-44) | `arkhe/protocol/src/rbb/header.rs` |
| Tamanho do cabeçalho ABI (`HEADER_LEN`) | `27 * 32 = 864` bytes estáticos | `arkhe/protocol/src/rbb/header.rs` |
| Tamanho do envelope ABI (`ENVELOPE_LEN`) | `3.488` bytes (`Header` + Ed25519 + ML-DSA-44) | `arkhe/protocol/src/rbb/header.rs` |
| Domínio do `checkpointId` (`DOMAIN`) | `AKG:CHECKPOINT:HEADER:v3\0` (Keccak-256) | `arkhe/protocol/src/rbb/header.rs` |
| Contexto FIPS 204 de checkpoint (`MLDSA_CONTEXT`) | `ARKHE_RBB_EVIDENCE_V3` | `arkhe/protocol/src/rbb/header.rs` |
| Contexto FIPS 204 de atestação (`ATTEST_CONTEXT`) | `ARKHE_RBB_ATTEST_V1` | `arkhe/protocol/src/rbb/trust.rs` |
| Assinatura Ed25519 | `64` bytes (`ed25519-dalek` `verify_strict`) | `arkhe/protocol/src/rbb/trust.rs` |
| Assinatura ML-DSA-44 | `2.420` bytes (chave pública `1.312` bytes via `arkhe-pqc-core`) | `arkhe/protocol/Cargo.toml` |

O decoder Rust em `arkhe/protocol/src/rbb/header.rs` aplica validação fail-closed estrita (`#[serde(deny_unknown_fields)]`): rejeita offsets, padding, larguras, flags, identificadores ou endereços zerados, intervalos de folhas inconsistentes (`first_leaf_index + batch_leaf_count != total_leaf_count`), predecessor inválido (`prev_present != (sequence > 1)`) e `source_kind == 2` sem `source_manifest_present`.

### 1.2 Acumulador MMR (BLAKE3) e provas

O perfil MMR em [`arkhe/protocol/src/rbb/mmr.rs`](../protocol/src/rbb/mmr.rs) é isolado de outros perfis MMR do ecossistema Arkhe e utiliza **BLAKE3** com separação explícita de domínios:

- Folha: `AKG:MMR:LEAF:v3\0 || index_u64be || record32`
- Nó interno: `AKG:MMR:NODE:v3\0 || left32 || right32`
- Bagging de picos (dobra à direita): `AKG:MMR:BAG:v3\0 || peak32 || bag32`
- Raiz vinculada à contagem: `AKG:MMR:ROOT:v3\0 || count_u64be || bag32`
- Identidade de perfil (`profile_digest()`): hash BLAKE3 do descritor `arkhe-rbb-mmr-v3:blake3-256;leaf=index-u64be+record32;node=left+right;bag=right-fold;root=count-u64be+bag;domains=AKG:MMR:{LEAF,NODE,BAG,ROOT}:v3:NUL`.

A biblioteca distingue verificação de **inclusão** (`mmr::verify`, limitada a no máximo `63` irmãos e `63` picos auxiliares) da verificação de **extensão** a partir de uma `Frontier` anterior autenticada.

### 1.3 Verificação offline (`TRUSTED_ATTESTATION`) e oráculo independente

- **Confiança fornecida pelo host:** [`arkhe/protocol/src/rbb/trust.rs`](../protocol/src/rbb/trust.rs) exige que chaves, `Keyset` e testemunhas cheguem por canal externo independente do pacote avaliado; o modo `TRUSTED_ATTESTATION` requer quórum mínimo de **3 entre 4 testemunhas** distintas com assinaturas híbridas válidas.
- **Política externa de testemunhas (`WitnessPolicy`):** `verify_attested_checkpoint_with_policy` em [`arkhe/protocol/src/rbb/trust.rs`](../protocol/src/rbb/trust.rs) aplica controles *fail-closed* adicionais sobre `WitnessPolicy` (`witnesses: BTreeMap<[u8; 32], ([u8; 32], Option<u64>)>` e `min_epoch: u64`), mantendo `Trust`/`Witness` retrocompatíveis e delegando a verificação híbrida a `verify_attested_checkpoint`:
  - **Separação institucional:** todas as testemunhas confiadas devem estar mapeadas na política externa (sem `org_id` zerado), pertencer a organizações distintas entre si (`Error::Quorum` em colisão) e ser distintas da organização emissora do checkpoint (`env.header.org_id`, retornando `Error::Binding`).
  - **Revogação de testemunhas:** votos de testemunhas revogadas em ou antes de `assessment.issued_at` são desconsiderados para o quórum mínimo de 3 votos elegíveis (`Error::Quorum` se restarem menos de 3), enquanto revogações estritamente posteriores preservam atestações históricas válidas.
  - **Anti-downgrade de época:** rejeita configurações ou avaliações com época inferior ao piso local (`trust.epoch < policy.min_epoch` ou `assessment.epoch < policy.min_epoch`, retornando `Error::Binding`). Coberto pelo teste negativo `witness_policy_wrapper_rejects_same_org_and_revoked_witness` em [`arkhe/protocol/tests/rbb_trust.rs`](../protocol/tests/rbb_trust.rs).
- **Vetores públicos e oráculo Python:** [`arkhe/fixtures/protocol-v3.json`](../fixtures/protocol-v3.json) é conferido de forma independente por [`arkhe/python/reference_vectors.py`](../python/reference_vectors.py) e pela suíte [`arkhe/python/test_reference_vectors.py`](../python/test_reference_vectors.py), validando ABI, Keccak-256 e 8 raízes MMR.
- **Testes Rust e exemplos:** [`arkhe/protocol/tests/rbb_protocol.rs`](../protocol/tests/rbb_protocol.rs), [`arkhe/protocol/tests/rbb_trust.rs`](../protocol/tests/rbb_trust.rs), [`arkhe/protocol/examples/rbb_sign_fixture.rs`](../protocol/examples/rbb_sign_fixture.rs) e [`arkhe/protocol/examples/custody_bridge.rs`](../protocol/examples/custody_bridge.rs).
- **Documentação de aprofundamento:** [Especificação Técnica v0.2](ARKHE-RBB-ESPECIFICACAO-TECNICA-v0.2.md), [Arquitetura v0.2](ARKHE-RBB-ARQUITETURA-v0.2.md) e [Revisão de Segurança](ARKHE-RBB-REVISAO-SEGURANCA-2026-10-28.md).

---

## 2. Custódia (`arkhe/custody/`)

O módulo experimental de reconciliação e custódia de evidências reside em [`arkhe/custody/README.md`](../custody/README.md) e implementa o formato canônico **`arkhe-custody/1`** descrito em [`arkhe/custody/SCHEMA.md`](../custody/SCHEMA.md) e validado em [`arkhe/custody/core.mjs`](../custody/core.mjs).

### 2.1 CLI de custódia (`arkhe/custody/cli.mjs`)

Subcomandos verificados em [`arkhe/custody/cli.mjs`](../custody/cli.mjs):

| Subcomando | Sintaxe | Comportamento fail-closed |
|---|---|---|
| `generate` | `node arkhe/custody/cli.mjs generate <PACOTE> <QUANTIDADE>` | Aceita apenas inteiro positivo estrito entre `1` e `1.000.000` (`CLI_INVALID_QUANTITY`) e grava via `atomicWriteFile`. |
| `trust-fixture` | `node arkhe/custody/cli.mjs trust-fixture <CONFIANCA>` | Exporta fixture de confiança externa (`testTrust()`) com chaves públicas SPKI DER de teste (nunca para produção). |
| `verify` | `node arkhe/custody/cli.mjs verify <PACOTE> <CONFIANCA>` | Rejeita symlinks e arquivos acima do limite (`RESOURCE_LIMIT_OR_FILE`), valida JSON canônico (`parseCanonical`), executa `replay(pkg, trust)` e, havendo `pkg.anchor.body.checkpoint`, aciona `verifyCheckpoint(pkg, trust)` via ponte Rust (`arkhe/custody/checkpoint.mjs`). |

### 2.2 Outbox store, WAL append-only e schema PostgreSQL

O módulo [`arkhe/custody/outbox-store.mjs`](../custody/outbox-store.mjs) implementa persistência local durável com WAL append-only e contrato SQL alinhado a [`arkhe/custody/outbox-schema.sql`](../custody/outbox-schema.sql):

- **Tabelas relacionais do contrato SQL (`arkhe/custody/outbox-schema.sql`):**
  - `custody_stream_state`: controla `(org_id, stream_id)`, `last_sequence`, `last_checkpoint_id`, `frontier_count`, `frontier_peaks` e `last_mmr_root`.
  - `custody_outbox_batches`: lotes selados com chave única `(org_id, stream_id, sequence)` e invariantes de fronteira MMR (`total_leaf_count = first_leaf_index + batch_leaf_count`).
  - `custody_outbox_events`: chave de idempotência `(org_id, stream_id, source_system, source_event_id, revision)` e `CHECK` obrigatório vinculando `EVIDENCE_GAP` a `gap_reason`.
- **Máquina de estados (`OUTBOX_STATES`):** `PENDING` -> `SEALED` -> `SUBMITTED` -> `CONFIRMED`, além de `EVIDENCE_GAP`.
- **Operações WAL (`WAL_PAYLOAD_KEYS`):** `ENQUEUE_EVENT`, `SEAL_BATCH`, `MARK_SUBMITTED`, `CONFIRM_BATCH` e `MARK_EVIDENCE_GAP`, cada entrada estritamente validada com chaves `["lsn", "op", "payload"]`.
- **Recuperação atômica e replay estrito:** `OutboxStore.open()` trunca atomicamente cauda parcial no final do WAL, enquanto corrupção no meio do arquivo (`WAL_MID_FILE_CORRUPTION`), descontinuidade de LSN (`WAL_LSN_DISCONTINUITY`), campos desconhecidos (`WAL_UNKNOWN_FIELD`) ou operação desconhecida (`WAL_UNKNOWN_OP`) abortam com `WalCorruptionError`.

### 2.3 Garantias fail-closed e limites operacionais

- **Anti-symlink e escrita atômica:** leitura usa `O_NOFOLLOW` + `lstatSync` (`OUTBOX_SYMLINK_REJECTED`) e gravação cria arquivo temporário seguido de `fsync` e `renameSync` (`atomicWriteFile`).
- **Limites de recursos (`LIMITS` em `arkhe/custody/core.mjs`):** `bytes <= 2 GiB`, `file <= 512 MiB`, `records <= 1.000.000`, `depth <= 16`, `string <= 4.096` caracteres ASCII imprimíveis; inteiros de domínio sempre como strings decimais canônicas (`BigInt`, nunca ponto flutuante).
- **Opt-in explícito de seeds de teste:** tanto o núcleo Rust (`require_local_test_seed_opt_in` em `arkhe/protocol/src/rbb/trust.rs`) quanto o piloto EVM (`arkhe/custody/evm-pilot.mjs`) exigem `ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=1` **e** `anchor_chain_id == 1337`. Sem o opt-in, a execução falha fechado (`LOCAL_TEST_SEEDS_DISABLED`). Em produção sem HSM/KMS configurado, `UnconfiguredProductionCustody` recusa qualquer assinatura.
- **Piloto EVM e benchmark:** [`arkhe/custody/evm-pilot.mjs`](../custody/evm-pilot.mjs) executa o fluxo sintético em EVM local (Ganache) e [`arkhe/custody/benchmark.mjs`](../custody/benchmark.mjs) mede reconciliação em memória (1.000 registros por fonte no pipeline padrão).

---

## 3. Contratos on-chain e interfaces de ancoragem

Os contratos Solidity experimentais do módulo Arkhe-RBB residem em `arkhe/contracts/` e são compilados com **`solc 0.8.30`** (alvo EVM **Shanghai**, **chain ID `1337`** em Ganache local nos testes [`arkhe/tests/evm.test.mjs`](../tests/evm.test.mjs) e [`arkhe/tests/custody-evm.test.mjs`](../tests/custody-evm.test.mjs)).

### 3.1 `ArkheCheckpointAnchor.sol`

Arquivo: [`arkhe/contracts/ArkheCheckpointAnchor.sol`](../contracts/ArkheCheckpointAnchor.sol).

- **Interface externa consumida:** `IArkheRegistry`, com `organization(bytes32 orgId)` e `keyset(bytes32 orgId, uint64 version)`.
- **Estruturas principais:** `Header` (27 campos estáticos idênticos ao `Header` Rust), `Stream` e `Record`.
- **Constante de domínio:** `DOMAIN_HASH = keccak256("AKG:CHECKPOINT:HEADER:v3\x00")`.
- **Funções públicas e externas:**
  - `streamKey(bytes32 org, bytes32 stream)` -> `keccak256(abi.encode(org, stream))`
  - `configureStream(org, stream, mmrProfile, sourceNetwork, policy, sourceKind)` (restrito a `admin`, proíbe reconfiguração silenciosa)
  - `pauseStream(bytes32 k, bool paused)` (restrito a `admin`)
  - `checkpointId(Header calldata h)` -> `keccak256(abi.encode(DOMAIN_HASH, h))`
  - `envelopeCommitment(Header calldata h, bytes calldata ed, bytes calldata ml)` -> `keccak256(abi.encode(h, ed, ml))`
  - `record(Header calldata h, bytes calldata ed, bytes calldata ml)` -> valida tamanhos (`ed.length == 64`, `ml.length == 2420`), idempotência histórica em reenvio idêntico, estado ativo do stream, operador autorizado no `IArkheRegistry`, validade temporal do `keyset`, compatibilidade de cadeia/gênese/endereços/política e continuidade estrita de sequência e folhas (`sequence == lastSequence + 1`, `prev_checkpoint_id == lastId`, `first_leaf_index == leafCount`).
- **Eventos e erros customizados:** `Recorded`, `StreamConfigured`, `StreamPaused`; erros `InvalidHeader()`, `Unauthorized()`, `SequenceConflict()` e `StreamInactive()`.
- **Fronteira de verificação:** `record(...)` atesta **Registro** por conta autorizada e guarda o compromisso do envelope; ele **não** verifica assinaturas ML-DSA-44 nem Ed25519 na EVM. **Confirmação** (recibo/bloco) e **Aceitação da evidência** (verificação híbrida + MMR + contexto de confiança externo) ocorrem fora da cadeia no verificador Rust.

### 3.2 `RegistryFixture.sol` e contrato OpenAPI auxiliar

- [`arkhe/contracts/fixtures/RegistryFixture.sol`](../contracts/fixtures/RegistryFixture.sol): fixture **exclusivamente de teste**, travada em `FIXTURE_CHAIN_ID = 1337` (`FixtureChainOnly()`), com `setOrg` e `setKeys` restritos ao `admin` de deploy. **Proibido em produção** (não possui governança, prova de posse nem ciclo de vida de chaves).
- [`contracts/gateway-qvac-openapi.yaml`](../../contracts/gateway-qvac-openapi.yaml): especificação OpenAPI auxiliar mantida na raiz em `contracts/`.

---

## 4. Comandos locais e `Makefile`

O [`Makefile`](../../Makefile) na raiz do repositório é a fonte canônica de execução local em Linux/Unix (fail-closed com `bash --norc --noprofile -euo pipefail -c`).

### 4.1 Alvos verificados do `Makefile`

| Comando | Estágio | O que executa |
|---|---|---|
| `make bootstrap` | Pré-aquecimento | `cargo fetch --locked`, `npm --prefix arkhe ci --ignore-scripts --no-audit --no-fund`, criação idempotente de `arkhe/.venv` com `arkhe/python/requirements.txt` e `node --check arkhe/custody/cli.mjs`. |
| `make validate` | Estágio 1 | Bloqueio do diretório órfão `arkhe-agi-p2p/`, `bash -n arkhe/run-tests.sh`, `cargo metadata`, `ruff check --select E9,F63,F7,F82 .`, scripts de guardrail do hub (`../arkhe` quando presente) e `cargo clippy --features rbb-pqc --lib --tests --examples --locked -- -D warnings`. |
| `make compile` | Estágio 2 | `cargo build --manifest-path arkhe/protocol/Cargo.toml --lib --examples --features rbb-pqc --locked`. |
| `make test` | Estágio 3 | `cargo test --manifest-path arkhe/protocol/Cargo.toml --features rbb-pqc --locked` e `npm --prefix arkhe test`. |
| `make package` | Estágio 4 | `cargo package --list --manifest-path arkhe/protocol/Cargo.toml --allow-dirty` e `ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=1 node arkhe/custody/evm-pilot.mjs`. |
| `make verify` | Estágio 5 | `ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=1 node arkhe/custody/cli.mjs verify arkhe/test-results/custody/package.json arkhe/test-results/custody/trust.json`, `node arkhe/custody/benchmark.mjs 1000` e `bash arkhe/run-tests.sh`. |
| `make install` | Estágio 6 | Instalação limpa (`npm --prefix arkhe ci --ignore-scripts --no-audit --no-fund`), verificação de `arkhe/.venv` (`eth_abi`, `Crypto`, `blake3`) e `node --check arkhe/custody/cli.mjs`. |
| `make pipeline-local` | Agregado (1–6) | Encadeia `validate compile test package verify install` em sequência fail-closed. |

### 4.2 Comandos diretos por camada

```bash
# Fluxo completo recomendado a partir da raiz
make bootstrap
make pipeline-local

# Runner standalone Linux/Unix (gera arkhe/test-results/results.json)
bash arkhe/run-tests.sh --install-node-dependencies

# Suíte Node.js (inclui install-contract, evm, custody, custody-evm, tether-recovery e vade-mecum-tecnico)
npm --prefix arkhe test

# Verificador automatizado deste Vade Mecum Técnico
node --test arkhe/tests/vade-mecum-tecnico.test.mjs

# Oráculo Python e testes unitários de vetores de referência
arkhe/.venv/bin/python arkhe/python/reference_vectors.py
arkhe/.venv/bin/python -m unittest discover -s arkhe/python -v

# Rust: testes e Clippy travados
cargo test --manifest-path arkhe/protocol/Cargo.toml --features rbb-pqc --locked
cargo clippy --manifest-path arkhe/protocol/Cargo.toml --features rbb-pqc --lib --tests --examples --locked -- -D warnings
```

- **Windows / PowerShell:** utilize [`arkhe/run-tests.ps1`](../run-tests.ps1) com `pwsh -NoProfile -File arkhe/run-tests.ps1 -InstallNodeDependencies`.
- **Build em diretório alternativo:** defina `ARKHE_RBB_FIXTURE_BIN` apontando para o binário `rbb_sign_fixture` caso `CARGO_TARGET_DIR` difira de `arkhe/protocol/target/debug/examples/`.
- **Relatório histórico de execução:** [EXECUCAO.md](EXECUCAO.md) e [TEST-RESULTS.json](TEST-RESULTS.json).

---

## 5. Governança RBB, `pt-BR Governance`, guardrails de CI e arquitetura canônica

### 5.1 Governança institucional herdada da RBB

O repositório preserva a documentação institucional e de operação da Rede Blockchain Brasil (fork de `RBBNet/rbb`):

- Apresentação institucional: [`README-RBB.md`](../../README-RBB.md) e visão geral do fork em [`README.md`](../../README.md).
- Comitê Executivo, Comitê Técnico e indicações: [`governanca/reunioes_comite_executivo/README.md`](../../governanca/reunioes_comite_executivo/README.md) e [`governanca/reunioes_comite_tecnico/README.md`](../../governanca/reunioes_comite_tecnico/README.md).
- Termos, modelos e atas institucionais: diretório `documentos/` e visão arquitetural RBB em [`arquitetura/README.md`](../../arquitetura/README.md).
- Genesis de referência QBFT (não modificado pelo Arkhe): [`artefatos/observer/genesis.json`](../../artefatos/observer/genesis.json).

### 5.2 Governança linguística (`pt-BR Governance`)

Conforme [`AGENTS.md`](../../AGENTS.md), toda documentação nova, guias operacionais e mensagens públicas devem estar em **português do Brasil (`pt-BR`)**:

- Configuração local: [`.github/ptbr-guard.json`](../../.github/ptbr-guard.json) (audita documentação Markdown e léxico em `.js`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.jsx`, inclusive arquivos de teste via `"includeTestsInLexicon": true`).
- Workflow de CI: [`.github/workflows/ptbr-governance.yml`](../../.github/workflows/ptbr-governance.yml) (job `ptbr-guard`).
- Execução local com clone irmão de `rafael-arkhe/arkhe` em `../arkhe`:

```bash
python3 ../arkhe/tools/scripts/ptbr_guard.py \
  --repo-root . \
  --config .github/ptbr-guard.json \
  --glossary ../arkhe/governance/ptbr-glossary.v1.json
```

### 5.3 Guardrails de CI, cadeia de suprimentos e `pre-commit`

Todos os workflows em `.github/workflows/` devem fixar `uses:` externos por **commit SHA completo de 40 caracteres**, declarar `permissions: contents: read` (estritamente somente leitura), usar `persist-credentials: false` em checkouts e manter o prefixo `caller-` nos grupos de concorrência dos workflows chamadores (verificado também por [`arkhe/tests/install-contract.test.mjs`](../tests/install-contract.test.mjs)):

| Workflow | Job principal | Finalidade |
|---|---|---|
| [`.github/workflows/arkhe-tests.yml`](../../.github/workflows/arkhe-tests.yml) | `execution` / `execution-linux` | Executa `arkhe/run-tests.ps1` (Windows) e `arkhe/run-tests.sh` (Linux) com caches travados por lockfile. |
| [`.github/workflows/ptbr-governance.yml`](../../.github/workflows/ptbr-governance.yml) | `ptbr-guard` | Auditoria de conformidade `pt-BR` e clareza epistêmica. |
| [`.github/workflows/guardrail-audit.yml`](../../.github/workflows/guardrail-audit.yml) | `guardrail-audit` | Auditoria do hub centralizado de guardrails e paridade com `AGENTS.md` e `.pre-commit-config.yaml`. |
| [`.github/workflows/workflow-lint.yml`](../../.github/workflows/workflow-lint.yml) | `workflow-lint` | Validação sintática e de higiene dos workflows GitHub Actions. |
| [`.github/workflows/workflow-permissions-guard.yml`](../../.github/workflows/workflow-permissions-guard.yml) | `workflow-permissions-guard` | Princípio do menor privilégio em `permissions:`. |
| [`.github/workflows/ci-supply-chain-guard.yml`](../../.github/workflows/ci-supply-chain-guard.yml) | `supply-chain-guard` | Segurança da cadeia de suprimentos de CI e pins por SHA-40. |
| [`.github/workflows/architecture-registry-guard.yml`](../../.github/workflows/architecture-registry-guard.yml) | `canonical-registry-guard` | Conformidade com o registro arquitetural canônico, Foundry e AST Solidity. |
| [`.github/workflows/dora-metrics.yml`](../../.github/workflows/dora-metrics.yml) | `dora-metrics` | Coleta agendada de métricas DORA do repositório. |

Os hooks locais ficam versionados em [`.pre-commit-config.yaml`](../../.pre-commit-config.yaml) (validáveis via `pre-commit validate-config` e `pre-commit run --all-files`).

### 5.4 Fronteiras de arquitetura canônica

- **Proibição de espelho órfão P2P:** o diretório `arkhe-agi-p2p/` nunca pode ser criado neste repositório (bloqueio fail-closed tanto no estágio `validate` do `Makefile` quanto nos jobs Windows/Linux de `.github/workflows/arkhe-tests.yml`). A pilha P2P canônica reside em `rafael-arkhe/arkhe-chain/p2p/`.
- **Dependência PQC canônica:** `arkhe-rbb-core` consome `arkhe-pqc-core` (revisão Git fixada em `arkhe/protocol/Cargo.toml`) em vez de duplicar primitivas ML-DSA localmente.
- **Proveniência verificável:** [`arkhe/PROVENANCE.json`](../PROVENANCE.json) tem integridade SHA-256 verificada automaticamente em [`arkhe/tests/install-contract.test.mjs`](../tests/install-contract.test.mjs), e este Vade Mecum Técnico tem consistência estrutural, links, caminhos, alvos `make` e conformidade `pt-BR` validados automaticamente por [`arkhe/tests/vade-mecum-tecnico.test.mjs`](../tests/vade-mecum-tecnico.test.mjs).
