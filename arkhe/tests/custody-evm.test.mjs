import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { keccak256, toUtf8Bytes } from "ethers";
import {
  anchorPackageBatch,
  createPilotEvmEnvironment,
  executePilot,
} from "../custody/evm-pilot.mjs";
import {
  mmrRequest,
  rawEnvelope,
  verifyCheckpoint,
} from "../custody/checkpoint.mjs";
import {
  makePackage,
  replay,
  signDocument,
  testTrust,
} from "../custody/core.mjs";
import { scenario } from "../custody/scenarios.mjs";
import { OutboxStore, OUTBOX_STATES } from "../custody/outbox-store.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const bridgeBinary = resolve(
  root,
  "protocol/target/debug/examples/custody_bridge" +
    (process.platform === "win32" ? ".exe" : ""),
);

const PILOT_ORG_ID = keccak256(toUtf8Bytes("ARKHE:CUSTODY:PILOT:ORG:1"));
const PILOT_STREAM_ID = keccak256(toUtf8Bytes("ARKHE:CUSTODY:PILOT:STREAM:1"));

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

async function buildBatchPackage(env, count, openingBalance) {
  const { asset, client, block, provider, genesis } = env;
  const input = scenario(count);
  input.scope.genesis = genesis;
  input.scope.asset = (await asset.getAddress()).toLowerCase();
  input.scope.end = String(1803782800);
  const records = [];
  for (let i = 0; i < count; i++) {
    const receipt = await (
      await asset.mint(await client.getAddress(), 1)
    ).wait();
    const b = await block(receipt.blockNumber);
    const log = receipt.logs[0];
    records.push({
      ...input.sources.chain.records[i],
      time: BigInt(b.timestamp).toString(),
      block_number: BigInt(b.number).toString(),
      block_hash: b.hash,
      tx: receipt.hash,
      log_index: String(log.index),
    });
  }
  for (let i = 0; i < 3; i++) await provider.send("evm_mine", []);
  const head = BigInt((await block("latest")).number);
  for (const [id, s] of Object.entries(input.sources)) {
    s.end = input.scope.end;
    s.opening = { clients: String(openingBalance), own: "0" };
    s.closing = { clients: String(openingBalance + count), own: "0" };
    s.records = structuredClone(records);
    s.origin = id === "chain" ? "local-evm-rpc" : "synthetic-" + id;
    s.blocks = records.map((r) => ({
      number: r.block_number,
      initial_hash: r.block_hash,
      final_hash: r.block_hash,
      head: head.toString(),
    }));
  }
  input.policy.valid_until = input.scope.end;
  for (const a of input.policy.approvals) {
    a.asset = input.scope.asset;
    a.valid_until = input.scope.end;
  }
  const pkg = makePackage(input);
  assert.equal(pkg.report.reconciliation, "consistent_in_scope");
  return pkg;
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

test("custody: crash-recovery resumes MMR frontier and outbox across sequence 1->2 without duplicate leaves or unconfirmed anchor", async () => {
  await withLocalTestSeeds(async () => {
    const trust = testTrust();
    const ddl = OutboxStore.ddl();
  assert.ok(ddl.includes("custody_stream_state"));
  assert.ok(ddl.includes("custody_outbox_batches"));
  assert.ok(ddl.includes("custody_outbox_events"));
  assert.ok(
    ddl.includes("UNIQUE (org_id, stream_id, source_system, source_event_id, revision)"),
  );
  for (const state of Object.values(OUTBOX_STATES)) {
    assert.ok(ddl.includes(`'${state}'`));
  }

  const storeDir = mkdtempSync(join(tmpdir(), "arkhe-outbox-recovery-"));
  const env = await createPilotEvmEnvironment();
  try {
    const pkg1 = await buildBatchPackage(env, 2, 0);
    const storeBeforeCrash = OutboxStore.open(storeDir);

    // (a) + (b): Concurrent redelivery of the same idempotency key + simulated crash BEFORE confirmation.
    await assert.rejects(
      () =>
        anchorPackageBatch({
          store: storeBeforeCrash,
          anchor: env.anchor,
          registry: env.registry,
          operator: env.operator,
          provider: env.provider,
          block: env.block,
          genesis: env.genesis,
          pkg: pkg1,
          sourceSystem: "sapl-custody",
          revision: 1,
          minConfirmations: 3,
          configureStream: true,
          simulateCrashBeforeConfirm: true,
          concurrentRedeliveries: 4,
        }),
      /SIMULATED_CRASH_BEFORE_CONFIRMATION/,
    );

    // Reopen store from disk (process restart simulation).
    const storeAfterCrash = OutboxStore.open(storeDir);
    const eventsAfterCrash = storeAfterCrash.listEvents(
      PILOT_ORG_ID,
      PILOT_STREAM_ID,
    );
    // Exactly 1 MMR leaf per unique (source_system, source_event_id, revision) key.
    assert.equal(eventsAfterCrash.length, 3);
    assert.deepEqual(
      eventsAfterCrash.map((e) => e.leaf_index),
      ["0", "1", "2"],
    );

    // Batch 1 MUST remain SUBMITTED (never CONFIRMED) after crash before confirmation.
    const crashedBatch1 = storeAfterCrash.getBatch(
      PILOT_ORG_ID,
      PILOT_STREAM_ID,
      1,
    );
    assert.equal(crashedBatch1.state, OUTBOX_STATES.SUBMITTED);
    assert.notEqual(crashedBatch1.state, OUTBOX_STATES.CONFIRMED);
    assert.equal(
      storeAfterCrash.getStreamState(PILOT_ORG_ID, PILOT_STREAM_ID)
        .last_sequence,
      "0",
    );

    // Reject conflicting payload for existing idempotency key (fail-closed).
    await assert.rejects(
      () =>
        storeAfterCrash.enqueueEvent({
          orgId: PILOT_ORG_ID,
          streamId: PILOT_STREAM_ID,
          sourceSystem: "sapl-custody",
          sourceEventId: pkg1.manifest.files[0].path,
          revision: 1,
          leafDigest: "0x" + "ff".repeat(32),
          payloadDigest: "0x" + "ee".repeat(32),
        }),
      /OUTBOX_IDEMPOTENCY_CONFLICT/,
    );

    // Reject unconfirmed / failed receipts when attempting to confirm.
    await assert.rejects(
      () =>
        storeAfterCrash.confirmBatch({
          orgId: PILOT_ORG_ID,
          streamId: PILOT_STREAM_ID,
          sequence: 1,
          receipt: { status: 0, hash: crashedBatch1.tx_hash, blockNumber: 1 },
          blockHash: "0x" + "11".repeat(32),
          confirmations: 3,
          minConfirmations: 3,
        }),
      /ANCHOR_RECEIPT_FAILED/,
    );
    await assert.rejects(
      () =>
        storeAfterCrash.confirmBatch({
          orgId: PILOT_ORG_ID,
          streamId: PILOT_STREAM_ID,
          sequence: 1,
          receipt: { status: 1, hash: crashedBatch1.tx_hash, blockNumber: 1 },
          blockHash: "0x" + "11".repeat(32),
          confirmations: 1,
          minConfirmations: 3,
        }),
      /ANCHOR_INSUFFICIENT_CONFIRMATIONS/,
    );

    // Idempotent resumption of batch 1 from SUBMITTED -> CONFIRMED.
    const resumed1 = await anchorPackageBatch({
      store: storeAfterCrash,
      anchor: env.anchor,
      registry: env.registry,
      operator: env.operator,
      provider: env.provider,
      block: env.block,
      genesis: env.genesis,
      pkg: pkg1,
      sourceSystem: "sapl-custody",
      revision: 1,
      minConfirmations: 3,
      configureStream: false,
    });
    assert.equal(resumed1.batch.state, OUTBOX_STATES.CONFIRMED);
    assert.equal(resumed1.batch.sequence, "1");
    assert.equal(resumed1.batch.total_leaf_count, "3");
    assert.equal(
      storeAfterCrash.listEvents(PILOT_ORG_ID, PILOT_STREAM_ID).length,
      3,
    );
    const verified1 = verifyCheckpoint(pkg1, trust);
    assert.equal(verified1.hybrid_signatures_valid, true);
    assert.equal(verified1.sequence, "1");
    assert.equal(verified1.proof_mode, "FULL_SINGLE_BATCH_RECOMPUTATION");

    // (c) Sequence = 2 resumes persisted Frontier and prev_checkpoint_id from batch 1.
    const storeForBatch2 = OutboxStore.open(storeDir);
    const persistedStream = storeForBatch2.getStreamState(
      PILOT_ORG_ID,
      PILOT_STREAM_ID,
    );
    assert.equal(persistedStream.last_sequence, "1");
    assert.equal(persistedStream.last_checkpoint_id, resumed1.batch.checkpoint_id);
    assert.equal(persistedStream.frontier.count, "3");
    assert.equal(persistedStream.frontier.peaks.length, 2);

    const pkg2 = await buildBatchPackage(env, 2, 2);
    const batch2Result = await anchorPackageBatch({
      store: storeForBatch2,
      anchor: env.anchor,
      registry: env.registry,
      operator: env.operator,
      provider: env.provider,
      block: env.block,
      genesis: env.genesis,
      pkg: pkg2,
      sourceSystem: "sapl-custody",
      revision: 2,
      minConfirmations: 3,
      configureStream: false,
      concurrentRedeliveries: 3,
    });

    assert.equal(batch2Result.batch.state, OUTBOX_STATES.CONFIRMED);
    assert.equal(batch2Result.batch.sequence, "2");
    assert.equal(batch2Result.batch.first_leaf_index, "3");
    assert.equal(batch2Result.batch.batch_leaf_count, "3");
    assert.equal(batch2Result.batch.total_leaf_count, "6");
    assert.equal(
      batch2Result.batch.prev_checkpoint_id,
      resumed1.batch.checkpoint_id,
    );
    assert.deepEqual(
      batch2Result.batch.previous_frontier,
      resumed1.batch.next_frontier,
    );
    assert.equal(
      storeForBatch2.listEvents(PILOT_ORG_ID, PILOT_STREAM_ID).length,
      6,
    );

    const replay2 = replay(pkg2, trust);
    assert.equal(replay2.integrity, "valid");
    const verified2 = verifyCheckpoint(pkg2, trust);
    assert.equal(verified2.hybrid_signatures_valid, true);
    assert.equal(verified2.sequence, "2");
    assert.equal(verified2.first_leaf_index, "3");
    assert.equal(verified2.total_leaf_count, "6");
    assert.equal(verified2.prev_checkpoint_id, resumed1.batch.checkpoint_id);
    assert.equal(verified2.proof_mode, "FRONTIER_EXTENSION_RECOMPUTATION");

    // Tampering with previous_frontier or omitting it must fail closed.
    const missingFrontier = structuredClone(pkg2);
    const missingFrontierBody = structuredClone(missingFrontier.anchor.body);
    delete missingFrontierBody.previous_frontier;
    missingFrontier.anchor = signDocument(
      missingFrontierBody,
      14,
      "ARKHE:CUSTODY:ANCHOR:v1",
    );
    assert.throws(
      () => verifyCheckpoint(missingFrontier, trust),
      /PREVIOUS_FRONTIER_MISSING/,
    );
    const tamperedFrontier = structuredClone(pkg2);
    const tamperedFrontierBody = structuredClone(tamperedFrontier.anchor.body);
    tamperedFrontierBody.previous_frontier.peaks[0] = "0x" + "aa".repeat(32);
    tamperedFrontier.anchor = signDocument(
      tamperedFrontierBody,
      14,
      "ARKHE:CUSTODY:ANCHOR:v1",
    );
    assert.throws(() => verifyCheckpoint(tamperedFrontier, trust));

    // (d) Explicit EVIDENCE_GAP on incomplete capture blocks sealing without zero-hash fallback.
    const gapStreamId = keccak256(toUtf8Bytes("ARKHE:CUSTODY:PILOT:STREAM:GAP"));
    const gapResult = await storeForBatch2.enqueueEvent({
      orgId: PILOT_ORG_ID,
      streamId: gapStreamId,
      sourceSystem: "sapl-custody",
      sourceEventId: "incomplete-act-1",
      revision: 1,
      incomplete: true,
      gapReason: "SOURCE_LEDGER_UNAVAILABLE",
    });
    assert.equal(gapResult.event.state, OUTBOX_STATES.EVIDENCE_GAP);
    assert.equal(gapResult.event.leaf_digest, null);
    assert.equal(gapResult.event.gap_reason, "SOURCE_LEDGER_UNAVAILABLE");
    await assert.rejects(
      () =>
        storeForBatch2.sealBatch({
          orgId: PILOT_ORG_ID,
          streamId: gapStreamId,
          manifestDigest: "0x" + "22".repeat(32),
          computeFrontier: () => {
            throw new Error("should not run");
          },
          signCheckpoint: () => {
            throw new Error("should not run");
          },
        }),
      /OUTBOX_EVIDENCE_GAP/,
    );
  } finally {
    await env.local.disconnect();
    rmSync(storeDir, { recursive: true, force: true });
  }
  });
});
