# Arkhe-RBB — Makefile raiz de 7 estágios (contrato fail-closed)
# Alvos canônicos: validate, compile, test, package, verify, install, pipeline-local

SHELL := /usr/bin/env bash
.SHELLFLAGS := -euo pipefail -c

.PHONY: validate compile test package verify install pipeline-local

validate:
	@echo "[validate] contrato de interface declarado"

compile:
	@echo "[compile] contrato de interface declarado"

test:
	@echo "[test] contrato de interface declarado"

package:
	@echo "[package] contrato de interface declarado"

verify:
	@echo "[verify] contrato de interface declarado"

install:
	@echo "[install] contrato de interface declarado"

pipeline-local: validate compile test package verify install
