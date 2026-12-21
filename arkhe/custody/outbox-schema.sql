-- Arkhe-RBB Custody: Contrato de Outbox Transacional PostgreSQL (A10/A11)
-- Chave de idempotencia: (org_id, stream_id, source_system, source_event_id, revision)
-- Estados permitidos: PENDING | SEALED | SUBMITTED | CONFIRMED | EVIDENCE_GAP

CREATE TABLE IF NOT EXISTS custody_stream_state (
    org_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    last_sequence BIGINT NOT NULL DEFAULT 0 CHECK (last_sequence >= 0),
    last_checkpoint_id TEXT NOT NULL DEFAULT '0x0000000000000000000000000000000000000000000000000000000000000000',
    frontier_count BIGINT NOT NULL DEFAULT 0 CHECK (frontier_count >= 0),
    frontier_peaks JSONB NOT NULL DEFAULT '[]'::jsonb,
    last_mmr_root TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (org_id, stream_id)
);

CREATE TABLE IF NOT EXISTS custody_outbox_batches (
    batch_id BIGSERIAL PRIMARY KEY,
    org_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    sequence BIGINT NOT NULL CHECK (sequence >= 1),
    prev_checkpoint_id TEXT NOT NULL,
    first_leaf_index BIGINT NOT NULL CHECK (first_leaf_index >= 0),
    batch_leaf_count BIGINT NOT NULL CHECK (batch_leaf_count >= 1),
    total_leaf_count BIGINT NOT NULL CHECK (total_leaf_count = first_leaf_index + batch_leaf_count),
    previous_frontier_count BIGINT NOT NULL CHECK (previous_frontier_count = first_leaf_index),
    previous_frontier_peaks JSONB NOT NULL,
    next_frontier_count BIGINT NOT NULL CHECK (next_frontier_count = total_leaf_count),
    next_frontier_peaks JSONB NOT NULL,
    mmr_root TEXT NOT NULL,
    batch_manifest_digest TEXT NOT NULL,
    checkpoint_id TEXT NOT NULL,
    envelope_commitment TEXT NOT NULL,
    checkpoint_json JSONB NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('PENDING', 'SEALED', 'SUBMITTED', 'CONFIRMED', 'EVIDENCE_GAP')),
    tx_hash TEXT,
    block_number BIGINT,
    block_hash TEXT,
    confirmations INTEGER NOT NULL DEFAULT 0 CHECK (confirmations >= 0),
    gap_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (org_id, stream_id, sequence),
    FOREIGN KEY (org_id, stream_id) REFERENCES custody_stream_state (org_id, stream_id)
);

CREATE TABLE IF NOT EXISTS custody_outbox_events (
    event_pk BIGSERIAL PRIMARY KEY,
    org_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    source_system TEXT NOT NULL,
    source_event_id TEXT NOT NULL,
    revision BIGINT NOT NULL CHECK (revision >= 0),
    leaf_digest TEXT,
    payload_digest TEXT,
    leaf_index BIGINT,
    batch_sequence BIGINT,
    state TEXT NOT NULL CHECK (state IN ('PENDING', 'SEALED', 'SUBMITTED', 'CONFIRMED', 'EVIDENCE_GAP')),
    gap_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (
        (state = 'EVIDENCE_GAP' AND gap_reason IS NOT NULL)
        OR (state <> 'EVIDENCE_GAP' AND leaf_digest IS NOT NULL AND payload_digest IS NOT NULL)
    ),
    UNIQUE (org_id, stream_id, source_system, source_event_id, revision),
    FOREIGN KEY (org_id, stream_id) REFERENCES custody_stream_state (org_id, stream_id)
);

CREATE INDEX IF NOT EXISTS idx_custody_outbox_events_stream_state
    ON custody_outbox_events (org_id, stream_id, state, event_pk);

CREATE INDEX IF NOT EXISTS idx_custody_outbox_batches_stream_state
    ON custody_outbox_batches (org_id, stream_id, state, sequence);
