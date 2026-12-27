import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLI_ERRORS_PT_BR,
  MAX_RPC_RESPONSE_BYTES,
  readJsonBounded,
  writeFileAtomicExclusive,
} from "../../src/tether-recovery.mjs";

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

test("tether-recovery CLI: catálogo CLI_ERRORS_PT_BR cobre todas as 10 mensagens operacionais", () => {
  assert.equal(Object.isFrozen(CLI_ERRORS_PT_BR), true);
  assert.equal(Object.keys(CLI_ERRORS_PT_BR).length, 10);
  assert.match(CLI_ERRORS_PT_BR.usage, /^Uso: node src\/tether-recovery\.mjs /);
  assert.match(CLI_ERRORS_PT_BR.qvacFlagsPair, /devem ser informados juntos/);
  assert.match(CLI_ERRORS_PT_BR.rpcUrlInvalid, /HTTPS.*credenciais/);
  assert.equal(
    CLI_ERRORS_PT_BR.rpcHttpError("eth_chainId", 502),
    "O método RPC eth_chainId retornou HTTP 502",
  );
  assert.equal(
    CLI_ERRORS_PT_BR.rpcResponseTooLarge(MAX_RPC_RESPONSE_BYTES),
    `A resposta RPC excedeu o limite máximo de ${MAX_RPC_RESPONSE_BYTES} bytes`,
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

test("tether-recovery rejeita resposta RPC acima do limite de bytes antes de JSON.parse e persiste evidências atomicamente", async () => {
  assert.equal(MAX_RPC_RESPONSE_BYTES, 2 * 1024 * 1024);

  // 1) Rejeição antecipada por Content-Length sem ler nenhum chunk
  let pulledOnHeaderReject = 0;
  const headerOversizedStream = new ReadableStream({
    pull(controller) {
      pulledOnHeaderReject += 1;
      controller.enqueue(new Uint8Array(64));
      controller.close();
    },
  });
  const headerOversizedResponse = new Response(headerOversizedStream, {
    headers: { "content-length": String(MAX_RPC_RESPONSE_BYTES + 1) },
  });
  await assert.rejects(
    () => readJsonBounded(headerOversizedResponse, MAX_RPC_RESPONSE_BYTES),
    (err) => {
      assert.equal(err.name, "Error");
      assert.equal(
        err.message,
        CLI_ERRORS_PT_BR.rpcResponseTooLarge(MAX_RPC_RESPONSE_BYTES),
      );
      return true;
    },
  );
  assert.equal(
    pulledOnHeaderReject,
    0,
    "content-length acima do limite deve rejeitar antes de consumir qualquer chunk",
  );

  // 2) Rejeição streaming acima de MAX_RPC_RESPONSE_BYTES sem content-length e antes de JSON.parse
  const chunkSize = 256 * 1024;
  const totalChunksAvailable = 20; // 5 MiB se fosse lido até o fim
  let chunksPulled = 0;
  let streamCancelled = false;
  const oversizedStream = new ReadableStream({
    pull(controller) {
      if (chunksPulled >= totalChunksAvailable) {
        controller.close();
        return;
      }
      chunksPulled += 1;
      // Payload propositalmente não-JSON para provar que falha por limite de bytes e não por SyntaxError
      controller.enqueue(new Uint8Array(chunkSize).fill(0x78));
    },
    cancel() {
      streamCancelled = true;
    },
  });
  const streamedOversizedResponse = new Response(oversizedStream);
  await assert.rejects(
    () => readJsonBounded(streamedOversizedResponse, MAX_RPC_RESPONSE_BYTES),
    (err) => {
      assert.notEqual(err.name, "SyntaxError");
      assert.equal(
        err.message,
        CLI_ERRORS_PT_BR.rpcResponseTooLarge(MAX_RPC_RESPONSE_BYTES),
      );
      return true;
    },
  );
  assert.ok(
    chunksPulled < totalChunksAvailable,
    `Leitura deveria interromper antes do fim do stream (chunks lidos: ${chunksPulled}/${totalChunksAvailable})`,
  );
  assert.equal(streamCancelled, true, "Stream excedente deve ser cancelado");

  // 3) Payload válido dentro do limite é decodificado normalmente
  const validPayload = { jsonrpc: "2.0", id: 1, result: "0x1" };
  const validResponse = new Response(JSON.stringify(validPayload), {
    headers: { "content-type": "application/json" },
  });
  assert.deepEqual(
    await readJsonBounded(validResponse, MAX_RPC_RESPONSE_BYTES),
    validPayload,
  );

  // 4) Persistência atômica exclusiva sem arquivos temporários residuais
  const tempDir = await mkdtemp(join(tmpdir(), "tether-recovery-atomic-"));
  try {
    const initialContent = '{"status":"ok"}\n';
    await writeFileAtomicExclusive(tempDir, "facts.json", initialContent);
    assert.equal(
      await readFile(join(tempDir, "facts.json"), "utf8"),
      initialContent,
    );
    const entriesAfterWrite = await readdir(tempDir);
    assert.deepEqual(entriesAfterWrite, ["facts.json"]);

    // Escrita duplicada deve falhar com EEXIST, preservar o arquivo original e não deixar .tmp
    await assert.rejects(
      () => writeFileAtomicExclusive(tempDir, "facts.json", '{"status":"overwrite"}\n'),
      (err) => err?.code === "EEXIST",
    );
    assert.equal(
      await readFile(join(tempDir, "facts.json"), "utf8"),
      initialContent,
    );
    const entriesAfterConflict = await readdir(tempDir);
    assert.deepEqual(entriesAfterConflict, ["facts.json"]);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }

  // 5) Integração no consumidor src/tether-recovery.mjs: rpc() e save() devem usar os controles endurecidos
  const source = readFileSync(cliPath, "utf8");
  assert.equal(
    source.includes("await response.json()"),
    false,
    "rpc() não deve chamar await response.json() sem limite de bytes",
  );
  assert.ok(
    source.includes("await readJsonBounded(response, MAX_RPC_RESPONSE_BYTES)"),
    "rpc() deve usar readJsonBounded(response, MAX_RPC_RESPONSE_BYTES)",
  );
  assert.equal(
    source.includes('writeFile(join(values.output, name), contents, { flag: "wx" })'),
    false,
    "save() não deve usar writeFile direto sem escrita atômica",
  );
  assert.ok(
    source.includes("writeFileAtomicExclusive(values.output, name, contents)"),
    "save() deve delegar persistência para writeFileAtomicExclusive",
  );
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
