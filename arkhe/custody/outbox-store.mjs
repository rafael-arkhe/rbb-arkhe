import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LIMITS, canonical, fail, parseCanonical } from "./core.mjs";

const ZERO_BYTES32 = "0x" + "00".repeat(32);
const SCHEMA_PATH = fileURLToPath(
  new URL("./outbox-schema.sql", import.meta.url),
);

export const POSTGRES_OUTBOX_DDL = readFileSync(SCHEMA_PATH, "utf8");

export const OUTBOX_LIMITS = Object.freeze({
  maxWalBytes: LIMITS.file,
  maxStateBytes: LIMITS.file,
});

export const OUTBOX_ERROR_CODES = Object.freeze({
  SYMLINK_REJECTED: "OUTBOX_SYMLINK_REJECTED",
  INVALID_LIMIT: "OUTBOX_INVALID_LIMIT",
  STATE_SIZE_LIMIT: "OUTBOX_STATE_SIZE_LIMIT",
  STATE_INVALID_SCHEMA: "OUTBOX_STATE_INVALID_SCHEMA",
  WAL_SIZE_LIMIT_EXCEEDED: "WAL_SIZE_LIMIT_EXCEEDED",
  WAL_UNKNOWN_FIELD: "WAL_UNKNOWN_FIELD",
  WAL_UNKNOWN_OP: "WAL_UNKNOWN_OP",
  WAL_INVALID_PAYLOAD: "WAL_INVALID_PAYLOAD",
  WAL_LSN_DISCONTINUITY: "WAL_LSN_DISCONTINUITY",
  WAL_INVALID_LSN: "WAL_INVALID_LSN",
  WAL_MID_FILE_CORRUPTION: "WAL_MID_FILE_CORRUPTION",
});

export const WAL_ENTRY_KEYS = Object.freeze(["lsn", "op", "payload"]);

export const WAL_PAYLOAD_KEYS = Object.freeze({
  ENQUEUE_EVENT: Object.freeze(["event", "key", "org_id", "stream_id"]),
  SEAL_BATCH: Object.freeze([
    "batch",
    "batch_key",
    "event_updates",
    "org_id",
    "stream_id",
  ]),
  MARK_SUBMITTED: Object.freeze(["batch_key", "tx_hash"]),
  CONFIRM_BATCH: Object.freeze([
    "batch_key",
    "block_hash",
    "block_number",
    "confirmations",
    "tx_hash",
  ]),
  MARK_EVIDENCE_GAP: Object.freeze(["batch_key", "event_key", "gap_reason"]),
});

export const OUTBOX_STATES = Object.freeze({
  PENDING: "PENDING",
  SEALED: "SEALED",
  SUBMITTED: "SUBMITTED",
  CONFIRMED: "CONFIRMED",
  EVIDENCE_GAP: "EVIDENCE_GAP",
});

const VALID_STATES = new Set(Object.values(OUTBOX_STATES));

export class WalCorruptionError extends Error {
  constructor(
    message,
    { lineNumber = null, lsn = null, reason = "WAL_CORRUPTION" } = {},
  ) {
    super(message);
    this.name = "WalCorruptionError";
    this.code = "WAL_CORRUPTION";
    this.reason = reason;
    this.lineNumber = lineNumber;
    this.lsn = lsn;
  }
}

const O_NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0;
const STATE_KEYS = Object.freeze([
  "batches",
  "events",
  "format",
  "last_lsn",
  "next_event_pk",
  "streams",
]);

function assertNotSymlink(targetPath, { expectDirectory = false } = {}) {
  let stat;
  try {
    stat = lstatSync(targetPath);
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw error;
  }
  if (stat.isSymbolicLink()) fail(OUTBOX_ERROR_CODES.SYMLINK_REJECTED);
  if (expectDirectory) {
    if (!stat.isDirectory()) fail("OUTBOX_STORE_DIR_REQUIRED");
  } else if (!stat.isFile()) {
    fail("RESOURCE_LIMIT_OR_FILE");
  }
  return stat;
}

function resolveByteLimit(value, fallback) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1 || value > LIMITS.file) {
    fail(OUTBOX_ERROR_CODES.INVALID_LIMIT);
  }
  return value;
}

function readRegularFileBounded(targetPath, maxBytes, onSizeLimit) {
  assertNotSymlink(targetPath);
  let fd;
  try {
    fd = openSync(targetPath, fsConstants.O_RDONLY | O_NOFOLLOW);
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    if (error && error.code === "ELOOP") {
      fail(OUTBOX_ERROR_CODES.SYMLINK_REJECTED);
    }
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) fail("RESOURCE_LIMIT_OR_FILE");
    if (stat.size > maxBytes) onSizeLimit(stat.size);
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function atomicWriteFile(targetPath, content) {
  const absTarget = resolve(targetPath);
  assertNotSymlink(absTarget);
  const parent = dirname(absTarget);
  mkdirSync(parent, { recursive: true });
  const tmpPath =
    absTarget +
    ".tmp." +
    process.pid +
    "." +
    randomBytes(8).toString("hex");
  const data = Buffer.isBuffer(content)
    ? content
    : Buffer.from(String(content), "utf8");
  let fd = null;
  try {
    fd = openSync(tmpPath, "wx", 0o600);
    writeFileSync(fd, data);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    assertNotSymlink(absTarget);
    renameSync(tmpPath, absTarget);
    // Directory fsync is best-effort because Windows does not support fsync on directories.
    try {
      const dirFd = openSync(parent, "r");
      try {
        fsyncSync(dirFd);
      } finally {
        closeSync(dirFd);
      }
    } catch {
      // Ignored on platforms without directory fsync support.
    }
  } catch (error) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore secondary close error.
      }
    }
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // Ignore secondary cleanup error.
    }
    throw error;
  }
}

function appendWalLine(walPath, entry) {
  const absWal = resolve(walPath);
  assertNotSymlink(absWal);
  mkdirSync(dirname(absWal), { recursive: true });
  const line = canonical(entry) + "\n";
  let fd;
  try {
    fd = openSync(
      absWal,
      fsConstants.O_WRONLY |
        fsConstants.O_CREAT |
        fsConstants.O_APPEND |
        O_NOFOLLOW,
      0o600,
    );
  } catch (error) {
    if (error && error.code === "ELOOP") {
      fail(OUTBOX_ERROR_CODES.SYMLINK_REJECTED);
    }
    throw error;
  }
  try {
    if (!fstatSync(fd).isFile()) fail("RESOURCE_LIMIT_OR_FILE");
    writeSync(fd, line, undefined, "utf8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function streamKeyOf(orgId, streamId) {
  if (!orgId || !streamId) fail("OUTBOX_INVALID_STREAM");
  return `${orgId}::${streamId}`;
}

function eventKeyOf(orgId, streamId, sourceSystem, sourceEventId, revision) {
  if (!sourceSystem || !sourceEventId) fail("OUTBOX_INVALID_KEY");
  const rev = BigInt(String(revision));
  if (rev < 0n) fail("OUTBOX_INVALID_REVISION");
  return `${orgId}::${streamId}::${sourceSystem}::${sourceEventId}::${rev.toString()}`;
}

function defaultStreamState(orgId, streamId) {
  return {
    org_id: orgId,
    stream_id: streamId,
    last_sequence: "0",
    last_checkpoint_id: ZERO_BYTES32,
    frontier: { count: "0", peaks: [] },
    last_mmr_root: null,
  };
}

function normalizeHex32(value, code = "OUTBOX_INVALID_DIGEST") {
  if (typeof value !== "string") fail(code);
  const clean = value.replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) fail(code);
  return "0x" + clean;
}

function normalizeFrontierSnapshot(frontier) {
  if (!frontier || typeof frontier !== "object" || !Array.isArray(frontier.peaks))
    fail("FRONTIER_INVALID");
  const count = BigInt(String(frontier.count));
  if (count < 0n) fail("FRONTIER_INVALID");
  return {
    count: count.toString(),
    peaks: frontier.peaks.map((p) => normalizeHex32(p, "FRONTIER_INVALID")),
  };
}

function isPlainObject(value) {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function validateStateObject(state) {
  if (!isPlainObject(state)) fail(OUTBOX_ERROR_CODES.STATE_INVALID_SCHEMA);
  if (state.format !== "arkhe-custody-outbox/1") fail("OUTBOX_STATE_FORMAT");
  const keys = Object.keys(state).sort();
  if (keys.join(",") !== STATE_KEYS.join(",")) {
    fail(OUTBOX_ERROR_CODES.STATE_INVALID_SCHEMA);
  }
  if (
    typeof state.last_lsn !== "string" ||
    !/^(0|[1-9][0-9]*)$/.test(state.last_lsn)
  ) {
    fail(OUTBOX_ERROR_CODES.STATE_INVALID_SCHEMA);
  }
}

function validateWalEntry(entry, lineNumber) {
  if (!isPlainObject(entry)) {
    throw new WalCorruptionError(
      `WAL_CORRUPTION: entrada WAL invalida na linha ${lineNumber}`,
      {
        lineNumber,
        lsn: null,
        reason: OUTBOX_ERROR_CODES.WAL_INVALID_PAYLOAD,
      },
    );
  }
  const entryLsnStr =
    entry.lsn !== undefined && entry.lsn !== null ? String(entry.lsn) : null;
  for (const key of Object.keys(entry)) {
    if (!WAL_ENTRY_KEYS.includes(key)) {
      throw new WalCorruptionError(
        `WAL_CORRUPTION: campo desconhecido '${key}' na linha ${lineNumber}`,
        {
          lineNumber,
          lsn: entryLsnStr,
          reason: OUTBOX_ERROR_CODES.WAL_UNKNOWN_FIELD,
        },
      );
    }
  }
  if (Object.keys(entry).length !== WAL_ENTRY_KEYS.length) {
    throw new WalCorruptionError(
      `WAL_CORRUPTION: campos obrigatorios ausentes na linha ${lineNumber}`,
      {
        lineNumber,
        lsn: entryLsnStr,
        reason: OUTBOX_ERROR_CODES.WAL_INVALID_PAYLOAD,
      },
    );
  }
  const entryLsn = parseWalLsn(entry, lineNumber);
  if (
    typeof entry.op !== "string" ||
    !Object.hasOwn(WAL_PAYLOAD_KEYS, entry.op)
  ) {
    throw new WalCorruptionError(
      `WAL_CORRUPTION: operacao desconhecida na linha ${lineNumber}`,
      {
        lineNumber,
        lsn: entry.lsn,
        reason: OUTBOX_ERROR_CODES.WAL_UNKNOWN_OP,
      },
    );
  }
  if (!isPlainObject(entry.payload)) {
    throw new WalCorruptionError(
      `WAL_CORRUPTION: payload invalido na linha ${lineNumber}`,
      {
        lineNumber,
        lsn: entry.lsn,
        reason: OUTBOX_ERROR_CODES.WAL_INVALID_PAYLOAD,
      },
    );
  }
  const expectedPayloadKeys = WAL_PAYLOAD_KEYS[entry.op];
  for (const key of Object.keys(entry.payload)) {
    if (!expectedPayloadKeys.includes(key)) {
      throw new WalCorruptionError(
        `WAL_CORRUPTION: campo desconhecido '${key}' no payload da linha ${lineNumber}`,
        {
          lineNumber,
          lsn: entry.lsn,
          reason: OUTBOX_ERROR_CODES.WAL_UNKNOWN_FIELD,
        },
      );
    }
  }
  if (Object.keys(entry.payload).length !== expectedPayloadKeys.length) {
    throw new WalCorruptionError(
      `WAL_CORRUPTION: payload incompleto na linha ${lineNumber}`,
      {
        lineNumber,
        lsn: entry.lsn,
        reason: OUTBOX_ERROR_CODES.WAL_INVALID_PAYLOAD,
      },
    );
  }
  return entryLsn;
}

function parseWalLsn(entry, lineNumber) {
  if (
    !entry ||
    typeof entry !== "object" ||
    typeof entry.lsn !== "string" ||
    !/^[1-9][0-9]*$/.test(entry.lsn)
  ) {
    throw new WalCorruptionError(
      `WAL_CORRUPTION: LSN invalido na linha ${lineNumber}`,
      {
        lineNumber,
        lsn: entry && entry.lsn !== undefined ? String(entry.lsn) : null,
        reason: OUTBOX_ERROR_CODES.WAL_INVALID_LSN,
      },
    );
  }
  return BigInt(entry.lsn);
}

function emptyState() {
  return {
    format: "arkhe-custody-outbox/1",
    last_lsn: "0",
    next_event_pk: "1",
    streams: {},
    events: {},
    batches: {},
  };
}

export class OutboxStore {
  constructor(storeDir, state = emptyState()) {
    if (!storeDir || typeof storeDir !== "string")
      fail("OUTBOX_STORE_DIR_REQUIRED");
    this.storeDir = resolve(storeDir);
    this.statePath = resolve(this.storeDir, "state.json");
    this.walPath = resolve(this.storeDir, "wal.ndjson");
    this.state = state;
    this._locks = new Map();
    this.recoveredTruncatedTail = false;
  }

  static ddl() {
    return POSTGRES_OUTBOX_DDL;
  }

  static open(storeDir, options = {}) {
    if (!storeDir || typeof storeDir !== "string")
      fail("OUTBOX_STORE_DIR_REQUIRED");
    const maxWalBytes = resolveByteLimit(
      options?.maxWalBytes,
      OUTBOX_LIMITS.maxWalBytes,
    );
    const maxStateBytes = resolveByteLimit(
      options?.maxStateBytes,
      OUTBOX_LIMITS.maxStateBytes,
    );
    const absDir = resolve(storeDir);
    assertNotSymlink(absDir, { expectDirectory: true });
    mkdirSync(absDir, { recursive: true });
    assertNotSymlink(absDir, { expectDirectory: true });
    const statePath = resolve(absDir, "state.json");
    const walPath = resolve(absDir, "wal.ndjson");
    let state = emptyState();
    const stateBytes = readRegularFileBounded(statePath, maxStateBytes, () =>
      fail(OUTBOX_ERROR_CODES.STATE_SIZE_LIMIT),
    );
    if (stateBytes !== null) {
      state = parseCanonical(stateBytes);
      validateStateObject(state);
    }
    const store = new OutboxStore(absDir, state);
    const walBytes = readRegularFileBounded(walPath, maxWalBytes, (size) => {
      throw new WalCorruptionError(
        `WAL_CORRUPTION: tamanho do WAL (${size} bytes) excede o limite de ${maxWalBytes} bytes`,
        {
          lineNumber: null,
          lsn: null,
          reason: OUTBOX_ERROR_CODES.WAL_SIZE_LIMIT_EXCEEDED,
        },
      );
    });
    if (walBytes !== null) {
      const raw = walBytes.toString("utf8");
      const nonEmptyLines = raw
        .split("\n")
        .map((text, index) => ({ text, lineNumber: index + 1 }))
        .filter((item) => item.text.trim().length > 0);
      const validLines = [];
      let truncatedTail = false;
      let lastLsn = 0n;
      for (let idx = 0; idx < nonEmptyLines.length; idx += 1) {
        const { text, lineNumber } = nonEmptyLines[idx];
        const isLastNonEmptyLine = idx === nonEmptyLines.length - 1;
        let entry;
        try {
          entry = parseCanonical(Buffer.from(text, "utf8"));
        } catch {
          if (isLastNonEmptyLine) {
            // Tolerar truncamento exclusivamente na ultima linha nao-vazia (crash durante appendFileSync).
            truncatedTail = true;
            break;
          }
          throw new WalCorruptionError(
            `WAL_CORRUPTION: linha ${lineNumber} corrompida com registros subsequentes no WAL`,
            {
              lineNumber,
              lsn: null,
              reason: OUTBOX_ERROR_CODES.WAL_MID_FILE_CORRUPTION,
            },
          );
        }
        const entryLsn = validateWalEntry(entry, lineNumber);
        if (lastLsn > 0n && entryLsn !== lastLsn + 1n) {
          throw new WalCorruptionError(
            `WAL_CORRUPTION: descontinuidade de LSN na linha ${lineNumber} (esperado ${lastLsn + 1n}, recebido ${entryLsn})`,
            {
              lineNumber,
              lsn: entry.lsn,
              reason: OUTBOX_ERROR_CODES.WAL_LSN_DISCONTINUITY,
            },
          );
        }
        lastLsn = entryLsn;
        const stateLastLsn = BigInt(store.state.last_lsn);
        if (entryLsn > stateLastLsn) {
          if (entryLsn !== stateLastLsn + 1n) {
            throw new WalCorruptionError(
              `WAL_CORRUPTION: lacuna de LSN entre snapshot e WAL na linha ${lineNumber} (esperado ${stateLastLsn + 1n}, recebido ${entryLsn})`,
              {
                lineNumber,
                lsn: entry.lsn,
                reason: OUTBOX_ERROR_CODES.WAL_LSN_DISCONTINUITY,
              },
            );
          }
          store._applyWalEntry(entry);
        }
        validLines.push(text);
      }
      if (truncatedTail) {
        atomicWriteFile(
          walPath,
          validLines.length ? validLines.join("\n") + "\n" : "",
        );
        store.recoveredTruncatedTail = true;
      }
      store._persistSnapshot();
    }
    return store;
  }

  async _withStreamLock(orgId, streamId, fn) {
    const key = streamKeyOf(orgId, streamId);
    const prev = this._locks.get(key) ?? Promise.resolve();
    let release;
    const next = new Promise((res) => {
      release = res;
    });
    this._locks.set(key, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this._locks.get(key) === next) this._locks.delete(key);
    }
  }

  _ensureStream(orgId, streamId) {
    const key = streamKeyOf(orgId, streamId);
    if (!this.state.streams[key]) {
      this.state.streams[key] = defaultStreamState(orgId, streamId);
    }
    return this.state.streams[key];
  }

  _commitWal(op, payload) {
    const lsn = (BigInt(this.state.last_lsn) + 1n).toString();
    const entry = { lsn, op, payload };
    appendWalLine(this.walPath, entry);
    this._applyWalEntry(entry);
    this._persistSnapshot();
  }

  _persistSnapshot() {
    atomicWriteFile(this.statePath, canonical(this.state));
  }

  _applyWalEntry(entry) {
    const { op, payload, lsn } = entry;
    if (op === "ENQUEUE_EVENT") {
      this._ensureStream(payload.org_id, payload.stream_id);
      this.state.events[payload.key] = payload.event;
      this.state.next_event_pk = (
        BigInt(payload.event.event_pk) + 1n
      ).toString();
    } else if (op === "SEAL_BATCH") {
      this._ensureStream(payload.org_id, payload.stream_id);
      this.state.batches[payload.batch_key] = payload.batch;
      for (const update of payload.event_updates) {
        const ev = this.state.events[update.key];
        if (!ev) fail("OUTBOX_EVENT_MISSING");
        ev.state = OUTBOX_STATES.SEALED;
        ev.leaf_index = update.leaf_index;
        ev.batch_sequence = payload.batch.sequence;
      }
    } else if (op === "MARK_SUBMITTED") {
      const batch = this.state.batches[payload.batch_key];
      if (!batch) fail("OUTBOX_BATCH_MISSING");
      batch.state = OUTBOX_STATES.SUBMITTED;
      batch.tx_hash = payload.tx_hash;
      for (const key of batch.event_keys) {
        this.state.events[key].state = OUTBOX_STATES.SUBMITTED;
      }
    } else if (op === "CONFIRM_BATCH") {
      const batch = this.state.batches[payload.batch_key];
      if (!batch) fail("OUTBOX_BATCH_MISSING");
      batch.state = OUTBOX_STATES.CONFIRMED;
      batch.tx_hash = payload.tx_hash;
      batch.block_number = payload.block_number;
      batch.block_hash = payload.block_hash;
      batch.confirmations = payload.confirmations;
      for (const key of batch.event_keys) {
        this.state.events[key].state = OUTBOX_STATES.CONFIRMED;
      }
      const stream = this._ensureStream(batch.org_id, batch.stream_id);
      stream.last_sequence = batch.sequence;
      stream.last_checkpoint_id = batch.checkpoint_id;
      stream.frontier = batch.next_frontier;
      stream.last_mmr_root = batch.mmr_root;
    } else if (op === "MARK_EVIDENCE_GAP") {
      if (payload.event_key) {
        const ev = this.state.events[payload.event_key];
        if (!ev) fail("OUTBOX_EVENT_MISSING");
        ev.state = OUTBOX_STATES.EVIDENCE_GAP;
        ev.gap_reason = payload.gap_reason;
      }
      if (payload.batch_key) {
        const batch = this.state.batches[payload.batch_key];
        if (!batch) fail("OUTBOX_BATCH_MISSING");
        batch.state = OUTBOX_STATES.EVIDENCE_GAP;
        batch.gap_reason = payload.gap_reason;
      }
    } else {
      fail("OUTBOX_UNKNOWN_WAL_OP");
    }
    this.state.last_lsn = lsn;
  }

  getStreamState(orgId, streamId) {
    const key = streamKeyOf(orgId, streamId);
    return structuredClone(
      this.state.streams[key] ?? defaultStreamState(orgId, streamId),
    );
  }

  listEvents(orgId, streamId) {
    return Object.values(this.state.events)
      .filter((e) => e.org_id === orgId && e.stream_id === streamId)
      .sort((a, b) => Number(BigInt(a.event_pk) - BigInt(b.event_pk)))
      .map((e) => structuredClone(e));
  }

  listBatches(orgId, streamId) {
    return Object.values(this.state.batches)
      .filter((b) => b.org_id === orgId && b.stream_id === streamId)
      .sort((a, b) => Number(BigInt(a.sequence) - BigInt(b.sequence)))
      .map((b) => structuredClone(b));
  }

  getBatch(orgId, streamId, sequence) {
    const batchKey = `${streamKeyOf(orgId, streamId)}::${BigInt(String(sequence)).toString()}`;
    return this.state.batches[batchKey]
      ? structuredClone(this.state.batches[batchKey])
      : null;
  }

  getResumableBatch(orgId, streamId) {
    const batches = this.listBatches(orgId, streamId);
    return (
      batches.find(
        (b) =>
          b.state === OUTBOX_STATES.SEALED ||
          b.state === OUTBOX_STATES.SUBMITTED,
      ) ?? null
    );
  }

  async enqueueEvent({
    orgId,
    streamId,
    sourceSystem,
    sourceEventId,
    revision,
    leafDigest = null,
    payloadDigest = null,
    incomplete = false,
    gapReason = null,
  }) {
    return this._withStreamLock(orgId, streamId, async () => {
      const key = eventKeyOf(
        orgId,
        streamId,
        sourceSystem,
        sourceEventId,
        revision,
      );
      const isGap =
        incomplete === true ||
        Boolean(gapReason) ||
        !leafDigest ||
        !payloadDigest;
      const normalizedLeaf = isGap
        ? null
        : normalizeHex32(leafDigest, "OUTBOX_INVALID_DIGEST");
      const normalizedPayload = isGap
        ? null
        : normalizeHex32(payloadDigest, "OUTBOX_INVALID_DIGEST");
      const existing = this.state.events[key];
      if (existing) {
        if (
          existing.leaf_digest === normalizedLeaf &&
          existing.payload_digest === normalizedPayload
        ) {
          return {
            inserted: false,
            deduplicated: true,
            event: structuredClone(existing),
          };
        }
        fail("OUTBOX_IDEMPOTENCY_CONFLICT");
      }
      const event = {
        event_pk: this.state.next_event_pk,
        org_id: orgId,
        stream_id: streamId,
        source_system: sourceSystem,
        source_event_id: sourceEventId,
        revision: BigInt(String(revision)).toString(),
        leaf_digest: normalizedLeaf,
        payload_digest: normalizedPayload,
        leaf_index: null,
        batch_sequence: null,
        state: isGap ? OUTBOX_STATES.EVIDENCE_GAP : OUTBOX_STATES.PENDING,
        gap_reason: isGap
          ? String(gapReason ?? "INCOMPLETE_SOURCE_CAPTURE")
          : null,
      };
      if (!VALID_STATES.has(event.state)) fail("OUTBOX_INVALID_STATE");
      this._commitWal("ENQUEUE_EVENT", {
        org_id: orgId,
        stream_id: streamId,
        key,
        event,
      });
      return {
        inserted: true,
        deduplicated: false,
        event: structuredClone(event),
      };
    });
  }

  async markEvidenceGap({
    orgId,
    streamId,
    sourceSystem = null,
    sourceEventId = null,
    revision = null,
    batchSequence = null,
    gapReason,
  }) {
    if (!gapReason || typeof gapReason !== "string")
      fail("OUTBOX_GAP_REASON_REQUIRED");
    return this._withStreamLock(orgId, streamId, async () => {
      const eventKey =
        sourceSystem !== null && sourceEventId !== null && revision !== null
          ? eventKeyOf(orgId, streamId, sourceSystem, sourceEventId, revision)
          : null;
      const batchKey =
        batchSequence !== null
          ? `${streamKeyOf(orgId, streamId)}::${BigInt(String(batchSequence)).toString()}`
          : null;
      if (!eventKey && !batchKey) fail("OUTBOX_GAP_TARGET_REQUIRED");
      this._commitWal("MARK_EVIDENCE_GAP", {
        event_key: eventKey,
        batch_key: batchKey,
        gap_reason: gapReason,
      });
    });
  }

  async sealBatch({
    orgId,
    streamId,
    manifestDigest,
    computeFrontier,
    signCheckpoint,
    requireNoGaps = true,
  }) {
    return this._withStreamLock(orgId, streamId, async () => {
      const resumable = this.getResumableBatch(orgId, streamId);
      if (resumable) fail("OUTBOX_UNCONFIRMED_BATCH_EXISTS");

      const allEvents = this.listEvents(orgId, streamId);
      if (
        requireNoGaps &&
        allEvents.some((e) => e.state === OUTBOX_STATES.EVIDENCE_GAP)
      ) {
        fail("OUTBOX_EVIDENCE_GAP");
      }
      const pending = allEvents.filter(
        (e) => e.state === OUTBOX_STATES.PENDING,
      );
      if (!pending.length) fail("OUTBOX_NO_PENDING_EVENTS");

      const stream = this.getStreamState(orgId, streamId);
      const sequence = (BigInt(stream.last_sequence) + 1n).toString();
      const firstLeafIndex = BigInt(stream.frontier.count);
      const batchLeafCount = BigInt(pending.length);
      const previousFrontier = normalizeFrontierSnapshot(stream.frontier);
      const records = pending.map((e) => e.leaf_digest);

      const bridge = await computeFrontier({
        previousFrontier,
        records,
        sequence,
        firstLeafIndex: firstLeafIndex.toString(),
        prevCheckpointId: stream.last_checkpoint_id,
      });
      const nextFrontier = normalizeFrontierSnapshot(bridge.frontier);
      const totalLeafCount = BigInt(nextFrontier.count);
      if (firstLeafIndex + batchLeafCount !== totalLeafCount) {
        fail("OUTBOX_FRONTIER_COUNT_MISMATCH");
      }

      const mmrRoot = normalizeHex32(bridge.root, "OUTBOX_INVALID_ROOT");
      const mmrProfileDigest = normalizeHex32(
        bridge.profile,
        "OUTBOX_INVALID_PROFILE",
      );
      const signed = await signCheckpoint({
        sequence,
        firstLeafIndex: firstLeafIndex.toString(),
        batchLeafCount: batchLeafCount.toString(),
        totalLeafCount: totalLeafCount.toString(),
        prevCheckpointId: stream.last_checkpoint_id,
        previousFrontier,
        nextFrontier,
        mmrRoot,
        mmrProfileDigest,
      });

      const batchKey = `${streamKeyOf(orgId, streamId)}::${sequence}`;
      const eventUpdates = pending.map((e, idx) => ({
        key: eventKeyOf(
          e.org_id,
          e.stream_id,
          e.source_system,
          e.source_event_id,
          e.revision,
        ),
        leaf_index: (firstLeafIndex + BigInt(idx)).toString(),
      }));
      const batch = {
        org_id: orgId,
        stream_id: streamId,
        sequence,
        prev_checkpoint_id: stream.last_checkpoint_id,
        first_leaf_index: firstLeafIndex.toString(),
        batch_leaf_count: batchLeafCount.toString(),
        total_leaf_count: totalLeafCount.toString(),
        previous_frontier: previousFrontier,
        next_frontier: nextFrontier,
        mmr_root: mmrRoot,
        mmr_profile_digest: mmrProfileDigest,
        batch_manifest_digest: normalizeHex32(
          manifestDigest,
          "OUTBOX_INVALID_DIGEST",
        ),
        checkpoint_id: normalizeHex32(
          signed.checkpointId,
          "OUTBOX_INVALID_DIGEST",
        ),
        envelope_commitment: normalizeHex32(
          signed.envelopeCommitment,
          "OUTBOX_INVALID_DIGEST",
        ),
        checkpoint: signed.checkpoint,
        event_keys: eventUpdates.map((u) => u.key),
        state: OUTBOX_STATES.SEALED,
        tx_hash: null,
        block_number: null,
        block_hash: null,
        confirmations: "0",
        gap_reason: null,
      };
      this._commitWal("SEAL_BATCH", {
        org_id: orgId,
        stream_id: streamId,
        batch_key: batchKey,
        batch,
        event_updates: eventUpdates,
      });
      return structuredClone(batch);
    });
  }

  async markSubmitted({ orgId, streamId, sequence, txHash }) {
    return this._withStreamLock(orgId, streamId, async () => {
      const seqStr = BigInt(String(sequence)).toString();
      const batchKey = `${streamKeyOf(orgId, streamId)}::${seqStr}`;
      const batch = this.state.batches[batchKey];
      if (!batch) fail("OUTBOX_BATCH_MISSING");
      if (
        batch.state !== OUTBOX_STATES.SEALED &&
        batch.state !== OUTBOX_STATES.SUBMITTED
      ) {
        fail("OUTBOX_INVALID_TRANSITION");
      }
      const normalizedTx = txHash
        ? normalizeHex32(txHash, "OUTBOX_INVALID_TX_HASH")
        : null;
      this._commitWal("MARK_SUBMITTED", {
        batch_key: batchKey,
        tx_hash: normalizedTx,
      });
      return structuredClone(this.state.batches[batchKey]);
    });
  }

  async confirmBatch({
    orgId,
    streamId,
    sequence,
    receipt,
    blockHash,
    confirmations,
    minConfirmations = 3,
    onChainRecord = null,
  }) {
    return this._withStreamLock(orgId, streamId, async () => {
      const seqStr = BigInt(String(sequence)).toString();
      const batchKey = `${streamKeyOf(orgId, streamId)}::${seqStr}`;
      const batch = this.state.batches[batchKey];
      if (!batch) fail("OUTBOX_BATCH_MISSING");
      if (
        batch.state !== OUTBOX_STATES.SUBMITTED &&
        batch.state !== OUTBOX_STATES.SEALED &&
        batch.state !== OUTBOX_STATES.CONFIRMED
      ) {
        fail("OUTBOX_INVALID_TRANSITION");
      }
      if (!receipt || Number(receipt.status) !== 1) {
        fail("ANCHOR_RECEIPT_FAILED");
      }
      const confCount = BigInt(String(confirmations ?? "0"));
      const minConf = BigInt(String(minConfirmations));
      if (confCount < minConf) {
        fail("ANCHOR_INSUFFICIENT_CONFIRMATIONS");
      }
      const normalizedBlockHash = normalizeHex32(
        blockHash,
        "ANCHOR_BLOCK_HASH_INVALID",
      );
      const txHash = normalizeHex32(receipt.hash, "OUTBOX_INVALID_TX_HASH");
      const blockNumber = BigInt(String(receipt.blockNumber)).toString();
      if (onChainRecord) {
        if (
          onChainRecord.exists !== true ||
          onChainRecord.id.toLowerCase() !==
            batch.checkpoint_id.toLowerCase() ||
          onChainRecord.commitment.toLowerCase() !==
            batch.envelope_commitment.toLowerCase() ||
          onChainRecord.root.toLowerCase() !== batch.mmr_root.toLowerCase() ||
          BigInt(String(onChainRecord.count)) !==
            BigInt(batch.total_leaf_count)
        ) {
          fail("ANCHOR_ONCHAIN_MISMATCH");
        }
      }
      if (batch.state === OUTBOX_STATES.CONFIRMED) {
        if (batch.block_hash !== normalizedBlockHash)
          fail("ANCHOR_ONCHAIN_MISMATCH");
        return structuredClone(batch);
      }
      this._commitWal("CONFIRM_BATCH", {
        batch_key: batchKey,
        tx_hash: txHash,
        block_number: blockNumber,
        block_hash: normalizedBlockHash,
        confirmations: confCount.toString(),
      });
      return structuredClone(this.state.batches[batchKey]);
    });
  }
}
