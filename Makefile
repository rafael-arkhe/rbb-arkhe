# Arkhe-RBB — Makefile raiz de 7 estágios (contrato fail-closed)
# Alvos canônicos: validate, compile, test, package, verify, install, pipeline-local

SHELL := /usr/bin/env bash
.SHELLFLAGS := --norc --noprofile -euo pipefail -c

PYTHON ?= python3
VENV_DIR := arkhe/.venv
VENV_PYTHON := $(VENV_DIR)/bin/python
CARGO ?= cargo
CARGO_MANIFEST := arkhe/protocol/Cargo.toml
CARGO_TOOLCHAIN := $(shell if [ -n "$${ARKHE_RUST_TOOLCHAIN:-}" ]; then echo "+$${ARKHE_RUST_TOOLCHAIN}"; elif command -v rustup >/dev/null 2>&1 && rustup toolchain list | grep -q '^1\.96\.0'; then echo "+1.96.0"; fi)
NPM ?= npm
NODE ?= node
RUN_TESTS_FLAGS ?=

.PHONY: validate compile test package verify install pipeline-local

validate:
	@if [ -e arkhe-agi-p2p ]; then \
		echo "ERRO: O diretório órfão 'arkhe-agi-p2p/' não pode existir neste repositório. A pilha P2P canônica reside em rafael-arkhe/arkhe-chain/p2p/." >&2; \
		exit 1; \
	fi
	bash -n arkhe/run-tests.sh
	$(CARGO) $(CARGO_TOOLCHAIN) metadata --manifest-path $(CARGO_MANIFEST) --no-deps --format-version 1 >/dev/null

compile:
	$(CARGO) $(CARGO_TOOLCHAIN) build --manifest-path $(CARGO_MANIFEST) --lib --examples --features rbb-pqc --locked

test:
	@if [ ! -d arkhe/node_modules ]; then \
		$(NPM) --prefix arkhe ci --ignore-scripts --no-audit --no-fund; \
	fi
	$(CARGO) $(CARGO_TOOLCHAIN) test --manifest-path $(CARGO_MANIFEST) --features rbb-pqc --locked
	$(NPM) --prefix arkhe test

package:
	$(CARGO) $(CARGO_TOOLCHAIN) build --manifest-path $(CARGO_MANIFEST) --examples --features rbb-pqc --locked
	$(CARGO) $(CARGO_TOOLCHAIN) package --list --manifest-path $(CARGO_MANIFEST) --allow-dirty >/dev/null

verify:
	@if [ ! -d arkhe/node_modules ]; then \
		$(NPM) --prefix arkhe ci --ignore-scripts --no-audit --no-fund; \
	fi
	@if ! [ -x $(VENV_PYTHON) ] && ! $(PYTHON) -c "import eth_abi, Crypto, blake3" >/dev/null 2>&1; then \
		$(PYTHON) -m venv $(VENV_DIR); \
		$(VENV_PYTHON) -m pip install -r arkhe/python/requirements.txt; \
	fi
	rm -rf arkhe/test-results/custody
	bash arkhe/run-tests.sh $(RUN_TESTS_FLAGS)

install:
	$(NPM) --prefix arkhe ci --ignore-scripts --no-audit --no-fund
	@if [ ! -x $(VENV_PYTHON) ]; then \
		$(PYTHON) -m venv $(VENV_DIR); \
	fi
	@if ! $(VENV_PYTHON) -c "import eth_abi, Crypto, blake3" >/dev/null 2>&1; then \
		$(VENV_PYTHON) -m pip install -r arkhe/python/requirements.txt; \
	fi
	$(VENV_PYTHON) -c "import eth_abi, Crypto, blake3"
	$(NODE) --check arkhe/custody/cli.mjs

pipeline-local: validate compile test package verify install
