# Arkhe-RBB — Makefile canônico da raiz (pipeline local de 7 estágios: 1–6 + pipeline-local)
# Estágio 7 (deploy) permanece estritamente remoto e condicionado aos portões de verify.

SHELL := /usr/bin/env bash
.SHELLFLAGS := -euo pipefail -c

.PHONY: validate compile test package verify install pipeline-local

validate:
	@echo "Estágio 1 (validate): interface declarada — pendente de ligação" >&2
	@exit 1

compile:
	@echo "Estágio 2 (compile): interface declarada — pendente de ligação" >&2
	@exit 1

test:
	@echo "Estágio 3 (test): interface declarada — pendente de ligação" >&2
	@exit 1

package:
	@echo "Estágio 4 (package): interface declarada — pendente de ligação" >&2
	@exit 1

verify:
	@echo "Estágio 5 (verify): interface declarada — pendente de ligação" >&2
	@exit 1

install:
	@echo "Estágio 6 (install): interface declarada — pendente de ligação" >&2
	@exit 1

pipeline-local: validate compile test package verify install
