//! Offline verification in TRUSTED_ATTESTATION mode. Trust is supplied by the host,
//! never bootstrapped from witness keys or configuration inside an untrusted bundle.
use super::{keccak, Envelope, Error, MLDSA_CONTEXT};
use arkhe_pqc_core::{verify_ml_dsa_44, ML_DSA_44_PK_LEN, ML_DSA_44_SIG_LEN};
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

pub const ATTEST_CONTEXT: &[u8] = b"ARKHE_RBB_ATTEST_V1";
pub const MAX_FIPS204_CONTEXT_LEN: usize = arkhe_pqc_core::MAX_FIPS204_CONTEXT_LEN;
pub const LOCAL_TEST_SEEDS_ENV: &str = "ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS";
pub const LOCAL_FIXTURE_CHAIN_ID: u64 = 1337;
pub const LOCAL_FIXTURE_CHAIN_ID_BYTES: [u8; 32] = [
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0x05, 0x39,
];

/// Valida opt-in explícito de ambiente de teste e restrição à chain local 1337
/// antes de derivar chaves com sementes públicas hardcoded.
pub fn require_local_test_seed_opt_in(
    allow_env: Option<&str>,
    anchor_chain_id: &[u8; 32],
) -> Result<(), Error> {
    if allow_env != Some("1") {
        return Err(Error::Custody(
            "local test seeds require explicit ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=1 opt-in",
        ));
    }
    if *anchor_chain_id != LOCAL_FIXTURE_CHAIN_ID_BYTES {
        return Err(Error::Custody(
            "local test seeds are restricted to anchor_chain_id 1337",
        ));
    }
    Ok(())
}

/// Interface fail-closed para custódia de chaves híbridas (HSM/KMS em produção).
pub trait HybridCustodySigner {
    fn public_key(&self) -> Result<HybridKey, Error>;
    fn sign_checkpoint_digest(
        &self,
        digest: &[u8; 32],
        mldsa_context: &[u8],
    ) -> Result<(Vec<u8>, Vec<u8>), Error>;
}

/// Implementação padrão fail-closed enquanto backend HSM/KMS de produção não estiver configurado.
#[derive(Debug, Default, Clone, Copy)]
pub struct UnconfiguredProductionCustody;

impl HybridCustodySigner for UnconfiguredProductionCustody {
    fn public_key(&self) -> Result<HybridKey, Error> {
        Err(Error::Custody("HSM/KMS custody backend not configured"))
    }

    fn sign_checkpoint_digest(
        &self,
        _digest: &[u8; 32],
        _mldsa_context: &[u8],
    ) -> Result<(Vec<u8>, Vec<u8>), Error> {
        Err(Error::Custody("HSM/KMS custody backend not configured"))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HybridKey {
    pub ed25519: [u8; 32],
    pub mldsa: Vec<u8>,
}

pub fn verify_hybrid(
    key: &HybridKey,
    digest: &[u8; 32],
    ed: &[u8],
    ml: &[u8],
    ctx: &[u8],
) -> Result<(), Error> {
    if ctx.is_empty() {
        return Err(Error::EmptyContext);
    }
    if ctx.len() > MAX_FIPS204_CONTEXT_LEN {
        return Err(Error::ContextTooLong);
    }
    if ed.len() != 64 || ml.len() != ML_DSA_44_SIG_LEN || key.mldsa.len() != ML_DSA_44_PK_LEN {
        return Err(Error::SignatureLength);
    }
    let ed_key = VerifyingKey::from_bytes(&key.ed25519).map_err(|_| Error::Signature)?;
    let ed_sig = Signature::from_slice(ed).map_err(|_| Error::Signature)?;
    ed_key
        .verify_strict(digest, &ed_sig)
        .map_err(|_| Error::Signature)?;
    verify_ml_dsa_44(&key.mldsa, digest, ml, ctx)?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Keyset {
    pub org_id: [u8; 32],
    pub version: u64,
    pub key: HybridKey,
    pub registered_block: u64,
    pub valid_from: u64,
    pub valid_until: u64,
    pub revoked_at: Option<u64>,
}

// Small canonical-CBOR writer for the closed assessment schema. No generic map/float serialization.
fn uint(out: &mut Vec<u8>, major: u8, value: u64) {
    match value {
        0..=23 => out.push(major << 5 | value as u8),
        24..=255 => out.extend([major << 5 | 24, value as u8]),
        256..=65535 => {
            out.push(major << 5 | 25);
            out.extend((value as u16).to_be_bytes());
        }
        65536..=4294967295 => {
            out.push(major << 5 | 26);
            out.extend((value as u32).to_be_bytes());
        }
        _ => {
            out.push(major << 5 | 27);
            out.extend(value.to_be_bytes());
        }
    }
}
fn bytes(out: &mut Vec<u8>, value: &[u8]) {
    uint(out, 2, value.len() as u64);
    out.extend(value);
}
fn array(out: &mut Vec<u8>, n: u64) {
    uint(out, 4, n);
}
fn number(out: &mut Vec<u8>, n: u64) {
    uint(out, 0, n);
}
fn digest(domain: &[u8], payload: &[u8]) -> [u8; 32] {
    let mut h = blake3::Hasher::new();
    h.update(domain);
    h.update(payload);
    *h.finalize().as_bytes()
}

impl Keyset {
    pub fn digest(&self) -> Result<[u8; 32], Error> {
        if self.key.mldsa.len() != ML_DSA_44_PK_LEN {
            return Err(Error::SignatureLength);
        }
        let mut out = Vec::new();
        array(&mut out, 8);
        bytes(&mut out, &self.org_id);
        number(&mut out, self.version);
        bytes(&mut out, &self.key.ed25519);
        bytes(&mut out, &self.key.mldsa);
        number(&mut out, self.registered_block);
        number(&mut out, self.valid_from);
        number(&mut out, self.valid_until);
        match self.revoked_at {
            Some(t) => number(&mut out, t),
            None => out.push(0xf6),
        }
        Ok(digest(b"AKG:KEYSET:SNAPSHOT:v1\0", &out))
    }
}

#[derive(Debug, Clone)]
pub struct Witness {
    pub id: [u8; 32],
    pub org_id: [u8; 32],
    pub key: HybridKey,
    pub revoked_at: Option<u64>,
}

/// All values in this structure must come from the application's pinned, authenticated configuration.
#[derive(Debug, Clone)]
pub struct Trust {
    pub config_digest: [u8; 32],
    pub epoch: u64,
    pub min_epoch: u64,
    pub min_distinct_orgs: u8,
    pub chain_id: [u8; 32],
    pub genesis: [u8; 32],
    pub registry: [u8; 20],
    pub anchor: [u8; 20],
    pub registry_code_hash: [u8; 32],
    pub anchor_code_hash: [u8; 32],
    pub policy_catalog_digest: [u8; 32],
    pub mmr_profile_digest: [u8; 32],
    pub witnesses: Vec<Witness>,
}

impl Trust {
    /// Valida invariantes mínimos da âncora de confiança externa (fail-closed contra
    /// configurações vazias, downgrade de época, testemunhas duplicadas, chaves
    /// malformadas ou concentração institucional abaixo de `min_distinct_orgs`).
    pub fn validate(&self) -> Result<(), Error> {
        for field in [
            &self.config_digest,
            &self.chain_id,
            &self.genesis,
            &self.registry_code_hash,
            &self.anchor_code_hash,
            &self.policy_catalog_digest,
            &self.mmr_profile_digest,
        ] {
            if *field == [0; 32] {
                return Err(Error::Binding);
            }
        }
        if self.registry == [0; 20] || self.anchor == [0; 20] || self.epoch < self.min_epoch {
            return Err(Error::Binding);
        }
        if self.witnesses.len() != 4 || self.min_distinct_orgs < 3 {
            return Err(Error::Quorum);
        }
        let mut identities = HashSet::new();
        let mut ed_keys = HashSet::new();
        let mut ml_keys = HashSet::new();
        let mut active_orgs = HashSet::new();
        for witness in &self.witnesses {
            if witness.id == [0; 32]
                || witness.org_id == [0; 32]
                || witness.key.ed25519 == [0; 32]
                || witness.key.mldsa.len() != ML_DSA_44_PK_LEN
                || !identities.insert(witness.id)
                || !ed_keys.insert(witness.key.ed25519)
                || !ml_keys.insert(keccak(&witness.key.mldsa))
            {
                return Err(Error::Quorum);
            }
            if witness.revoked_at.is_none() {
                active_orgs.insert(witness.org_id);
            }
        }
        if active_orgs.len() < self.min_distinct_orgs as usize {
            return Err(Error::Quorum);
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Assessment {
    pub config_digest: [u8; 32],
    pub epoch: u64,
    pub block_number: u64,
    pub block_hash: [u8; 32],
    pub state_root: [u8; 32],
    pub registry_code_hash: [u8; 32],
    pub anchor_code_hash: [u8; 32],
    pub envelope_commitment: [u8; 32],
    pub evidence_manifest_digest: [u8; 32],
    pub keyset_digest: [u8; 32],
    pub policy_catalog_digest: [u8; 32],
    pub watermark: u64,
    pub expected_events: u64,
    pub present_events: u64,
    pub gaps: u64,
    /// Bits 0..5: institution, signatures, anchor, temporal evidence, policy binding, continuity.
    pub verified_properties: u8,
    pub issued_at: u64,
    pub expires_at: u64,
    pub first_anchored_at: u64,
    pub first_anchored_block: u64,
    pub previous_accepted_id: [u8; 32],
}

impl Assessment {
    pub fn canonical_cbor(&self, env: &Envelope) -> Result<Vec<u8>, Error> {
        let h = &env.header;
        let mut out = Vec::new();
        uint(&mut out, 5, 14);
        number(&mut out, 0);
        number(&mut out, 1);
        number(&mut out, 1);
        array(&mut out, 2);
        bytes(&mut out, &self.config_digest);
        number(&mut out, self.epoch);
        number(&mut out, 2);
        array(&mut out, 2);
        bytes(&mut out, &h.anchor_chain_id);
        bytes(&mut out, &h.anchor_genesis_hash);
        number(&mut out, 3);
        array(&mut out, 5);
        number(&mut out, self.block_number);
        bytes(&mut out, &self.block_hash);
        bytes(&mut out, &self.state_root);
        number(&mut out, self.first_anchored_at);
        number(&mut out, self.first_anchored_block);
        number(&mut out, 4);
        array(&mut out, 4);
        bytes(&mut out, &h.registry_address);
        bytes(&mut out, &h.anchor_address);
        bytes(&mut out, &self.registry_code_hash);
        bytes(&mut out, &self.anchor_code_hash);
        number(&mut out, 5);
        array(&mut out, 4);
        bytes(&mut out, &h.org_id);
        bytes(&mut out, &h.stream_id);
        number(&mut out, h.sequence);
        bytes(&mut out, &h.checkpoint_id()?);
        number(&mut out, 6);
        array(&mut out, 2);
        bytes(&mut out, &self.envelope_commitment);
        bytes(&mut out, &self.evidence_manifest_digest);
        number(&mut out, 7);
        bytes(&mut out, &self.keyset_digest);
        number(&mut out, 8);
        bytes(&mut out, &self.policy_catalog_digest);
        number(&mut out, 9);
        array(&mut out, 4);
        number(&mut out, self.watermark);
        number(&mut out, self.expected_events);
        number(&mut out, self.present_events);
        number(&mut out, self.gaps);
        number(&mut out, 10);
        number(&mut out, self.verified_properties as u64);
        number(&mut out, 11);
        array(&mut out, 2);
        number(&mut out, self.issued_at);
        number(&mut out, self.expires_at);
        number(&mut out, 12);
        number(&mut out, h.source_kind as u64);
        number(&mut out, 13);
        bytes(&mut out, &self.previous_accepted_id);
        Ok(out)
    }
    pub fn digest(&self, env: &Envelope) -> Result<[u8; 32], Error> {
        Ok(digest(b"AKG:ASSESSMENT:v1\0", &self.canonical_cbor(env)?))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Vote {
    pub witness_id: [u8; 32],
    pub ed25519_signature: Vec<u8>,
    pub mldsa_signature: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckpointReport {
    pub checkpoint_id: [u8; 32],
    pub reference_block: u64,
    pub fresh: Option<bool>,
    pub coverage_complete: bool,
    pub trust_mode: &'static str,
}

/// Verifies checkpoint identity, hybrid signatures and attested institutional/anchor binding.
/// Does not claim to verify a WER or MMR inclusion: use mmr::verify for those properties.
pub fn verify_attested_checkpoint(
    env: &Envelope,
    keyset: &Keyset,
    assessment: &Assessment,
    votes: &[Vote],
    trust: &Trust,
    now: Option<u64>,
) -> Result<CheckpointReport, Error> {
    let h = &env.header;
    h.validate()?;
    trust.validate()?;
    if votes.len() > 4 {
        return Err(Error::Quorum);
    }
    let keyset_ml_hash = keccak(&keyset.key.mldsa);
    if trust
        .witnesses
        .iter()
        .any(|w| w.key.ed25519 == keyset.key.ed25519 || keccak(&w.key.mldsa) == keyset_ml_hash)
    {
        return Err(Error::Binding);
    }
    if h.anchor_chain_id != trust.chain_id
        || h.anchor_genesis_hash != trust.genesis
        || h.registry_address != trust.registry
        || h.anchor_address != trust.anchor
        || h.mmr_profile_digest != trust.mmr_profile_digest
        || assessment.config_digest != trust.config_digest
        || assessment.epoch != trust.epoch
        || assessment.registry_code_hash != trust.registry_code_hash
        || assessment.anchor_code_hash != trust.anchor_code_hash
        || assessment.policy_catalog_digest != trust.policy_catalog_digest
        || assessment.envelope_commitment != env.commitment()?
        || assessment.keyset_digest != keyset.digest()?
        || keyset.org_id != h.org_id
        || keyset.version != h.keyset_version
        || keccak(&keyset.key.ed25519) != h.ed25519_key_id
        || keccak(&keyset.key.mldsa) != h.mldsa_key_id
        || keyset.registered_block > assessment.first_anchored_block
        || assessment.first_anchored_block > assessment.block_number
        || assessment.previous_accepted_id != h.prev_checkpoint_id
        || assessment.verified_properties != 0x3f
        || assessment.block_hash == [0; 32]
        || assessment.state_root == [0; 32]
        || assessment.evidence_manifest_digest == [0; 32]
    {
        return Err(Error::Binding);
    }
    if keyset.valid_from > h.declared_signed_at
        || h.declared_signed_at >= keyset.valid_until
        || assessment.first_anchored_at < h.declared_signed_at
        || assessment.first_anchored_at >= keyset.valid_until
        || assessment.first_anchored_at > assessment.issued_at
        || keyset
            .revoked_at
            .is_some_and(|t| assessment.first_anchored_at >= t)
        || assessment.expires_at < assessment.issued_at
        || assessment.expires_at - assessment.issued_at > 86400
    {
        return Err(Error::Time);
    }
    if let Some(now) = now {
        if assessment.issued_at > now.saturating_add(300) {
            return Err(Error::Time);
        }
    }
    verify_hybrid(
        &keyset.key,
        &h.checkpoint_id()?,
        &env.ed25519_signature,
        &env.mldsa_signature,
        MLDSA_CONTEXT,
    )?;
    let digest = assessment.digest(env)?;
    let mut seen = HashSet::new();
    let mut distinct_orgs = HashSet::new();
    for vote in votes {
        if !seen.insert(vote.witness_id) {
            return Err(Error::Quorum);
        }
        let witness = trust
            .witnesses
            .iter()
            .find(|w| w.id == vote.witness_id)
            .ok_or(Error::Quorum)?;
        if witness
            .revoked_at
            .is_some_and(|t| assessment.issued_at >= t)
        {
            return Err(Error::Quorum);
        }
        verify_hybrid(
            &witness.key,
            &digest,
            &vote.ed25519_signature,
            &vote.mldsa_signature,
            ATTEST_CONTEXT,
        )?;
        distinct_orgs.insert(witness.org_id);
    }
    if seen.len() < 3 || distinct_orgs.len() < trust.min_distinct_orgs as usize {
        return Err(Error::Quorum);
    }
    Ok(CheckpointReport {
        checkpoint_id: h.checkpoint_id()?,
        reference_block: assessment.block_number,
        fresh: now.map(|n| n >= assessment.issued_at && n < assessment.expires_at),
        coverage_complete: assessment.gaps == 0
            && assessment.expected_events == assessment.present_events,
        trust_mode: "TRUSTED_ATTESTATION",
    })
}

/// Política externa de independência institucional, revogação de testemunhas e
/// proteção anti-rollback de época, mantendo `Trust` e `Witness` retrocompatíveis.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WitnessPolicy {
    /// Mapa externo `witness_id -> (org_id, revoked_at)` para cada testemunha confiada.
    pub witnesses: BTreeMap<[u8; 32], ([u8; 32], Option<u64>)>,
    /// Menor época de `Trust` aceita localmente (impede rollback de configuração).
    pub min_epoch: u64,
}

/// Verifica checkpoint atestado aplicando política externa de independência institucional,
/// revogação de testemunhas e época mínima (anti-rollback), delegando à verificação
/// híbrida existente em `verify_attested_checkpoint`.
pub fn verify_attested_checkpoint_with_policy(
    env: &Envelope,
    keyset: &Keyset,
    assessment: &Assessment,
    votes: &[Vote],
    trust: &Trust,
    policy: &WitnessPolicy,
    now: Option<u64>,
) -> Result<CheckpointReport, Error> {
    trust.validate()?;
    if trust.epoch < policy.min_epoch || assessment.epoch < policy.min_epoch {
        return Err(Error::Binding);
    }
    if votes.len() > 4 {
        return Err(Error::Quorum);
    }

    let mut trust_orgs = HashSet::new();
    for witness in &trust.witnesses {
        let (org_id, _) = policy.witnesses.get(&witness.id).ok_or(Error::Quorum)?;
        if *org_id == [0; 32] {
            return Err(Error::Binding);
        }
        if !trust_orgs.insert(*org_id) {
            return Err(Error::Quorum);
        }
    }

    let mut seen_witnesses = HashSet::new();
    let mut seen_orgs = HashSet::new();
    let mut eligible_votes = Vec::with_capacity(votes.len());
    for vote in votes {
        if !seen_witnesses.insert(vote.witness_id) {
            return Err(Error::Quorum);
        }
        if !trust.witnesses.iter().any(|w| w.id == vote.witness_id) {
            return Err(Error::Quorum);
        }
        let (org_id, revoked_at) = policy
            .witnesses
            .get(&vote.witness_id)
            .ok_or(Error::Quorum)?;
        if *org_id == [0; 32] || *org_id == env.header.org_id {
            return Err(Error::Binding);
        }
        if revoked_at.is_some_and(|t| assessment.issued_at >= t) {
            continue;
        }
        if !seen_orgs.insert(*org_id) {
            return Err(Error::Quorum);
        }
        eligible_votes.push(vote.clone());
    }
    if eligible_votes.len() < 3 {
        return Err(Error::Quorum);
    }

    verify_attested_checkpoint(env, keyset, assessment, &eligible_votes, trust, now)
}
