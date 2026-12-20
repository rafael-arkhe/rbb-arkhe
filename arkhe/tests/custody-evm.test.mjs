import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { executePilot } from "../custody/evm-pilot.mjs";
import {
  mmrRequest,
  rawEnvelope,
  verifyCheckpoint,
} from "../custody/checkpoint.mjs";
import { signDocument, testTrust } from "../custody/core.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const bridgeBinary = resolve(
  root,
  "protocol/target/debug/examples/custody_bridge" +
    (process.platform === "win32" ? ".exe" : ""),
);

async function withLocalTestSeeds(fn) {
  const prev = process.env.ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS;
  process.env.ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS = "1";
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS;
    else process.env.ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS = prev;
  }
}

test("custody: 100 EVM transfers, hybrid checkpoint, storage, offline recomputation and actual replacement branch", async () => {
  await withLocalTestSeeds(async () => {
    const { pkg, result } = await executePilot();
    const trust = testTrust();
    assert.equal(result.report.reconciliation, "consistent_in_scope");
    assert.equal(result.checkpoint.hybrid_signatures_valid, true);
    assert.equal(result.anchor.chain_observation_independently_verified, false);
    const changed = structuredClone(pkg);
    changed.anchor.body.checkpoint.header.power = "2";
    assert.throws(() => verifyCheckpoint(changed, trust));
    changed.anchor.body.checkpoint.header.mmr_root = "0x" + "00".repeat(32);
    assert.throws(() => verifyCheckpoint(changed, trust));
  });
});

test("custody: custody_bridge rejeita envelope sem opt-in de seeds locais ou com anchor_chain_id != 1337", async () => {
  const { pkg } = await withLocalTestSeeds(() => executePilot());
  const request = {
    ...mmrRequest(pkg),
    envelope: rawEnvelope(pkg.anchor.body.checkpoint),
  };
  const baseEnv = { ...process.env };
  delete baseEnv.ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS;
  assert.throws(
    () =>
      execFileSync(bridgeBinary, [], {
        input: JSON.stringify(request),
        encoding: "utf8",
        maxBuffer: 1024 * 1024,
        env: baseEnv,
        stdio: ["pipe", "pipe", "pipe"],
      }),
    (err) =>
      String(err.stderr ?? err.message).includes(
        "ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=1",
      ),
  );
  const wrongChainReq = structuredClone(request);
  wrongChainReq.envelope.header.anchor_chain_id = [
    ...Array(30).fill(0),
    0x05,
    0x3a,
  ];
  assert.throws(
    () =>
      execFileSync(bridgeBinary, [], {
        input: JSON.stringify(wrongChainReq),
        encoding: "utf8",
        maxBuffer: 1024 * 1024,
        env: { ...baseEnv, ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS: "1" },
        stdio: ["pipe", "pipe", "pipe"],
      }),
    (err) =>
      String(err.stderr ?? err.message).includes("anchor_chain_id 1337"),
  );
});

test("custody: verifyCheckpoint exige trust anchor externa e rejeita bundle auto-assinado ou chave fora da âncora", async () => {
  const { pkg } = await withLocalTestSeeds(() => executePilot());
  const trust = testTrust();

  // Sem âncora de confiança externa -> rejeitado fail-closed
  assert.throws(() => verifyCheckpoint(pkg), /TRUST_ANCHOR_REQUIRED/);

  // Bundle auto-assinado por chave de atacante (seed 99 fora de trust.anchor)
  const selfSigned = structuredClone(pkg);
  selfSigned.anchor = signDocument(
    pkg.anchor.body,
    99,
    "ARKHE:CUSTODY:ANCHOR:v1",
  );
  assert.throws(
    () => verifyCheckpoint(selfSigned, trust),
    /ANCHOR_ATTESTATION/,
  );

  // Bundle tentando injetar chaves auto-declaradas no corpo do anchor
  const injectedKeys = structuredClone(pkg);
  injectedKeys.anchor = signDocument(
    { ...pkg.anchor.body, registry_keys: [{ ed25519: "00".repeat(32) }] },
    14,
    "ARKHE:CUSTODY:ANCHOR:v1",
  );
  assert.throws(() => verifyCheckpoint(injectedKeys, trust), /SCHEMA/);

  // Chave híbrida externa diferente da chave que assinou o checkpoint -> rejeitado
  const mismatchedTrust = {
    ...trust,
    checkpoint_key: {
      ed25519: Array(32).fill(9),
      mldsa: Array(1312).fill(9),
    },
  };
  assert.throws(() => verifyCheckpoint(pkg, mismatchedTrust));

  // Sem opt-in local quando não há checkpoint_key externa -> rejeitado fail-closed
  const prev = process.env.ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS;
  delete process.env.ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS;
  try {
    assert.throws(
      () => verifyCheckpoint(pkg, trust),
      /LOCAL_TEST_SEEDS_DISABLED/,
    );
  } finally {
    if (prev !== undefined) process.env.ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS = prev;
  }
});
