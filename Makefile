# Arkhe-RBB — Makefile canônico da raiz (pipeline local de 7 estágios: 1–6 + pipeline-local)
# Alinhado a arkhe/run-tests.sh. O estágio 7 (deploy) permanece estritamente remoto
# e condicionado aos portões de verify.

SHELL := /usr/bin/env bash
.SHELLFLAGS := --norc --noprofile -euo pipefail -c

CARGO_MANIFEST := arkhe/protocol/Cargo.toml
CARGO_FEATURES := rbb-pqc
ARKHE_HUB_ROOT ?= ../arkhe
PYTHON ?= python3
PYTEST ?= pytest
VENV_DIR := arkhe/.venv
VENV_PYTHON := $(VENV_DIR)/bin/python
UV ?= uv
RUFF ?= ruff
RUN_TESTS_FLAGS ?=
CARGO_TOOLCHAIN := $(shell if [ -n "$${ARKHE_RUST_TOOLCHAIN:-}" ]; then echo "+$${ARKHE_RUST_TOOLCHAIN}"; elif command -v rustup >/dev/null 2>&1 && rustup toolchain list | grep -q '^1\.96\.0'; then echo "+1.96.0"; fi)

.PHONY: bootstrap validate compile test package verify install pipeline-local stage2-cuda-regression check-hub-drift

# Pré-aquecimento idempotente do ambiente local (Rust travado + Node.js + Python .venv)
bootstrap:
	cargo $(CARGO_TOOLCHAIN) fetch --manifest-path $(CARGO_MANIFEST) --locked
	npm --prefix arkhe ci --ignore-scripts --no-audit --no-fund
	@if [ ! -x $(VENV_PYTHON) ]; then \
		$(PYTHON) -m venv $(VENV_DIR); \
	fi
	@if ! $(VENV_PYTHON) -c "import eth_abi, Crypto, blake3" >/dev/null 2>&1; then \
		$(VENV_PYTHON) -m pip install -r arkhe/python/requirements.txt; \
	fi
	$(VENV_PYTHON) -c "import eth_abi, Crypto, blake3"
	node --check arkhe/custody/cli.mjs

# Estágio 1 — validação estrutural, sintaxe, lint Python, guardrails do hub e Clippy fail-closed
validate:
	@if [ -e 'arkhe-agi-p2p' ]; then \
		echo "ERRO: O diretório órfão 'arkhe-agi-p2p/' não pode existir neste repositório. A pilha P2P canônica reside em rafael-arkhe/arkhe-chain/p2p/." >&2; \
		exit 1; \
	fi
	bash -n arkhe/run-tests.sh
	cargo $(CARGO_TOOLCHAIN) metadata --manifest-path $(CARGO_MANIFEST) --no-deps --format-version 1 >/dev/null
	$(RUFF) check --select E9,F63,F7,F82 .
	@if [ -f "$(ARKHE_HUB_ROOT)/tools/scripts/audit_guardrails.py" ]; then \
		$(UV) run --no-project --with pyyaml $(PYTHON) $(ARKHE_HUB_ROOT)/tools/scripts/audit_guardrails.py --repo-root .; \
		$(UV) run --no-project --with pyyaml $(PYTHON) $(ARKHE_HUB_ROOT)/tools/scripts/validate_workflows.py --repo-root .; \
		$(UV) run --no-project --with pyyaml $(PYTHON) $(ARKHE_HUB_ROOT)/tools/scripts/ci_supply_chain_guard.py --repo-root .; \
		$(UV) run --no-project --with pyyaml $(PYTHON) $(ARKHE_HUB_ROOT)/tools/scripts/workflow_permissions_guard.py --repo-root .; \
		$(UV) run --no-project --with pyyaml $(PYTHON) $(ARKHE_HUB_ROOT)/tools/scripts/check_workflow_hygiene.py --workflows-dir .github/workflows; \
		$(UV) run --no-project --with pyyaml $(PYTHON) $(ARKHE_HUB_ROOT)/tools/scripts/check_guardrail_hub_drift.py --repo-root "$(ARKHE_HUB_ROOT)" --source local --workspace-root "$$(dirname "$$(realpath .)")" --repos rafael-arkhe/rbb-arkhe; \
	else \
		echo "Aviso: hub $(ARKHE_HUB_ROOT) indisponível localmente; pulando audit_guardrails.py." >&2; \
	fi
	cargo $(CARGO_TOOLCHAIN) clippy --manifest-path $(CARGO_MANIFEST) --features $(CARGO_FEATURES) --lib --tests --examples --locked -- -D warnings

# Estágio 2 — compilação travada da biblioteca e exemplos/fixtures Rust
compile:
	cargo $(CARGO_TOOLCHAIN) build --manifest-path $(CARGO_MANIFEST) --lib --examples --features $(CARGO_FEATURES) --locked

# Estágio 3 — testes determinísticos Rust e suíte Node.js/EVM (paridade com arkhe/run-tests.sh)
test:
	cargo $(CARGO_TOOLCHAIN) test --manifest-path $(CARGO_MANIFEST) --features $(CARGO_FEATURES) --locked
	@if [ ! -d arkhe/node_modules ]; then npm --prefix arkhe ci --ignore-scripts --no-audit --no-fund; fi
	npm --prefix arkhe test

# Estágio 4 — validação do pacote Rust e empacotamento reproduzível de custódia EVM local
package:
	cargo $(CARGO_TOOLCHAIN) package --list --manifest-path $(CARGO_MANIFEST) --allow-dirty >/dev/null
	rm -rf arkhe/test-results/custody
	ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=1 node arkhe/custody/evm-pilot.mjs

# Estágio 5 — verificação fail-closed do pacote de custódia, benchmark e suíte completa arkhe/run-tests.sh
verify:
	@if [ ! -d arkhe/node_modules ]; then \
		npm --prefix arkhe ci --ignore-scripts --no-audit --no-fund; \
	fi
	ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=1 node arkhe/custody/cli.mjs verify arkhe/test-results/custody/package.json arkhe/test-results/custody/trust.json
	node arkhe/custody/benchmark.mjs 1000
	@if ! [ -x $(VENV_PYTHON) ] && ! $(PYTHON) -c "import eth_abi, Crypto, blake3" >/dev/null 2>&1; then \
		$(PYTHON) -m venv $(VENV_DIR); \
		$(VENV_PYTHON) -m pip install -r arkhe/python/requirements.txt; \
	fi
	rm -rf arkhe/test-results/custody
	bash arkhe/run-tests.sh $(RUN_TESTS_FLAGS)

# Estágio 6 — instalação limpa e reproduzível de dependências Node.js e ambiente Python local
install:
	npm --prefix arkhe ci --ignore-scripts --no-audit --no-fund
	@if [ ! -x $(VENV_PYTHON) ]; then \
		$(PYTHON) -m venv $(VENV_DIR); \
	fi
	@if ! $(VENV_PYTHON) -c "import eth_abi, Crypto, blake3" >/dev/null 2>&1; then \
		$(VENV_PYTHON) -m pip install -r arkhe/python/requirements.txt; \
	fi
	$(VENV_PYTHON) -c "import eth_abi, Crypto, blake3"
	node --check arkhe/custody/cli.mjs

# Pipeline local completo (estágios 1–6 fail-closed; delegação canônica para uso com billing bloqueado)
pipeline-local: validate compile test package verify install
	@echo "=== Pipeline local Arkhe-RBB (estágios 1–6) concluído com sucesso! ==="

# Contrato de gate fail-closed (CPU-only, <30s) para a suíte de regressão Stage 2 CUDA WSL2
stage2-cuda-regression:
	$(PYTEST) ops/verification/wsl/test_smoke_cuda.py -v

# Verificação local de drift de pins SHA-40 do Guardrail Hub (executa quando ARKHE_HUB_DIR estiver definido)
check-hub-drift:
	@if [ -z "$(ARKHE_HUB_DIR)" ]; then \
		echo "Aviso: ARKHE_HUB_DIR não definido; pulando verificação local de drift do Guardrail Hub (defina ARKHE_HUB_DIR=/caminho/para/arkhe)." >&2; \
	elif [ ! -f "$(ARKHE_HUB_DIR)/tools/scripts/check_guardrail_hub_drift.py" ]; then \
		echo "FAIL_CLOSED: script check_guardrail_hub_drift.py não encontrado em $(ARKHE_HUB_DIR)/tools/scripts/check_guardrail_hub_drift.py." >&2; \
		exit 1; \
	else \
		$(PYTHON) "$(ARKHE_HUB_DIR)/tools/scripts/check_guardrail_hub_drift.py" \
			--repo-root "$(ARKHE_HUB_DIR)" \
			--workspace-root "$$(dirname "$$(pwd -P)")" \
			--source local \
			--repos rafael-arkhe/rbb-arkhe; \
	fi
