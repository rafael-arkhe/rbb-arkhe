#!/usr/bin/env bash
set -euo pipefail

# Arkhe-RBB: Script de inicialização e validação dos gates locais em Linux/Unix
# Paridade com arkhe/run-tests.ps1 (Node 22+, npm 10.9.9+, Python 3, Rust 1.96.0+)

TASK_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$TASK_DIR/.." && pwd)"
REPORT_DIR="$TASK_DIR/test-results"

PYTHON_BIN="${PYTHON_BIN:-}"
INSTALL_NODE_DEPS=0

while [ $# -gt 0 ]; do
    case "$1" in
        --install-node-dependencies)
            INSTALL_NODE_DEPS=1
            shift
            ;;
        --python)
            if [ $# -lt 2 ]; then
                echo "Erro: --python requer um caminho de executável." >&2
                exit 2
            fi
            PYTHON_BIN="$2"
            shift 2
            ;;
        *)
            echo "Erro: argumento desconhecido: $1" >&2
            echo "Uso: bash arkhe/run-tests.sh [--install-node-dependencies] [--python <caminho>]" >&2
            exit 2
            ;;
    esac
done

if [ -z "$PYTHON_BIN" ]; then
    if [ -f "$TASK_DIR/.venv/bin/python" ]; then
        PYTHON_BIN="$TASK_DIR/.venv/bin/python"
    elif command -v python3 >/dev/null 2>&1; then
        PYTHON_BIN="python3"
    else
        echo "Erro: Python 3 não encontrado." >&2
        exit 1
    fi
fi

CARGO_TOOLCHAIN_ARGS=()
if [ -n "${ARKHE_RUST_TOOLCHAIN:-}" ]; then
    CARGO_TOOLCHAIN_ARGS=("+${ARKHE_RUST_TOOLCHAIN}")
elif command -v rustup >/dev/null 2>&1 && rustup toolchain list | grep -q '^1\.96\.0'; then
    CARGO_TOOLCHAIN_ARGS=("+1.96.0")
fi

mkdir -p "$REPORT_DIR"
STAGES_FILE="$(mktemp)"
SUCCESS=false

write_results() {
    local exit_status=$?
    local results_path="$REPORT_DIR/results.json"
    if command -v node >/dev/null 2>&1; then
        node -e '
const fs = require("node:fs");
const [stagesFile, resultsPath, successFlag] = process.argv.slice(1);
const lines = fs.existsSync(stagesFile)
  ? fs.readFileSync(stagesFile, "utf8").split(/\r?\n/).filter(Boolean)
  : [];
const stages = lines.map((line) => JSON.parse(line));
const payload = {
  completed_utc: new Date().toISOString(),
  success: successFlag === "true",
  scope: "Standalone fork: local protocol and EVM tests only",
  stages,
};
fs.writeFileSync(resultsPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
' "$STAGES_FILE" "$results_path" "$SUCCESS" || true
    fi
    rm -f "$STAGES_FILE"
    exit "$exit_status"
}

trap write_results EXIT

invoke_stage() {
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

    node -e '
const fs = require("node:fs");
const [stagesFile, name, code, log] = process.argv.slice(1);
fs.appendFileSync(stagesFile, `${JSON.stringify({ name, exit_code: Number(code), log })}\n`, "utf8");
' "$STAGES_FILE" "$name" "$code" "$log_file"

    if [ "$code" -ne 0 ]; then
        echo "$name failed: $code" >&2
        exit "$code"
    fi
}

invoke_stage "node-version" "$TASK_DIR" node --version
invoke_stage "npm-version" "$TASK_DIR" npm --version
if [ "$INSTALL_NODE_DEPS" -eq 1 ]; then
    invoke_stage "node-install" "$TASK_DIR" npm ci --ignore-scripts --no-audit --no-fund
fi
invoke_stage "python-reference" "$ROOT_DIR" "$PYTHON_BIN" arkhe/python/reference_vectors.py
invoke_stage "python-reference-tests" "$ROOT_DIR" "$PYTHON_BIN" -m unittest discover -s arkhe/python -v
invoke_stage "rust-tests" "$ROOT_DIR" cargo "${CARGO_TOOLCHAIN_ARGS[@]}" test --manifest-path arkhe/protocol/Cargo.toml --features rbb-pqc --locked
invoke_stage "fixture-build" "$ROOT_DIR" cargo "${CARGO_TOOLCHAIN_ARGS[@]}" build --manifest-path arkhe/protocol/Cargo.toml --examples --features rbb-pqc --locked
invoke_stage "evm-tests" "$TASK_DIR" npm test
invoke_stage "custody-pilot" "$ROOT_DIR" env ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=1 node arkhe/custody/evm-pilot.mjs
invoke_stage "custody-replay" "$ROOT_DIR" env ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=1 node arkhe/custody/cli.mjs verify arkhe/test-results/custody/package.json arkhe/test-results/custody/trust.json
invoke_stage "custody-benchmark" "$ROOT_DIR" node arkhe/custody/benchmark.mjs 1000
invoke_stage "clippy" "$ROOT_DIR" cargo "${CARGO_TOOLCHAIN_ARGS[@]}" clippy --manifest-path arkhe/protocol/Cargo.toml --features rbb-pqc --lib --tests --examples --locked -- -D warnings

SUCCESS=true
echo "=== Todos os gates locais foram executados e aprovados com sucesso! ==="
