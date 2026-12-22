# AGENTS.md

Diretrizes operacionais, guardrails locais e política de idioma (`pt-BR`) para pessoas desenvolvedoras e agentes de código que contribuem neste repositório (`rafael-arkhe/rbb-arkhe`).

## Política de Idioma (`pt-BR`)

Todo novo texto de documentação (`README.md`, `docs/**`, `AGENTS.md`), comentários públicos e guias operacionais deve ser redigido em **português do Brasil (`pt-BR`)**, seguindo o glossário canônico publicado em [`rafael-arkhe/arkhe/docs/GLOSSARIO-PT-BR.md`](https://github.com/rafael-arkhe/arkhe/blob/main/docs/GLOSSARIO-PT-BR.md):

- Documentos `.html` devem declarar `<html lang="pt-BR">`.
- Termos e arquivos em português europeu (`pt-PT`, como `ficheiro`, `registo`, `artefacto`, `controlo`, `utilizador`) são bloqueados fora de exceções explicitamente aprovadas.
- Termos técnicos preservados em inglês (`SHA-256`, `WASM`, `EVM`, nomes de crates Rust, comandos CLI e identificadores de API) são mantidos no original conforme o glossário canônico.

## Verificação Local de Governança `pt-BR`

Workflow de CI: job `ptbr-guard` em `.github/workflows/ptbr-governance.yml` (fixado por commit SHA em `rafael-arkhe/arkhe/.github/workflows/reusable-ptbr-guard.yml`).

Com um clone local de `rafael-arkhe/arkhe` ao lado deste repositório (por exemplo em `../arkhe`), execute:

```bash
python3 ../arkhe/tools/scripts/ptbr_guard.py \
  --repo-root . \
  --config .github/ptbr-guard.json \
  --glossary ../arkhe/governance/ptbr-glossary.v1.json
```

## Guardrails de `pre-commit` e Auditoria de Workflows

Este repositório consome o hub centralizado de guardrails em `rafael-arkhe/arkhe`, mantém hooks locais em `.pre-commit-config.yaml` com repositórios remotos fixados por commit SHA de 40 caracteres e audita workflows de CI via:

- `.github/workflows/guardrail-audit.yml` (job `guardrail-audit`)
- `.github/workflows/workflow-lint.yml` (job `workflow-lint`)
- `.github/workflows/workflow-permissions-guard.yml` (job `workflow-permissions-guard`)
- `.github/workflows/ci-supply-chain-guard.yml` (job `supply-chain-guard`)
- `.github/workflows/architecture-registry-guard.yml` (job `canonical-registry-guard`)

Instale e execute os hooks locais antes de abrir um pull request:

```bash
pip install pre-commit
pre-commit install
pre-commit validate-config
pre-commit run --all-files
```

## Portões Locais de Testes (`arkhe/`)

Workflow de CI: job `execution` em `.github/workflows/arkhe-tests.yml`.

O diretório `arkhe/` contém os vetores de referência Python, o núcleo Rust (`arkhe/protocol`) e os testes Node.js/EVM (`arkhe/package.json`). O `Makefile` na raiz orquestra o pipeline local canônico de 7 estágios (`validate`, `compile`, `test`, `package`, `verify`, `install`, `pipeline-local`) reutilizando `arkhe/run-tests.sh`:

```bash
# Pipeline local completo de 7 estágios (fail-closed)
make pipeline-local

# Estágios individuais do Makefile raiz
make validate
make compile
make test
make package
make verify
make install

# Suíte completa em Linux/Unix (Python + Rust + Node/EVM + Clippy)
bash arkhe/run-tests.sh

# Testes Node.js e EVM local (Ganache)
npm --prefix arkhe test

# Metadados, testes e Clippy do protocolo Rust
cargo metadata --manifest-path arkhe/protocol/Cargo.toml --no-deps --format-version 1
cargo test --manifest-path arkhe/protocol/Cargo.toml --all-features --locked
cargo clippy --manifest-path arkhe/protocol/Cargo.toml --all-features -- -D warnings
```

## Segurança da Cadeia de Suprimentos em Workflows (`.github/workflows/`)

- Todas as ações externas e workflows reutilizáveis em `uses:` devem ser fixados por commit SHA completo de 40 caracteres hexadecimais.
- Preserve blocos `permissions:` restritos (`contents: read`) e `persist-credentials: false` nas etapas de checkout.
- Nunca crie o diretório órfão `arkhe-agi-p2p/` neste repositório; a pilha P2P canônica reside em `rafael-arkhe/arkhe-chain/p2p/`.
