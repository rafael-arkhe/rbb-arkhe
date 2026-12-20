import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import solc from "solc";
import ganache from "ganache";
import {
  BrowserProvider,
  ContractFactory,
  keccak256,
  toUtf8Bytes,
} from "ethers";
import assert from "node:assert/strict";
import { scenario } from "./scenarios.mjs";
import {
  canonical,
  digest,
  makePackage,
  replay,
  signDocument,
  testTrust,
  reconcile,
} from "./core.mjs";
import { frontier, signedCheckpoint, verifyCheckpoint } from "./checkpoint.mjs";
import {
  OutboxStore,
  OUTBOX_STATES,
  atomicWriteFile,
} from "./outbox-store.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const get = (name) => readFileSync(resolve(root, "contracts", name), "utf8");
const token =
  "pragma solidity 0.8.30; contract TestToken { mapping(address=>uint256) public balanceOf; address immutable owner=msg.sender; event Transfer(address indexed from,address indexed to,uint256 value); function mint(address to,uint256 value) external { require(msg.sender==owner); balanceOf[to]+=value; emit Transfer(address(0),to,value); } }";

const PILOT_ORG_ID = keccak256(toUtf8Bytes("ARKHE:CUSTODY:PILOT:ORG:1"));
const PILOT_STREAM_ID = keccak256(toUtf8Bytes("ARKHE:CUSTODY:PILOT:STREAM:1"));

const hexToBytes = (x) => [...Buffer.from(x.replace(/^0x/, ""), "hex")];

function toAnchorHeader(checkpointHeader) {
  return Object.fromEntries(
    Object.entries(checkpointHeader).map(([k, v]) => [
      k,
      k === "anchor_chain_id" ? BigInt(v) : v,
    ]),
  );
}

export async function createPilotEvmEnvironment() {
  const sources = {
    "ArkheCheckpointAnchor.sol": { content: get("ArkheCheckpointAnchor.sol") },
    "RegistryFixture.sol": { content: get("fixtures/RegistryFixture.sol") },
    "TestToken.sol": { content: token },
  };
  const compiled = JSON.parse(
    solc.compile(
      JSON.stringify({
        language: "Solidity",
        sources,
        settings: {
          optimizer: { enabled: true, runs: 200 },
          viaIR: true,
          evmVersion: "shanghai",
          outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
        },
      }),
    ),
  );
  assert.deepEqual(
    (compiled.errors ?? []).filter((e) => e.severity === "error"),
    [],
  );
  const local = ganache.provider({
    logging: { quiet: true },
    chain: {
      chainId: 1337,
      hardfork: "shanghai",
      time: new Date(1803772800 * 1000),
    },
    miner: { timestampIncrement: 1 },
    wallet: { deterministic: true, totalAccounts: 3 },
  });
  const provider = new BrowserProvider(local);
  provider.pollingInterval = 10;
  const admin = await provider.getSigner(0),
    operator = await provider.getSigner(1),
    client = await provider.getSigner(2);
  const deploy = async (file, name, args = []) => {
    const a = compiled.contracts[file][name];
    const c = await new ContractFactory(
      a.abi,
      a.evm.bytecode.object,
      admin,
    ).deploy(...args);
    await c.waitForDeployment();
    return c;
  };
  const block = async (n) =>
    provider.send("eth_getBlockByNumber", [
      typeof n === "string" ? n : "0x" + n.toString(16),
      false,
    ]);
  const genesis = (await block(0)).hash;
  const registry = await deploy("RegistryFixture.sol", "RegistryFixture");
  const anchor = await deploy(
    "ArkheCheckpointAnchor.sol",
    "ArkheCheckpointAnchor",
    [await registry.getAddress(), genesis],
  );
  const asset = await deploy("TestToken.sol", "TestToken");
  return {
    local,
    provider,
    admin,
    operator,
    client,
    block,
    genesis,
    registry,
    anchor,
    asset,
    sources,
  };
}

export async function configurePilotAnchorStream({
  registry,
  anchor,
  operator,
  genesis,
  policyDigest,
  mmrProfileDigest,
  ed25519KeyId,
  mldsaKeyId,
  power = 1,
}) {
  const sourceNetworkId = keccak256(
    toUtf8Bytes("ARKHE:CUSTODY:PILOT:EVM:1337:" + genesis.slice(2)),
  );
  await (
    await registry.setOrg(PILOT_ORG_ID, await operator.getAddress(), power, true)
  ).wait();
  await (
    await registry.setKeys(
      PILOT_ORG_ID,
      1,
      ed25519KeyId,
      mldsaKeyId,
      1803772700,
      1803782800,
      true,
    )
  ).wait();
  await (
    await anchor.configureStream(
      PILOT_ORG_ID,
      PILOT_STREAM_ID,
      mmrProfileDigest,
      sourceNetworkId,
      policyDigest,
      4,
    )
  ).wait();
}

export async function anchorPackageBatch({
  store,
  anchor,
  registry,
  operator,
  provider,
  block,
  genesis,
  pkg,
  sourceSystem = "custody-pilot",
  revision = 1,
  minConfirmations = 3,
  configureStream = false,
  simulateCrashBeforeConfirm = false,
  concurrentRedeliveries = 1,
}) {
  const fixture = JSON.parse(
    readFileSync(resolve(root, "fixtures/protocol-v3.json"), "utf8"),
  );
  const manifestDigest = digest(pkg.manifest);
  const sourceNetworkId = keccak256(
    toUtf8Bytes("ARKHE:CUSTODY:PILOT:EVM:1337:" + genesis.slice(2)),
  );

  let batch = store.getResumableBatch(PILOT_ORG_ID, PILOT_STREAM_ID);
  if (!batch) {
    const enqueueTasks = [];
    for (const file of pkg.manifest.files) {
      const leafDigest = digest(file);
      for (let attempt = 0; attempt < concurrentRedeliveries; attempt++) {
        enqueueTasks.push(
          store.enqueueEvent({
            orgId: PILOT_ORG_ID,
            streamId: PILOT_STREAM_ID,
            sourceSystem,
            sourceEventId: file.path,
            revision,
            leafDigest,
            payloadDigest: file.digest,
          }),
        );
      }
    }
    await Promise.all(enqueueTasks);

    batch = await store.sealBatch({
      orgId: PILOT_ORG_ID,
      streamId: PILOT_STREAM_ID,
      manifestDigest,
      computeFrontier: ({
        previousFrontier,
        records,
        sequence,
        firstLeafIndex,
        prevCheckpointId,
      }) =>
        frontier(pkg, {
          previousFrontier,
          records,
          sequence,
          firstLeafIndex,
          prevCheckpointId,
        }),
      signCheckpoint: async ({
        sequence,
        firstLeafIndex,
        batchLeafCount,
        totalLeafCount,
        prevCheckpointId,
        mmrRoot,
        mmrProfileDigest,
      }) => {
        const h = { ...fixture.header };
        h.anchor_genesis_hash = hexToBytes(genesis);
        h.registry_address = hexToBytes(await registry.getAddress());
        h.anchor_address = hexToBytes(await anchor.getAddress());
        h.org_id = hexToBytes(PILOT_ORG_ID);
        h.stream_id = hexToBytes(PILOT_STREAM_ID);
        h.source_kind = 4;
        h.source_network_id = hexToBytes(sourceNetworkId);
        h.source_manifest_present = true;
        h.source_manifest_digest = hexToBytes(digest(pkg.input.sources));
        h.policy_digest = hexToBytes(pkg.manifest.policy_digest);
        h.mmr_root = hexToBytes(mmrRoot);
        h.mmr_profile_digest = hexToBytes(mmrProfileDigest);
        h.batch_manifest_digest = hexToBytes(manifestDigest);
        h.sequence = Number(sequence);
        h.prev_present = BigInt(sequence) > 1n;
        h.prev_checkpoint_id = hexToBytes(prevCheckpointId);
        h.first_leaf_index = Number(firstLeafIndex);
        h.batch_leaf_count = Number(batchLeafCount);
        h.total_leaf_count = Number(totalLeafCount);
        h.declared_signed_at = Number(
          BigInt((await block("latest")).timestamp),
        );
        const checkpoint = signedCheckpoint(h);
        const header = toAnchorHeader(checkpoint.header);
        const ed = "0x" + checkpoint.ed;
        const ml = "0x" + checkpoint.ml.join("");
        const checkpointId = await anchor.checkpointId(header);
        const envelopeCommitment = await anchor.envelopeCommitment(
          header,
          ed,
          ml,
        );
        return { checkpoint, checkpointId, envelopeCommitment };
      },
    });
  }

  const checkpoint = batch.checkpoint;
  const header = toAnchorHeader(checkpoint.header);
  const ed = "0x" + checkpoint.ed;
  const ml = "0x" + checkpoint.ml.join("");

  if (configureStream) {
    await configurePilotAnchorStream({
      registry,
      anchor,
      operator,
      genesis,
      policyDigest: checkpoint.header.policy_digest,
      mmrProfileDigest: checkpoint.header.mmr_profile_digest,
      ed25519KeyId: checkpoint.header.ed25519_key_id,
      mldsaKeyId: checkpoint.header.mldsa_key_id,
      power: Number(checkpoint.header.power),
    });
  }

  const tx = await anchor.connect(operator).record(header, ed, ml);
  batch = await store.markSubmitted({
    orgId: PILOT_ORG_ID,
    streamId: PILOT_STREAM_ID,
    sequence: batch.sequence,
    txHash: tx.hash,
  });

  if (simulateCrashBeforeConfirm) {
    // Wait for tx mining so the chain may already hold the record, while local outbox crashes BEFORE confirmation.
    await tx.wait();
    const err = new Error("SIMULATED_CRASH_BEFORE_CONFIRMATION");
    err.batch = batch;
    throw err;
  }

  const receipt = await tx.wait();
  assert.equal(receipt.status, 1);
  const streamKey = await anchor.streamKey(header.org_id, header.stream_id);
  const onChainRecord = await anchor.records(
    streamKey,
    BigInt(batch.sequence),
  );
  assert.equal(onChainRecord.exists, true);
  assert.equal(onChainRecord.id, batch.checkpoint_id);
  assert.equal(onChainRecord.commitment, batch.envelope_commitment);
  assert.equal(onChainRecord.root, header.mmr_root);
  assert.equal(onChainRecord.count, BigInt(batch.total_leaf_count));
  if (receipt.logs.length > 0) {
    const event = anchor.interface.parseLog(receipt.logs[0]);
    assert.equal(
      receipt.logs[0].address.toLowerCase(),
      (await anchor.getAddress()).toLowerCase(),
    );
    assert.equal(event.args.checkpointId, batch.checkpoint_id);
    assert.equal(event.args.commitment, batch.envelope_commitment);
  }

  for (let i = 0; i < minConfirmations; i++) await provider.send("evm_mine", []);
  const latestBlock = BigInt((await block("latest")).number);
  const confirmations = latestBlock - BigInt(receipt.blockNumber);
  const observed = await block(receipt.blockNumber);

  batch = await store.confirmBatch({
    orgId: PILOT_ORG_ID,
    streamId: PILOT_STREAM_ID,
    sequence: batch.sequence,
    receipt,
    blockHash: observed.hash,
    confirmations: confirmations.toString(),
    minConfirmations,
    onChainRecord,
  });
  assert.equal(batch.state, OUTBOX_STATES.CONFIRMED);

  const anchorBody = {
    manifest_digest: manifestDigest,
    checkpoint,
    observation: {
      mode: "LOCAL_OPERATOR_ATTESTED",
      genesis,
      chain_id: "1337",
      contract: (await anchor.getAddress()).toLowerCase(),
      runtime_code_digest: keccak256(
        await provider.send("eth_getCode", [
          await anchor.getAddress(),
          "latest",
        ]),
      ),
      transaction: receipt.hash,
      block_number: String(receipt.blockNumber),
      block_hash: observed.hash,
      checkpoint_id: batch.checkpoint_id,
      envelope_commitment: batch.envelope_commitment,
      root: onChainRecord.root,
      count: onChainRecord.count.toString(),
      receipt_status: "1",
    },
  };
  if (BigInt(batch.sequence) > 1n) {
    anchorBody.previous_frontier = batch.previous_frontier;
  }
  pkg.anchor = signDocument(anchorBody, 14, "ARKHE:CUSTODY:ANCHOR:v1");
  return { batch, pkg, receipt, onChainRecord };
}

export async function executePilot(outputDirectory, options = {}) {
  const env = await createPilotEvmEnvironment();
  const ephemeralStoreDir =
    options.storeDir ??
    (outputDirectory
      ? resolve(outputDirectory, "outbox")
      : mkdtempSync(join(tmpdir(), "arkhe-custody-outbox-")));
  const cleanupStoreDir = !options.storeDir && !outputDirectory;
  const { local, provider, operator, client, block, genesis, registry, anchor, asset, sources } = env;
  try {
    const input = scenario(100);
    input.scope.genesis = genesis;
    input.scope.asset = (await asset.getAddress()).toLowerCase();
    input.scope.end = String(1803782800);
    const records = [];
    for (let i = 0; i < 100; i++) {
      const receipt = await (
        await asset.mint(await client.getAddress(), 1)
      ).wait();
      const b = await block(receipt.blockNumber);
      const log = receipt.logs[0];
      assert.equal(asset.interface.parseLog(log).args.value, 1n);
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
    assert.equal(await asset.balanceOf(await client.getAddress()), 100n);
    const pkg = makePackage(input);
    assert.equal(pkg.report.reconciliation, "consistent_in_scope");

    const store = OutboxStore.open(ephemeralStoreDir);
    await anchorPackageBatch({
      store,
      anchor,
      registry,
      operator,
      provider,
      block,
      genesis,
      pkg,
      sourceSystem: "custody-pilot",
      revision: 1,
      minConfirmations: 3,
      configureStream: true,
    });

    for (const r of records)
      assert.equal((await block(Number(r.block_number))).hash, r.block_hash);
    const trust = testTrust();
    const result = {
      ...replay(pkg, trust),
      checkpoint: verifyCheckpoint(pkg, trust),
    };
    // Actual alternative branch, exported as a separate negative scenario.
    const snapshot = await provider.send("evm_snapshot", []);
    const orphanReceipt = await (
      await asset.mint(await client.getAddress(), 1)
    ).wait();
    const orphan = await block(orphanReceipt.blockNumber);
    assert.equal(await provider.send("evm_revert", [snapshot]), true);
    const replacementReceipt = await (
      await asset.mint(await client.getAddress(), 2)
    ).wait();
    const replacement = await block(replacementReceipt.blockNumber);
    assert.equal(orphan.number, replacement.number);
    assert.notEqual(orphan.hash, replacement.hash);
    const conflict = structuredClone(input);
    conflict.sources.chain.blocks.push({
      number: BigInt(orphan.number).toString(),
      initial_hash: orphan.hash,
      final_hash: replacement.hash,
      head: (BigInt(orphan.number) + 3n).toString(),
    });
    const reorgReport = reconcile(conflict);
    assert.equal(reorgReport.coverage, "insufficient");
    assert.ok(
      reorgReport.exceptions.some((e) => e.code === "REFERENCE_BLOCK_CONFLICT"),
    );
    const metadata = {
      format: "arkhe-custody-execution/1",
      solc: solc.version(),
      chain_id: "1337",
      transfers: "100",
      test_keys_public: true,
      source_digests: Object.fromEntries(
        Object.entries(sources).map(([name, s]) => [
          name,
          keccak256(toUtf8Bytes(s.content)),
        ]),
      ),
      result,
      reorg: reorgReport,
    };
    if (outputDirectory) {
      for (const [name, value] of Object.entries({
        "package.json": pkg,
        "trust.json": testTrust(),
        "result.json": result,
        "execution.json": metadata,
      }))
        atomicWriteFile(resolve(outputDirectory, name), canonical(value));
    }
    return { pkg, result, metadata };
  } finally {
    await local.disconnect();
    if (cleanupStoreDir) {
      rmSync(ephemeralStoreDir, { recursive: true, force: true });
    }
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  executePilot(
    resolve(process.argv[2] ?? resolve(root, "test-results/custody")),
  )
    .then((r) =>
      process.stdout.write(
        JSON.stringify({
          transfers: r.metadata.transfers,
          result: r.result.report.reconciliation,
          anchor: r.result.anchor,
        }) + "\n",
      ),
    )
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    });
}
