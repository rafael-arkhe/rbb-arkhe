import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { FORMAT, digest, fail, verifyDocument } from "./core.mjs";
import { AbiCoder, keccak256, concat, toUtf8Bytes } from "ethers";
import { readFileSync } from "node:fs";
const root = fileURLToPath(new URL("../", import.meta.url));
export const LOCAL_TEST_SEEDS_ENV = "ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS";
export const LOCAL_FIXTURE_CHAIN_ID_HEX =
  "0x" + BigInt(1337).toString(16).padStart(64, "0");
function isLocalFixtureChainId(chainId) {
  if (Array.isArray(chainId) && chainId.length === 32) {
    return (
      "0x" + Buffer.from(chainId).toString("hex") === LOCAL_FIXTURE_CHAIN_ID_HEX
    );
  }
  if (typeof chainId === "string") {
    return chainId.toLowerCase() === LOCAL_FIXTURE_CHAIN_ID_HEX;
  }
  if (typeof chainId === "number" || typeof chainId === "bigint") {
    return BigInt(chainId) === 1337n;
  }
  return false;
}
function requireLocalTestSeedOptIn(chainId) {
  if (process.env[LOCAL_TEST_SEEDS_ENV] !== "1")
    fail("LOCAL_TEST_SEEDS_DISABLED");
  if (!isLocalFixtureChainId(chainId)) fail("FIXTURE_CHAIN_ONLY");
}
function strictKeys(value, expected, code = "SCHEMA") {
  if (
    !value ||
    Array.isArray(value) ||
    typeof value !== "object" ||
    Object.keys(value).sort().join(",") !== expected.split(" ").sort().join(",")
  )
    fail(code);
}
function call(name, request) {
  const binary = resolve(
    root,
    "protocol/target/debug/examples/" +
      name +
      (process.platform === "win32" ? ".exe" : ""),
  );
  return JSON.parse(
    execFileSync(binary, [], {
      input: JSON.stringify(request),
      maxBuffer: 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    }).toString(),
  );
}
const ZERO_BYTES32 = "0x" + "00".repeat(32);

function normalizeFrontier(value) {
  if (!value) return null;
  if (
    typeof value !== "object" ||
    Array.isArray(value) ||
    !Array.isArray(value.peaks)
  )
    fail("FRONTIER_INVALID");
  const count = BigInt(String(value.count));
  if (count < 0n || count > BigInt(Number.MAX_SAFE_INTEGER))
    fail("FRONTIER_INVALID");
  const peaks = value.peaks.map((p) => {
    if (typeof p !== "string") fail("FRONTIER_INVALID");
    const clean = p.replace(/^0x/, "");
    if (!/^[0-9a-f]{64}$/i.test(clean)) fail("FRONTIER_INVALID");
    return clean.toLowerCase();
  });
  return { count: count.toString(), peaks };
}

export function mmrRequest(pkg, options = {}) {
  const previousFrontier = normalizeFrontier(
    options.previousFrontier ??
      options.previous_frontier ??
      pkg.anchor?.body?.previous_frontier ??
      null,
  );
  const records =
    options.records ??
    pkg.manifest.files.map((entry) => digest(entry).slice(2));
  const request = {
    records: records.map((r) => r.replace(/^0x/, "")),
    manifest_digest: digest(pkg.manifest).slice(2),
    envelope: null,
  };
  if (previousFrontier) request.previous_frontier = previousFrontier;
  const sequence = options.sequence;
  if (sequence !== undefined && sequence !== null)
    request.sequence = String(sequence);
  const firstLeafIndex = options.firstLeafIndex ?? options.first_leaf_index;
  if (firstLeafIndex !== undefined && firstLeafIndex !== null)
    request.first_leaf_index = String(firstLeafIndex);
  const prevCheckpointId =
    options.prevCheckpointId ?? options.prev_checkpoint_id;
  if (prevCheckpointId !== undefined && prevCheckpointId !== null)
    request.prev_checkpoint_id = prevCheckpointId.replace(/^0x/, "");
  return request;
}
export function frontier(pkg, options = {}) {
  return call("custody_bridge", mmrRequest(pkg, options));
}
export function signedCheckpoint(header) {
  requireLocalTestSeedOptIn(header?.anchor_chain_id);
  const signed = call("rbb_sign_fixture", header);
  // Strings for all domain integers; long signature split into bounded chunks.
  const h = Object.fromEntries(
    Object.entries(signed.envelope.header).map(([k, v]) => [
      k,
      Array.isArray(v)
        ? "0x" + Buffer.from(v).toString("hex")
        : typeof v === "number"
          ? String(v)
          : v,
    ]),
  );
  return {
    header: h,
    ed: Buffer.from(signed.envelope.ed25519_signature).toString("hex"),
    ml: Buffer.from(signed.envelope.mldsa_signature)
      .toString("hex")
      .match(/.{1,2048}/g),
  };
}
export function rawEnvelope(checkpoint) {
  strictKeys(checkpoint, "header ed ml", "SCHEMA");
  if (
    typeof checkpoint.ed !== "string" ||
    !/^[0-9a-f]{128}$/.test(checkpoint.ed)
  )
    fail("SIGNATURE_FORMAT");
  if (
    !Array.isArray(checkpoint.ml) ||
    checkpoint.ml.length < 1 ||
    checkpoint.ml.length > 8
  )
    fail("RESOURCE_LIMIT");
  for (const chunk of checkpoint.ml) {
    if (typeof chunk !== "string" || !/^[0-9a-f]{1,2048}$/.test(chunk))
      fail("SIGNATURE_FORMAT");
  }
  const mlHex = checkpoint.ml.join("");
  if (mlHex.length !== 4840) fail("SIGNATURE_FORMAT");
  const header = Object.fromEntries(
    Object.entries(checkpoint.header).map(([k, v]) => [
      k,
      typeof v === "string" && v.startsWith("0x")
        ? [...Buffer.from(v.slice(2), "hex")]
        : typeof v === "string"
          ? Number(v)
          : v,
    ]),
  );
  for (const v of Object.values(header))
    if (typeof v === "number" && !Number.isSafeInteger(v)) fail("INTEGER");
  return {
    header,
    ed25519_signature: [...Buffer.from(checkpoint.ed, "hex")],
    mldsa_signature: [...Buffer.from(mlHex, "hex")],
  };
}
function validateExternalTrust(trust) {
  if (!trust || typeof trust !== "object" || Array.isArray(trust))
    fail("TRUST_ANCHOR_REQUIRED");
  const keys = Object.keys(trust).sort().join(",");
  const baseKeys = "anchor,format,rulesets,sources,test_keys_public";
  const withCheckpointKey =
    "anchor,checkpoint_key,format,rulesets,sources,test_keys_public";
  if (keys !== baseKeys && keys !== withCheckpointKey)
    fail("TRUST_ANCHOR_INVALID");
  if (trust.format !== FORMAT) fail("VERSION");
  strictKeys(trust.sources, "chain custody ledger", "TRUST_ANCHOR_INVALID");
  if (typeof trust.anchor !== "string" || !/^[0-9a-f]+$/.test(trust.anchor))
    fail("TRUST_ANCHOR_INVALID");
  if (trust.checkpoint_key !== undefined) {
    strictKeys(trust.checkpoint_key, "ed25519 mldsa", "TRUST_ANCHOR_INVALID");
  }
}
export function verifyCheckpoint(pkg, trust, options = {}) {
  validateExternalTrust(trust);
  if (!pkg?.anchor) fail("CHECKPOINT_MISSING");
  if (
    !verifyDocument(pkg.anchor, trust.anchor, "ARKHE:CUSTODY:ANCHOR:v1") ||
    pkg.anchor.body.manifest_digest !== digest(pkg.manifest)
  )
    fail("ANCHOR_ATTESTATION");
  const anchorBodyKeys =
    pkg.anchor.body &&
    typeof pkg.anchor.body === "object" &&
    !Array.isArray(pkg.anchor.body)
      ? Object.keys(pkg.anchor.body).sort().join(",")
      : "";
  if (
    anchorBodyKeys !== "checkpoint,manifest_digest,observation" &&
    anchorBodyKeys !==
      "checkpoint,manifest_digest,observation,previous_frontier"
  )
    fail("SCHEMA");
  const checkpoint = pkg.anchor.body.checkpoint;
  if (!checkpoint) fail("CHECKPOINT_MISSING");
  strictKeys(checkpoint, "header ed ml", "SCHEMA");
  const h = checkpoint.header;
  if (
    h.source_kind !== "4" ||
    h.policy_digest !== pkg.manifest.policy_digest ||
    h.source_manifest_digest !== digest(pkg.input.sources) ||
    h.source_manifest_present !== true ||
    h.anchor_genesis_hash !== pkg.input.scope.genesis ||
    h.anchor_chain_id !== LOCAL_FIXTURE_CHAIN_ID_HEX
  )
    fail("CHECKPOINT_BINDING");
  const sequence = BigInt(String(h.sequence ?? "0"));
  const firstLeafIndex = BigInt(String(h.first_leaf_index ?? "0"));
  const batchLeafCount = BigInt(String(h.batch_leaf_count ?? "0"));
  const totalLeafCount = BigInt(String(h.total_leaf_count ?? "0"));
  if (
    sequence < 1n ||
    firstLeafIndex < 0n ||
    batchLeafCount < 1n ||
    firstLeafIndex + batchLeafCount !== totalLeafCount
  )
    fail("CHECKPOINT_BINDING");
  if (
    options.sequence !== undefined &&
    options.sequence !== null &&
    BigInt(String(options.sequence)) !== sequence
  )
    fail("CHECKPOINT_BINDING");
  const expectedPrevId =
    options.prevCheckpointId ?? options.prev_checkpoint_id ?? null;
  if (expectedPrevId !== null && h.prev_checkpoint_id !== expectedPrevId)
    fail("CHECKPOINT_BINDING");
  const previousFrontier = normalizeFrontier(
    options.previousFrontier ??
      options.previous_frontier ??
      pkg.anchor?.body?.previous_frontier ??
      null,
  );
  if (sequence === 1n) {
    if (
      h.prev_present !== false ||
      h.prev_checkpoint_id !== ZERO_BYTES32 ||
      firstLeafIndex !== 0n
    )
      fail("CHECKPOINT_BINDING");
    if (
      previousFrontier &&
      (previousFrontier.count !== "0" || previousFrontier.peaks.length !== 0)
    )
      fail("CHECKPOINT_BINDING");
  } else {
    if (
      h.prev_present !== true ||
      h.prev_checkpoint_id === ZERO_BYTES32 ||
      firstLeafIndex === 0n
    )
      fail("CHECKPOINT_BINDING");
    if (!previousFrontier) fail("PREVIOUS_FRONTIER_MISSING");
    if (BigInt(previousFrontier.count) !== firstLeafIndex)
      fail("CHECKPOINT_BINDING");
  }
  const vector = JSON.parse(
    readFileSync(resolve(root, "fixtures/protocol-v3.json"), "utf8"),
  );
  if (
    h.org_id !== keccak256(toUtf8Bytes("ARKHE:CUSTODY:PILOT:ORG:1")) ||
    h.stream_id !== keccak256(toUtf8Bytes("ARKHE:CUSTODY:PILOT:STREAM:1")) ||
    h.power !== String(vector.header.power) ||
    h.source_network_id !==
      keccak256(
        toUtf8Bytes(
          "ARKHE:CUSTODY:PILOT:EVM:1337:" + pkg.input.scope.genesis.slice(2),
        ),
      )
  )
    fail("CHECKPOINT_BINDING");
  const coder = AbiCoder.defaultAbiCoder(),
    values = Object.keys(vector.header).map((k) => h[k]),
    tuple = "tuple(" + vector.abi_types.join(",") + ")";
  const id = keccak256(
      concat([
        keccak256(toUtf8Bytes("AKG:CHECKPOINT:HEADER:v3\0")),
        coder.encode([tuple], [values]),
      ]),
    ),
    commitment = keccak256(
      coder.encode(
        [tuple, "bytes", "bytes"],
        [values, "0x" + checkpoint.ed, "0x" + checkpoint.ml.join("")],
      ),
    );
  const obs = pkg.anchor.body.observation;
  strictKeys(
    obs,
    "mode genesis chain_id contract runtime_code_digest transaction block_number block_hash checkpoint_id envelope_commitment root count receipt_status",
    "SCHEMA",
  );
  if (
    obs.mode !== "LOCAL_OPERATOR_ATTESTED" ||
    obs.genesis !== h.anchor_genesis_hash ||
    obs.chain_id !== "1337" ||
    obs.contract !== h.anchor_address ||
    obs.checkpoint_id !== id ||
    obs.envelope_commitment !== commitment ||
    obs.root !== h.mmr_root ||
    obs.count !== h.total_leaf_count ||
    obs.receipt_status !== "1"
  )
    fail("ANCHOR_OBSERVATION_BINDING");
  const bridgeRequest = {
    ...mmrRequest(pkg, {
      previousFrontier,
      sequence: sequence.toString(),
      firstLeafIndex: firstLeafIndex.toString(),
      prevCheckpointId: h.prev_checkpoint_id,
    }),
    envelope: rawEnvelope(checkpoint),
  };
  if (trust.checkpoint_key !== undefined) {
    bridgeRequest.trusted_key = trust.checkpoint_key;
  } else {
    if (trust.test_keys_public !== true) fail("TRUST_ANCHOR_REQUIRED");
    requireLocalTestSeedOptIn(h.anchor_chain_id);
  }
  const bridgeResult = call("custody_bridge", bridgeRequest);
  return {
    hybrid_signatures_valid: true,
    mmr_full_frontier_recomputed: true,
    sequence: sequence.toString(),
    first_leaf_index: firstLeafIndex.toString(),
    total_leaf_count: totalLeafCount.toString(),
    prev_checkpoint_id: h.prev_checkpoint_id,
    frontier: bridgeResult.frontier,
    proof_mode:
      sequence === 1n
        ? "FULL_SINGLE_BATCH_RECOMPUTATION"
        : "FRONTIER_EXTENSION_RECOMPUTATION",
  };
}
