import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
  LIMITS,
  makePackage,
  replay,
  signDocument,
  testTrust,
} from "../custody/core.mjs";
import { scenario } from "../custody/scenarios.mjs";
import {
  OutboxStore,
  OUTBOX_ERROR_CODES,
  OUTBOX_LIMITS,
  OUTBOX_STATES,
  WalCorruptionError,
  atomicWriteFile,
} from "../custody/outbox-store.mjs";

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

test("outbox_schema_sql_allows_evidence_gap_null_digests_and_blocks_non_gap_nulls", async () => {
  const ddl = OutboxStore.ddl();
  // Adapta apenas os tipos especificos do PostgreSQL para SQLite preservando
  // integralmente todas as clausulas NOT NULL, CHECK, UNIQUE e FOREIGN KEY.
  const sqliteCompatibleDdl = ddl
    .replace(/\bBIGSERIAL PRIMARY KEY\b/g, "INTEGER PRIMARY KEY AUTOINCREMENT")
    .replace(/\bTIMESTAMPTZ\b/g, "TEXT")
    .replace(/\bDEFAULT NOW\(\)/g, "DEFAULT CURRENT_TIMESTAMP")
    .replace(/\bJSONB\b/g, "TEXT")
    .replace(/'\[\]'::jsonb/g, "'[]'");

  const db = new DatabaseSync(":memory:");
  const storeDir = mkdtempSync(join(tmpdir(), "arkhe-outbox-ddl-"));
  try {
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec(sqliteCompatibleDdl);
    db.prepare(
      "INSERT INTO custody_stream_state (org_id, stream_id) VALUES (?, ?)",
    ).run(PILOT_ORG_ID, PILOT_STREAM_ID);

    const store = OutboxStore.open(storeDir);
    const gapRes = await store.enqueueEvent({
      orgId: PILOT_ORG_ID,
      streamId: PILOT_STREAM_ID,
      sourceSystem: "sapl-custody",
      sourceEventId: "gap-evt-1",
      revision: 0,
      incomplete: true,
      gapReason: "SOURCE_LEDGER_UNAVAILABLE",
    });
    const pendingRes = await store.enqueueEvent({
      orgId: PILOT_ORG_ID,
      streamId: PILOT_STREAM_ID,
      sourceSystem: "sapl-custody",
      sourceEventId: "ok-evt-1",
      revision: 0,
      leafDigest: "0x" + "11".repeat(32),
      payloadDigest: "0x" + "22".repeat(32),
    });

    const insertEvent = db.prepare(`
      INSERT INTO custody_outbox_events (
        org_id, stream_id, source_system, source_event_id, revision,
        leaf_digest, payload_digest, state, gap_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // EVIDENCE_GAP com leaf_digest = NULL e payload_digest = NULL deve ser aceito.
    assert.doesNotThrow(() => {
      insertEvent.run(
        gapRes.event.org_id,
        gapRes.event.stream_id,
        gapRes.event.source_system,
        gapRes.event.source_event_id,
        Number(gapRes.event.revision),
        gapRes.event.leaf_digest,
        gapRes.event.payload_digest,
        gapRes.event.state,
        gapRes.event.gap_reason,
      );
    });

    // PENDING com digests preenchidos deve ser aceito.
    assert.doesNotThrow(() => {
      insertEvent.run(
        pendingRes.event.org_id,
        pendingRes.event.stream_id,
        pendingRes.event.source_system,
        pendingRes.event.source_event_id,
        Number(pendingRes.event.revision),
        pendingRes.event.leaf_digest,
        pendingRes.event.payload_digest,
        pendingRes.event.state,
        pendingRes.event.gap_reason,
      );
    });

    // Estado nao-gap (PENDING) com leaf_digest = NULL deve ser rejeitado pela constraint CHECK.
    assert.throws(
      () => {
        insertEvent.run(
          PILOT_ORG_ID,
          PILOT_STREAM_ID,
          "sapl-custody",
          "invalid-pending-null-leaf",
          0,
          null,
          "0x" + "33".repeat(32),
          OUTBOX_STATES.PENDING,
          null,
        );
      },
      /CHECK constraint failed/i,
    );

    // Estado nao-gap (PENDING) com payload_digest = NULL tambem deve ser rejeitado.
    assert.throws(
      () => {
        insertEvent.run(
          PILOT_ORG_ID,
          PILOT_STREAM_ID,
          "sapl-custody",
          "invalid-pending-null-payload",
          0,
          "0x" + "44".repeat(32),
          null,
          OUTBOX_STATES.PENDING,
          null,
        );
      },
      /CHECK constraint failed/i,
    );

    // EVIDENCE_GAP sem gap_reason deve ser rejeitado pela constraint CHECK.
    assert.throws(
      () => {
        insertEvent.run(
          PILOT_ORG_ID,
          PILOT_STREAM_ID,
          "sapl-custody",
          "invalid-gap-without-reason",
          0,
          null,
          null,
          OUTBOX_STATES.EVIDENCE_GAP,
          null,
        );
      },
      /CHECK constraint failed/i,
    );
  } finally {
    db.close();
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("outbox_store_open_rejects_mid_wal_corruption_and_lsn_gap", async () => {
  const storeDir = mkdtempSync(join(tmpdir(), "arkhe-outbox-wal-"));
  try {
    const store = OutboxStore.open(storeDir);
    await store.enqueueEvent({
      orgId: PILOT_ORG_ID,
      streamId: PILOT_STREAM_ID,
      sourceSystem: "sapl-custody",
      sourceEventId: "evt-1",
      revision: 0,
      leafDigest: "0x" + "11".repeat(32),
      payloadDigest: "0x" + "aa".repeat(32),
    });
    const snapshotAfterLsn1 = readFileSync(store.statePath, "utf8");

    await store.enqueueEvent({
      orgId: PILOT_ORG_ID,
      streamId: PILOT_STREAM_ID,
      sourceSystem: "sapl-custody",
      sourceEventId: "evt-2",
      revision: 0,
      leafDigest: "0x" + "22".repeat(32),
      payloadDigest: "0x" + "bb".repeat(32),
    });
    await store.enqueueEvent({
      orgId: PILOT_ORG_ID,
      streamId: PILOT_STREAM_ID,
      sourceSystem: "sapl-custody",
      sourceEventId: "evt-3",
      revision: 0,
      leafDigest: "0x" + "33".repeat(32),
      payloadDigest: "0x" + "cc".repeat(32),
    });

    const originalLines = readFileSync(store.walPath, "utf8")
      .split("\n")
      .filter((line) => line.trim().length > 0);
    assert.equal(originalLines.length, 3);

    // 1) Corrupcao na linha 2 com linha 3 valida -> fail-closed sem sobrescrever snapshot.
    writeFileSync(store.statePath, snapshotAfterLsn1, "utf8");
    writeFileSync(
      store.walPath,
      [originalLines[0], '{"lsn":"2","op":"ENQUEUE_EVENT"', originalLines[2]].join(
        "\n",
      ) + "\n",
      "utf8",
    );
    assert.throws(
      () => OutboxStore.open(storeDir),
      (err) =>
        err instanceof WalCorruptionError &&
        err.lineNumber === 2 &&
        err.lsn === null,
    );
    assert.equal(readFileSync(store.statePath, "utf8"), snapshotAfterLsn1);

    // 2) Quebra de continuidade monotonica de LSN (salto 2 -> 4 na linha 3) -> fail-closed sem sobrescrever snapshot.
    const lsn4Line = originalLines[2].replace('"lsn":"3"', '"lsn":"4"');
    writeFileSync(store.statePath, snapshotAfterLsn1, "utf8");
    writeFileSync(
      store.walPath,
      [originalLines[0], originalLines[1], lsn4Line].join("\n") + "\n",
      "utf8",
    );
    assert.throws(
      () => OutboxStore.open(storeDir),
      (err) =>
        err instanceof WalCorruptionError &&
        err.lineNumber === 3 &&
        err.lsn === "4",
    );
    assert.equal(readFileSync(store.statePath, "utf8"), snapshotAfterLsn1);

    // 3) Truncamento exclusivamente na ultima linha nao-vazia (linha 3) -> recupera linhas 1 e 2.
    writeFileSync(store.statePath, snapshotAfterLsn1, "utf8");
    writeFileSync(
      store.walPath,
      [originalLines[0], originalLines[1], '{"lsn":"3","op":"ENQUEUE_EVENT"'].join(
        "\n",
      ),
      "utf8",
    );
    const recovered = OutboxStore.open(storeDir);
    assert.equal(recovered.state.last_lsn, "2");
    assert.deepEqual(
      recovered
        .listEvents(PILOT_ORG_ID, PILOT_STREAM_ID)
        .map((e) => e.source_event_id),
      ["evt-1", "evt-2"],
    );
  } finally {
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("outbox_store_rejects_symlink_targets_in_atomic_write_and_wal", async () => {
  const workDir = mkdtempSync(join(tmpdir(), "arkhe-outbox-symlink-"));
  try {
    // 1) atomicWriteFile rejeita symlink ativo e symlink pendente (dangling) sem gravar no alvo.
    const realFile = join(workDir, "real.txt");
    writeFileSync(realFile, "original", "utf8");
    const activeLink = join(workDir, "active-link.txt");
    symlinkSync(realFile, activeLink);
    assert.throws(
      () => atomicWriteFile(activeLink, "overwrite"),
      new RegExp(OUTBOX_ERROR_CODES.SYMLINK_REJECTED),
    );
    assert.equal(readFileSync(realFile, "utf8"), "original");

    const danglingLink = join(workDir, "dangling-link.txt");
    symlinkSync(join(workDir, "nonexistent.txt"), danglingLink);
    assert.throws(
      () => atomicWriteFile(danglingLink, "overwrite"),
      new RegExp(OUTBOX_ERROR_CODES.SYMLINK_REJECTED),
    );

    // 2) OutboxStore.open rejeita storeDir symlink.
    const realStoreDir = join(workDir, "real-store");
    const store = OutboxStore.open(realStoreDir);
    await store.enqueueEvent({
      orgId: PILOT_ORG_ID,
      streamId: PILOT_STREAM_ID,
      sourceSystem: "sapl-custody",
      sourceEventId: "evt-sym-1",
      revision: 0,
      leafDigest: "0x" + "11".repeat(32),
      payloadDigest: "0x" + "aa".repeat(32),
    });
    const dirLink = join(workDir, "store-dir-link");
    symlinkSync(realStoreDir, dirLink);
    assert.throws(
      () => OutboxStore.open(dirLink),
      new RegExp(OUTBOX_ERROR_CODES.SYMLINK_REJECTED),
    );

    // 3) OutboxStore.open e appendWalLine rejeitam wal.ndjson symlink.
    const walStoreDir = join(workDir, "wal-symlink-store");
    const walStore = OutboxStore.open(walStoreDir);
    const outsideWal = join(workDir, "outside-wal.ndjson");
    writeFileSync(outsideWal, "", "utf8");
    symlinkSync(outsideWal, walStore.walPath);
    assert.throws(
      () => OutboxStore.open(walStoreDir),
      new RegExp(OUTBOX_ERROR_CODES.SYMLINK_REJECTED),
    );
    await assert.rejects(
      () =>
        walStore.enqueueEvent({
          orgId: PILOT_ORG_ID,
          streamId: PILOT_STREAM_ID,
          sourceSystem: "sapl-custody",
          sourceEventId: "evt-sym-wal",
          revision: 0,
          leafDigest: "0x" + "22".repeat(32),
          payloadDigest: "0x" + "bb".repeat(32),
        }),
      new RegExp(OUTBOX_ERROR_CODES.SYMLINK_REJECTED),
    );
    assert.equal(readFileSync(outsideWal, "utf8"), "");
    unlinkSync(walStore.walPath);

    // 4) OutboxStore.open rejeita state.json symlink.
    const stateStoreDir = join(workDir, "state-symlink-store");
    const stateStore = OutboxStore.open(stateStoreDir);
    const outsideState = join(workDir, "outside-state.json");
    writeFileSync(outsideState, "{}", "utf8");
    symlinkSync(outsideState, stateStore.statePath);
    assert.throws(
      () => OutboxStore.open(stateStoreDir),
      new RegExp(OUTBOX_ERROR_CODES.SYMLINK_REJECTED),
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("outbox_store_open_rejects_wal_exceeding_size_limit", async () => {
  assert.equal(OUTBOX_LIMITS.maxWalBytes, LIMITS.file);
  assert.equal(OUTBOX_LIMITS.maxStateBytes, LIMITS.file);
  const storeDir = mkdtempSync(join(tmpdir(), "arkhe-outbox-limit-"));
  try {
    const store = OutboxStore.open(storeDir);
    await store.enqueueEvent({
      orgId: PILOT_ORG_ID,
      streamId: PILOT_STREAM_ID,
      sourceSystem: "sapl-custody",
      sourceEventId: "evt-limit-1",
      revision: 0,
      leafDigest: "0x" + "11".repeat(32),
      payloadDigest: "0x" + "aa".repeat(32),
    });
    const snapshotBefore = readFileSync(store.statePath, "utf8");

    assert.throws(
      () => OutboxStore.open(storeDir, { maxWalBytes: 32 }),
      (err) =>
        err instanceof WalCorruptionError &&
        err.reason === OUTBOX_ERROR_CODES.WAL_SIZE_LIMIT_EXCEEDED,
    );
    assert.equal(readFileSync(store.statePath, "utf8"), snapshotBefore);

    for (const badLimit of [0, -1, 1.5, Number.NaN, LIMITS.file + 1]) {
      assert.throws(
        () => OutboxStore.open(storeDir, { maxWalBytes: badLimit }),
        new RegExp(OUTBOX_ERROR_CODES.INVALID_LIMIT),
      );
    }
  } finally {
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("outbox_store_open_rejects_non_monotonic_lsn_and_unknown_wal_fields", async () => {
  const storeDir = mkdtempSync(join(tmpdir(), "arkhe-outbox-strict-wal-"));
  try {
    const store = OutboxStore.open(storeDir);
    await store.enqueueEvent({
      orgId: PILOT_ORG_ID,
      streamId: PILOT_STREAM_ID,
      sourceSystem: "sapl-custody",
      sourceEventId: "evt-1",
      revision: 0,
      leafDigest: "0x" + "11".repeat(32),
      payloadDigest: "0x" + "aa".repeat(32),
    });
    const snapshotAfterLsn1 = readFileSync(store.statePath, "utf8");
    await store.enqueueEvent({
      orgId: PILOT_ORG_ID,
      streamId: PILOT_STREAM_ID,
      sourceSystem: "sapl-custody",
      sourceEventId: "evt-2",
      revision: 0,
      leafDigest: "0x" + "22".repeat(32),
      payloadDigest: "0x" + "bb".repeat(32),
    });
    const lines = readFileSync(store.walPath, "utf8")
      .split("\n")
      .filter((line) => line.trim().length > 0);
    assert.equal(lines.length, 2);

    // 1) LSN duplicado (1 -> 1) -> falha fail-closed.
    writeFileSync(store.statePath, snapshotAfterLsn1, "utf8");
    writeFileSync(
      store.walPath,
      [lines[0], lines[0]].join("\n") + "\n",
      "utf8",
    );
    assert.throws(
      () => OutboxStore.open(storeDir),
      (err) =>
        err instanceof WalCorruptionError &&
        err.reason === OUTBOX_ERROR_CODES.WAL_LSN_DISCONTINUITY &&
        err.lineNumber === 2,
    );
    assert.equal(readFileSync(store.statePath, "utf8"), snapshotAfterLsn1);

    // 2) LSN decrescente (2 -> 1) -> falha fail-closed.
    writeFileSync(store.statePath, snapshotAfterLsn1, "utf8");
    writeFileSync(
      store.walPath,
      [lines[1], lines[0]].join("\n") + "\n",
      "utf8",
    );
    assert.throws(
      () => OutboxStore.open(storeDir),
      (err) =>
        err instanceof WalCorruptionError &&
        err.reason === OUTBOX_ERROR_CODES.WAL_LSN_DISCONTINUITY &&
        err.lineNumber === 2,
    );
    assert.equal(readFileSync(store.statePath, "utf8"), snapshotAfterLsn1);

    // 3) Campo desconhecido no topo do registro WAL -> falha fail-closed sem descartar silenciosamente.
    const parsedLine1 = JSON.parse(lines[0]);
    const extraTopFieldLine = JSON.stringify({
      extra: "injected",
      lsn: parsedLine1.lsn,
      op: parsedLine1.op,
      payload: parsedLine1.payload,
    });
    writeFileSync(store.statePath, snapshotAfterLsn1, "utf8");
    writeFileSync(store.walPath, extraTopFieldLine + "\n", "utf8");
    assert.throws(
      () => OutboxStore.open(storeDir),
      (err) =>
        err instanceof WalCorruptionError &&
        err.reason === OUTBOX_ERROR_CODES.WAL_UNKNOWN_FIELD &&
        err.lineNumber === 1,
    );
    assert.equal(readFileSync(store.statePath, "utf8"), snapshotAfterLsn1);

    // 4) Operacao WAL desconhecida -> falha fail-closed mesmo quando ja no snapshot.
    const unknownOpLine = JSON.stringify({
      lsn: "1",
      op: "UNKNOWN_OP",
      payload: {},
    });
    writeFileSync(store.statePath, snapshotAfterLsn1, "utf8");
    writeFileSync(store.walPath, unknownOpLine + "\n", "utf8");
    assert.throws(
      () => OutboxStore.open(storeDir),
      (err) =>
        err instanceof WalCorruptionError &&
        err.reason === OUTBOX_ERROR_CODES.WAL_UNKNOWN_OP &&
        err.lineNumber === 1,
    );
    assert.equal(readFileSync(store.statePath, "utf8"), snapshotAfterLsn1);

    // 5) Campo desconhecido dentro de payload -> falha fail-closed.
    const extraPayloadLine = JSON.stringify({
      lsn: parsedLine1.lsn,
      op: parsedLine1.op,
      payload: {
        event: parsedLine1.payload.event,
        extra_field: "tampered",
        key: parsedLine1.payload.key,
        org_id: parsedLine1.payload.org_id,
        stream_id: parsedLine1.payload.stream_id,
      },
    });
    writeFileSync(store.statePath, snapshotAfterLsn1, "utf8");
    writeFileSync(store.walPath, extraPayloadLine + "\n", "utf8");
    assert.throws(
      () => OutboxStore.open(storeDir),
      (err) =>
        err instanceof WalCorruptionError &&
        err.reason === OUTBOX_ERROR_CODES.WAL_UNKNOWN_FIELD &&
        err.lineNumber === 1,
    );
    assert.equal(readFileSync(store.statePath, "utf8"), snapshotAfterLsn1);
  } finally {
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("outbox_store_truncates_partial_tail_wal_and_survives_subsequent_writes_and_restart", async () => {
  const storeDir = mkdtempSync(join(tmpdir(), "arkhe-outbox-wal-tail-"));
  try {
    const store = OutboxStore.open(storeDir);
    await store.enqueueEvent({
      orgId: PILOT_ORG_ID,
      streamId: PILOT_STREAM_ID,
      sourceSystem: "sapl-custody",
      sourceEventId: "evt-1",
      revision: 0,
      leafDigest: "0x" + "11".repeat(32),
      payloadDigest: "0x" + "aa".repeat(32),
    });
    await store.enqueueEvent({
      orgId: PILOT_ORG_ID,
      streamId: PILOT_STREAM_ID,
      sourceSystem: "sapl-custody",
      sourceEventId: "evt-2",
      revision: 0,
      leafDigest: "0x" + "22".repeat(32),
      payloadDigest: "0x" + "bb".repeat(32),
    });

    // Simula crash durante escrita parcial na ultima linha de wal.ndjson (sem '\n').
    const walBeforeCrash = readFileSync(store.walPath, "utf8");
    writeFileSync(
      store.walPath,
      walBeforeCrash + '{"lsn":"3","op":"ENQUEUE_EVENT"',
      "utf8",
    );

    const recovered = OutboxStore.open(storeDir);
    assert.equal(recovered.state.last_lsn, "2");

    await recovered.enqueueEvent({
      orgId: PILOT_ORG_ID,
      streamId: PILOT_STREAM_ID,
      sourceSystem: "sapl-custody",
      sourceEventId: "evt-3",
      revision: 0,
      leafDigest: "0x" + "33".repeat(32),
      payloadDigest: "0x" + "cc".repeat(32),
    });
    await recovered.enqueueEvent({
      orgId: PILOT_ORG_ID,
      streamId: PILOT_STREAM_ID,
      sourceSystem: "sapl-custody",
      sourceEventId: "evt-4",
      revision: 0,
      leafDigest: "0x" + "44".repeat(32),
      payloadDigest: "0x" + "dd".repeat(32),
    });

    const reopened = OutboxStore.open(storeDir);
    assert.equal(recovered.recoveredTruncatedTail, true);
    assert.equal(reopened.recoveredTruncatedTail, false);
    assert.equal(reopened.state.last_lsn, "4");
    assert.deepEqual(
      reopened
        .listEvents(PILOT_ORG_ID, PILOT_STREAM_ID)
        .map((e) => e.source_event_id),
      ["evt-1", "evt-2", "evt-3", "evt-4"],
    );
  } finally {
    rmSync(storeDir, { recursive: true, force: true });
  }
});
