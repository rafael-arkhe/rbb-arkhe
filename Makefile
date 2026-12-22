# Arkhe-RBB — Makefile canônico da raiz (pipeline local de 7 estágios: 1–6 + pipeline-local)
# Alinhado a arkhe/run-tests.sh. O estágio 7 (deploy) permanece estritamente remoto
# e condicionado aos portões de verify.

SHELL := /usr/bin/env bash
.SHELLFLAGS := -euo pipefail -c

CARGO_MANIFEST := arkhe/protocol/Cargo.toml
CARGO_FEATURES := rbb-pqc
ARKHE_HUB_ROOT ?= ../arkhe
PYTHON ?= python3
UV ?= uv
RUFF ?= ruff
CARGO_TOOLCHAIN := $(shell if [ -n "$${ARKHE_RUST_TOOLCHAIN:-}" ]; then echo "+$${ARKHE_RUST_TOOLCHAIN}"; elif command -v rustup >/dev/null 2>&1 && rustup toolchain list | grep -q '^1\.96\.0'; then echo "+1.96.0"; fi)

.PHONY: validate compile test package verify install pipeline-local

# Estágio 1 — validação estrutural, lint Python, guardrails do hub e Clippy fail-closed
validate:
	@if [ -e 'arkhe-agi-p2p' ]; then \
		echo "ERRO: O diretório órfão 'arkhe-agi-p2p/' não pode existir neste repositório." >&2; \
		exit 1; \
	fi
	$(RUFF) check --select E9,F63,F7,F82 .
	@if [ -f "$(ARKHE_HUB_ROOT)/tools/scripts/audit_guardrails.py" ]; then \
		$(UV) run --no-project --with pyyaml $(PYTHON) $(ARKHE_HUB_ROOT)/tools/scripts/audit_guardrails.py --repo-root .; \
		$(UV) run --no-project --with pyyaml $(PYTHON) $(ARKHE_HUB_ROOT)/tools/scripts/validate_workflows.py --repo-root .; \
		$(UV) run --no-project --with pyyaml $(PYTHON) $(ARKHE_HUB_ROOT)/tools/scripts/ci_supply_chain_guard.py --repo-root .; \
	else \
		echo "Aviso: hub $(ARKHE_HUB_ROOT) indisponível localmente; pulando audit_guardrails.py." >&2; \
	fi
	cargo $(CARGO_TOOLCHAIN) clippy --manifest-path $(CARGO_MANIFEST) --features $(CARGO_FEATURES) --lib --tests --examples --locked -- -D warnings

# Estágio 2 — compilação travada dos exemplos/fixtures Rust
compile:
	cargo $(CARGO_TOOLCHAIN) build --manifest-path $(CARGO_MANIFEST) --examples --features $(CARGO_FEATURES) --locked

# Estágio 3 — testes determinísticos Rust e suíte Node.js/EVM (paridade com arkhe/run-tests.sh)
test:
	cargo $(CARGO_TOOLCHAIN) test --manifest-path $(CARGO_MANIFEST) --features $(CARGO_FEATURES) --locked
	@if [ ! -d arkhe/node_modules ]; then $(MAKE) install; fi
	npm --prefix arkhe test

# Estágio 4 — empacotamento reproduzível de custódia EVM local
package:
	ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=1 node arkhe/custody/evm-pilot.mjs

# Estágio 5 — verificação fail-closed do pacote de custódia e benchmark de 1000 itens
verify:
	ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=1 node arkhe/custody/cli.mjs verify arkhe/test-results/custody/package.json arkhe/test-results/custody/trust.json
	node arkhe/custody/benchmark.mjs 1000

# Estágio 6 — instalação limpa e reproduzível de dependências Node.js sem scripts arbitrários
install:
	npm --prefix arkhe ci --ignore-scripts --no-audit --no-fund

# Pipeline local completo (estágios 1–6 fail-closed; delegação canônica para uso com billing bloqueado)
pipeline-local: validate compile test package verify install
	@echo "=== Pipeline local Arkhe-RBB (estágios 1–6) concluído com sucesso! ==="
