#!/usr/bin/env bash
set -euo pipefail

# Arkhe-RBB: Script de inicialização e validação dos gates locais em Linux/Unix
# Paridade com arkhe/run-tests.ps1
# Requisitos: Python 3 com venv (arkhe/.venv) ou python3, Rust 1.96.0+, Node.js 22+ e npm 10.9.9+

INSTALL_NODE_DEPENDENCIES=0
for arg in "$@"; do
    case "$arg" in
        --install-node-dependencies)
            INSTALL_NODE_DEPENDENCIES=1
            ;;
        *)
            echo "Argumento desconhecido: $arg" >&2
            echo "Uso: bash arkhe/run-tests.sh [--install-node-dependencies]" >&2
            exit 2
            ;;
    esac
done

TASK_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$TASK_DIR/.." && pwd)"
REPORT_DIR="$TASK_DIR/test-results"
mkdir -p "$REPORT_DIR"

if [ -n "${PYTHON_BIN:-}" ]; then
    PYTHON_CMD="$PYTHON_BIN"
elif [ -f "$TASK_DIR/.venv/bin/python" ]; then
    PYTHON_CMD="$TASK_DIR/.venv/bin/python"
elif command -v python3 >/dev/null 2>&1; then
    PYTHON_CMD="python3"
else
    echo "Erro: Python 3 não encontrado." >&2
    exit 1
fi

STAGES_FILE="$(mktemp)"
SUCCESS=false

write_results() {
    local exit_status=$?
    node -e '
const fs = require("node:fs");
const [stagesFile, resultsPath, successFlag] = process.argv.slice(1);
const lines = fs.existsSync(stagesFile)
  ? fs.readFileSync(stagesFile, "utf8").split("\n").filter(Boolean)
  : [];
const stages = lines.map((line) => {
  const [name, exitCode, log] = line.split("\t");
  return { name, exit_code: Number(exitCode), log };
});
const payload = {
  completed_utc: new Date().toISOString(),
  success: successFlag === "true",
  scope: "Standalone fork: local protocol and EVM tests only",
  stages,
};
fs.writeFileSync(resultsPath, JSON.stringify(payload, null, 2) + "\n", "utf8");
' "$STAGES_FILE" "$REPORT_DIR/results.json" "$SUCCESS" || true
    rm -f "$STAGES_FILE"
    exit "$exit_status"
}
trap write_results EXIT

run_stage() {
    local name="$1"
    local workdir="$2"
    shift 2
    local log_file="${name}.log"
    local log_path="$REPORT_DIR/$log_file"
    local code=0

    echo "Running $name"
    set +e
    (cd "$workdir" && "$@" 2>&1) | tee "$log_path"
    code=${PIPESTATUS[0]}
    set -e

    printf '%s\t%s\t%s\n' "$name" "$code" "$log_file" >> "$STAGES_FILE"
    if [ "$code" -ne 0 ]; then
        echo "$name failed: $code" >&2
        return "$code"
    fi
}

run_stage 'node-version' "$TASK_DIR" node --version
run_stage 'npm-version' "$TASK_DIR" npm --version

if [ "$INSTALL_NODE_DEPENDENCIES" -eq 1 ]; then
    run_stage 'node-install' "$TASK_DIR" npm ci --ignore-scripts --no-audit --no-fund
fi

run_stage 'python-reference' "$ROOT_DIR" "$PYTHON_CMD" arkhe/python/reference_vectors.py
run_stage 'rust-tests' "$ROOT_DIR" cargo test --manifest-path arkhe/protocol/Cargo.toml --features rbb-pqc --locked
run_stage 'fixture-build' "$ROOT_DIR" cargo build --manifest-path arkhe/protocol/Cargo.toml --examples --features rbb-pqc --locked
run_stage 'evm-tests' "$TASK_DIR" npm test
run_stage 'custody-pilot' "$ROOT_DIR" env ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=1 node arkhe/custody/evm-pilot.mjs
run_stage 'custody-replay' "$ROOT_DIR" env ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=1 node arkhe/custody/cli.mjs verify arkhe/test-results/custody/package.json arkhe/test-results/custody/trust.json
run_stage 'custody-benchmark' "$ROOT_DIR" node arkhe/custody/benchmark.mjs 1000
run_stage 'clippy' "$ROOT_DIR" cargo clippy --manifest-path arkhe/protocol/Cargo.toml --features rbb-pqc --lib --tests --examples --locked -- -D warnings

SUCCESS=true
echo "=== Todos os gates locais foram executados e aprovados com sucesso! ==="
