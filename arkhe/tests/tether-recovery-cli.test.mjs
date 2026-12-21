import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CLI_ERRORS_PT_BR } from "../../src/tether-recovery.mjs";

const cliPath = fileURLToPath(
  new URL("../../src/tether-recovery.mjs", import.meta.url),
);

const VALID_TX = `0x${"a".repeat(64)}`;
const VALID_OWNER = `0x${"b".repeat(40)}`;
const BASE_ARGS = [
  "--transaction-hash",
  VALID_TX,
  "--owner",
  VALID_OWNER,
  "--output",
  "/tmp/tether-recovery-nao-criado",
];

function runCli(args) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    encoding: "utf8",
  });
}

test("tether-recovery CLI: argumentos ausentes ou inválidos emitem uso em pt-BR", () => {
  for (const args of [
    [],
    ["--transaction-hash", "0x1234", "--owner", VALID_OWNER, "--output", "/tmp/out"],
    ["--transaction-hash", VALID_TX, "--owner", "0x1234", "--output", "/tmp/out"],
  ]) {
    const res = runCli(args);
    assert.notEqual(res.status, 0);
    assert.ok(
      res.stderr.includes(CLI_ERRORS_PT_BR.usage),
      `Esperado erro de uso em pt-BR, recebido: ${res.stderr}`,
    );
    assert.equal(res.stderr.includes("usage:"), false);
  }
});

test("tether-recovery CLI: --qvac-root sem --qvac-config (e vice-versa) emite erro em pt-BR", () => {
  for (const extraArgs of [
    ["--qvac-root", "/tmp/qvac"],
    ["--qvac-config", "/tmp/qvac.json"],
  ]) {
    const res = runCli([...BASE_ARGS, ...extraArgs]);
    assert.notEqual(res.status, 0);
    assert.ok(
      res.stderr.includes(CLI_ERRORS_PT_BR.qvacFlagsPair),
      `Esperado erro de par QVAC em pt-BR, recebido: ${res.stderr}`,
    );
    assert.equal(res.stderr.includes("must be provided together"), false);
  }
});

test("tether-recovery CLI: --rpc com http:// ou credenciais emite erro em pt-BR", () => {
  for (const badRpc of [
    "http://ethereum-rpc.publicnode.com",
    "https://usuario:senha@ethereum-rpc.publicnode.com",
  ]) {
    const res = runCli([...BASE_ARGS, "--rpc", badRpc]);
    assert.notEqual(res.status, 0);
    assert.ok(
      res.stderr.includes(CLI_ERRORS_PT_BR.rpcUrlInvalid),
      `Esperado erro de URL RPC em pt-BR, recebido: ${res.stderr}`,
    );
    assert.equal(res.stderr.includes("use an HTTPS Ethereum RPC URL"), false);
  }
});

test("tether-recovery CLI: catálogo CLI_ERRORS_PT_BR cobre todas as 9 mensagens operacionais", () => {
  assert.equal(Object.isFrozen(CLI_ERRORS_PT_BR), true);
  assert.equal(Object.keys(CLI_ERRORS_PT_BR).length, 9);
  assert.match(CLI_ERRORS_PT_BR.usage, /^Uso: node src\/tether-recovery\.mjs /);
  assert.match(CLI_ERRORS_PT_BR.qvacFlagsPair, /devem ser informados juntos/);
  assert.match(CLI_ERRORS_PT_BR.rpcUrlInvalid, /HTTPS.*credenciais/);
  assert.equal(
    CLI_ERRORS_PT_BR.rpcHttpError("eth_chainId", 502),
    "O método RPC eth_chainId retornou HTTP 502",
  );
  assert.equal(
    CLI_ERRORS_PT_BR.rpcNoUsableResult("eth_getTransactionReceipt"),
    "O RPC não retornou um resultado utilizável para eth_getTransactionReceipt",
  );
  assert.match(
    CLI_ERRORS_PT_BR.unconfirmedTransaction,
    /não confirmam a transação Ethereum finalizada/,
  );
  assert.match(CLI_ERRORS_PT_BR.receiptBlockMismatch, /recibo.*bloco canônico/);
  assert.match(
    CLI_ERRORS_PT_BR.expectedSingleTransfer,
    /exatamente uma transferência de USDt/,
  );
  assert.match(CLI_ERRORS_PT_BR.nonPositiveAmount, /deve ser positivo/);
});

test("tether-recovery CLI: preserva artefatos externos em inglês e formato JSON de saída", () => {
  const source = readFileSync(cliPath, "utf8");
  assert.ok(
    source.includes(
      "I, the owner of the address ${owner}, am requesting assistance from Tether to recover the funds sent in TX ${tx} and return them to ${owner}.",
    ),
    "ownership-statement.txt deve permanecer em inglês para o suporte internacional da Tether",
  );
  assert.ok(
    source.includes(
      '"Subject: Request for recovery of USDt sent to the Ethereum token contract"',
    ),
    "tether-request.txt deve permanecer em inglês para o suporte internacional da Tether",
  );
  assert.ok(
    source.includes('wallet_ownership: "DECLARED_BY_REQUESTER"'),
    "facts.json deve preservar o esquema canônico",
  );
  assert.ok(
    source.includes(
      "console.log(JSON.stringify({ amount, token: facts.token, output: values.output, support }));",
    ),
    "stdout JSON deve preservar o formato canônico",
  );
});
