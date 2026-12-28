# Arkhe — camada experimental de evidências para a RBB

Este diretório reúne, em um único módulo autocontido, o protótipo executável do Arkhe para gerar, empacotar e conferir recibos criptográficos de evidências sobre a Rede Blockchain Brasil (RBB). Ele permite testar localmente o protocolo de verificação offline, o contrato de ancoragem em EVM e o piloto sintético de custódia sem depender de serviços externos.

Núcleo autocontido do candidato `arkhe-evidence/3`, revisão 2: cabeçalho ABI, envelope híbrido Ed25519 + ML-DSA-44, MMR BLAKE3, verificação offline de atestação 3/4 e contrato experimental de ancoragem.

O código reside em `arkhe/` e usa sua própria crate, lockfiles e testes. Não requer o monorepo externo, não altera o consenso da rede e não pressupõe precompile PQ disponível na RBB.

| Diretório | Conteúdo |
|---|---|
| `protocol/` | Crate `arkhe-rbb-core` (incluindo `WitnessPolicy` e `verify_attested_checkpoint_with_policy`), testes adversariais (`rbb_trust.rs`) e assinador de fixture |
| `contracts/` | Anchor Solidity e registro **exclusivamente de teste** |
| `fixtures/` | Vetores públicos de ABI/Keccak/MMR |
| `python/` | Oráculo independente e dependências fixadas |
| `tests/` | Compilação Solidity e execução em EVM local |
| `docs/` | Revisão, especificação, arquitetura e limites da execução |

### Política de testemunhas na verificação offline (`protocol/`)

Em [`protocol/src/rbb/trust.rs`](protocol/src/rbb/trust.rs) (`arkhe/protocol/src/rbb/trust.rs:470-537`), a API pública `WitnessPolicy` e `verify_attested_checkpoint_with_policy` aplica controles *fail-closed* sobre a verificação híbrida de checkpoints atestados (cobertos pela suíte [`protocol/tests/rbb_trust.rs`](protocol/tests/rbb_trust.rs)):

- **Separação institucional:** exige que as testemunhas pertençam a organizações distintas (`org_id` não zerado e único entre si) e impede que uma testemunha da mesma organização emissora do checkpoint forme quórum.
- **Revogação de testemunha:** desconsidera votos de testemunhas revogadas em ou antes de `assessment.issued_at`, exigindo pelo menos 3 testemunhas válidas e ativas para formar quórum (sem invalidar atestações históricas anteriores à revogação).
- **Proteção anti-downgrade de época (*fail-closed*):** rejeita qualquer configuração `Trust` ou avaliação `Assessment` cuja época seja inferior a `policy.min_epoch`, além de recusar testemunhas ausentes na política externa.

## Executar a partir de um checkout deste repositório

Com Rust/rustup, Node/npm, Python e PowerShell 7 instalados:

```powershell
python -m venv arkhe/.venv
arkhe/.venv/Scripts/python.exe -m pip install -r arkhe/python/requirements.txt
pwsh -NoProfile -File arkhe/run-tests.ps1 -Python arkhe/.venv/Scripts/python.exe -InstallNodeDependencies
```

Comandos independentes, válidos também em outros sistemas com os executáveis correspondentes:

```text
python arkhe/python/reference_vectors.py
cargo +1.96.0 test --manifest-path arkhe/protocol/Cargo.toml --features rbb-pqc --locked
cargo +1.96.0 build --manifest-path arkhe/protocol/Cargo.toml --examples --features rbb-pqc --locked
npm --prefix arkhe test
```

O teste integrado espera o exemplo Rust em `arkhe/protocol/target/debug/examples/`; se `CARGO_TARGET_DIR` foi alterado, informar `ARKHE_RBB_FIXTURE_BIN`. O runner falha em divergência dos vetores, não os regenera. Dependências Node e Python são ferramentas locais de teste.

A CI usa Node 22 e npm 10.9.9, identificado também por `packageManager`. O lockfile mantém `fsevents` como dependência opcional do watcher do Ganache: o pacote é exclusivo de macOS e deve ser ignorado por instalações Windows/Linux. O teste de instalação protege essa classificação, além dos nove testes EVM. O runner registra as versões efetivamente utilizadas nos logs.

## Estado e limites

[Vade Mecum Técnico](docs/VADE-MECUM-TECNICO.md), [resultados e alcance](docs/EXECUCAO.md), [arquitetura v0.2](docs/ARKHE-RBB-ARQUITETURA-v0.2.md), [especificação](docs/ARKHE-RBB-ESPECIFICACAO-TECNICA-v0.2.md) e [revisão de segurança](docs/ARKHE-RBB-REVISAO-SEGURANCA-2026-10-28.md).

O anchor registra autorização/compromissos e não valida ML-DSA na EVM. `RegistryFixture.sol` tem setters públicos e **não deve ser implantado como registro institucional**. Administração governada, registro completo, persistência PostgreSQL/outbox, HSM, testemunhas operacionais e integrações reais SAPL/Fabric/RBB permanecem pendentes. O contexto de confiança (`Trust`) e a política externa de testemunhas (`WitnessPolicy` / `verify_attested_checkpoint_with_policy`, em [`protocol/src/rbb/trust.rs`](protocol/src/rbb/trust.rs) e cobertos por `witness_policy_wrapper_rejects_same_org_and_revoked_witness` em [`protocol/tests/rbb_trust.rs`](protocol/tests/rbb_trust.rs)) são entradas independentes do host e nunca podem ser aceitas do próprio pacote avaliado; essa política impõe *fail-closed* separação institucional entre testemunhas e o órgão emissor, exclusão de testemunhas revogadas e proteção anti-downgrade de época (`min_epoch`). O exemplo de assinatura tem seeds públicas de teste.

O código deste módulo mantém seus avisos de licença; a licença e os documentos herdados do repositório RBB permanecem na raiz. [Proveniência da portabilidade](PROVENANCE.json) identifica os arquivos de origem e as adaptações locais.

## Piloto de conciliação de custódia

O novo [módulo experimental](custody/README.md) confronta três fontes sintéticas, verifica autorizações e produz pacote para replay offline. A suíte inclui 100 transferências de token de teste em EVM local, checkpoint híbrido v3, comparação de evento/armazenamento e substituição real de ramo com snapshot/revert. O [schema](custody/SCHEMA.md) e a [especificação proposta](docs/ARKHE-CUSTODY-PILOTO-ESPECIFICACAO-v0.2.md) distinguem implementação inicial e objetivos mais amplos.

Chaves são públicas de teste; atestado local não prova consenso ou autenticidade adversarial. O piloto usa recomputação completa de um lote MMR; não é custódia de produção, PoR, certificação, homologação RBB ou demonstração de reprodução por terceiro.
