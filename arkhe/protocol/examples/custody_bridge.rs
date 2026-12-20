//! PUBLIC TEST KEYS ONLY. Recomputes a single-batch or resumed multi-batch MMR frontier and checks a v3 envelope.
#[cfg(feature = "rbb-pqc")]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use arkhe_rbb_core::rbb::{
        keccak, mmr,
        trust::{require_local_test_seed_opt_in, verify_hybrid, HybridKey, LOCAL_TEST_SEEDS_ENV},
        Envelope, MLDSA_CONTEXT,
    };
    use fips204::{
        ml_dsa_44,
        traits::{KeyGen, SerDes},
    };
    use serde::Deserialize;
    use std::io::{self, Read};

    fn decode_hex_32(input: &str, label: &str) -> Result<[u8; 32], Box<dyn std::error::Error>> {
        let trimmed = input.strip_prefix("0x").unwrap_or(input);
        hex::decode(trimmed)?
            .try_into()
            .map_err(|_| format!("{label} length").into())
    }

    fn de_u64_or_string<'de, D>(deserializer: D) -> Result<u64, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum U64OrString {
            Num(u64),
            Str(String),
        }
        match U64OrString::deserialize(deserializer)? {
            U64OrString::Num(v) => Ok(v),
            U64OrString::Str(s) => s.parse::<u64>().map_err(serde::de::Error::custom),
        }
    }

    fn de_opt_u64_or_string<'de, D>(deserializer: D) -> Result<Option<u64>, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum OptU64OrString {
            Num(u64),
            Str(String),
        }
        Option::<OptU64OrString>::deserialize(deserializer)?
            .map(|v| match v {
                OptU64OrString::Num(n) => Ok(n),
                OptU64OrString::Str(s) => s.parse::<u64>().map_err(serde::de::Error::custom),
            })
            .transpose()
    }

    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct FrontierInput {
        #[serde(deserialize_with = "de_u64_or_string")]
        count: u64,
        peaks: Vec<String>,
    }

    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Request {
        records: Vec<String>,
        manifest_digest: String,
        #[serde(default)]
        previous_frontier: Option<FrontierInput>,
        #[serde(default, deserialize_with = "de_opt_u64_or_string")]
        sequence: Option<u64>,
        #[serde(default, deserialize_with = "de_opt_u64_or_string")]
        first_leaf_index: Option<u64>,
        #[serde(default)]
        prev_checkpoint_id: Option<String>,
        envelope: Option<Envelope>,
        #[serde(default)]
        trusted_key: Option<HybridKey>,
    }

    let mut data = Vec::new();
    io::stdin().take(1_048_577).read_to_end(&mut data)?;
    if data.len() > 1_048_576 {
        return Err("RESOURCE_LIMIT".into());
    }
    let request: Request = serde_json::from_slice(&data)?;
    if request.records.is_empty() || request.records.len() > 128 {
        return Err("RESOURCE_LIMIT".into());
    }

    let mut frontier = if let Some(prev) = request.previous_frontier {
        if prev.peaks.len() > 64 {
            return Err("RESOURCE_LIMIT".into());
        }
        let mut peaks = Vec::with_capacity(prev.peaks.len());
        for peak in prev.peaks {
            peaks.push(decode_hex_32(&peak, "peak")?);
        }
        let f = mmr::Frontier {
            count: prev.count,
            peaks,
        };
        f.validate()?;
        f
    } else {
        mmr::Frontier::default()
    };

    let prev_count = frontier.count;
    let batch_leaf_count = request.records.len() as u64;
    if let Some(fli) = request.first_leaf_index {
        if fli != prev_count {
            return Err("CHECKPOINT_BINDING".into());
        }
    }
    if let Some(seq) = request.sequence {
        if seq == 0 || (seq == 1) != (prev_count == 0) {
            return Err("CHECKPOINT_BINDING".into());
        }
    }
    let expected_prev_id = match request.prev_checkpoint_id {
        Some(ref hex_id) => Some(decode_hex_32(hex_id, "prev_checkpoint_id")?),
        None => None,
    };
    if let Some(prev_id) = expected_prev_id {
        let is_zero = prev_id == [0u8; 32];
        if (prev_count == 0) != is_zero {
            return Err("CHECKPOINT_BINDING".into());
        }
    }

    for record in request.records {
        let bytes = decode_hex_32(&record, "record")?;
        frontier.append(&bytes)?;
    }
    let root = frontier.root()?;
    let expected_total = prev_count
        .checked_add(batch_leaf_count)
        .ok_or("RESOURCE_LIMIT")?;
    if frontier.count != expected_total {
        return Err("CHECKPOINT_BINDING".into());
    }

    let mut test_keys_public = false;
    if let Some(envelope) = request.envelope {
        let key = match request.trusted_key {
            Some(trusted) => trusted,
            None => {
                let allow_local = std::env::var(LOCAL_TEST_SEEDS_ENV).ok();
                require_local_test_seed_opt_in(
                    allow_local.as_deref(),
                    &envelope.header.anchor_chain_id,
                )?;
                test_keys_public = true;
                let ed = ed25519_dalek::SigningKey::from_bytes(&[7; 32]);
                let (pk, _) = ml_dsa_44::KG::keygen_from_seed(&[7; 32]);
                HybridKey {
                    ed25519: ed.verifying_key().to_bytes(),
                    mldsa: pk.into_bytes().to_vec(),
                }
            }
        };
        let manifest = decode_hex_32(&request.manifest_digest, "manifest")?;
        let h = &envelope.header;
        let seq_matches = match request.sequence {
            Some(seq) => h.sequence == seq,
            None => h.sequence >= 1 && (h.sequence == 1) == (prev_count == 0),
        };
        let prev_id_matches = match expected_prev_id {
            Some(prev_id) => h.prev_checkpoint_id == prev_id,
            None => (h.sequence == 1) == (h.prev_checkpoint_id == [0u8; 32]),
        };
        if !seq_matches
            || !prev_id_matches
            || h.sequence == 0
            || h.prev_present != (h.sequence > 1)
            || h.prev_present != (h.prev_checkpoint_id != [0u8; 32])
            || h.mmr_root != root
            || h.total_leaf_count != frontier.count
            || h.first_leaf_index != prev_count
            || h.batch_leaf_count != batch_leaf_count
            || h.first_leaf_index.checked_add(h.batch_leaf_count) != Some(h.total_leaf_count)
            || h.batch_manifest_digest != manifest
            || h.mmr_profile_digest != mmr::profile_digest()
            || h.ed25519_key_id != keccak(&key.ed25519)
            || h.mldsa_key_id != keccak(&key.mldsa)
        {
            return Err("CHECKPOINT_BINDING".into());
        }
        envelope.encode()?;
        verify_hybrid(
            &key,
            &h.checkpoint_id()?,
            &envelope.ed25519_signature,
            &envelope.mldsa_signature,
            MLDSA_CONTEXT,
        )?;
    }

    let peaks_hex: Vec<String> = frontier.peaks.iter().map(hex::encode).collect();
    println!(
        "{}",
        serde_json::json!({
            "root": hex::encode(root),
            "count": frontier.count.to_string(),
            "first_leaf_index": prev_count.to_string(),
            "batch_leaf_count": batch_leaf_count.to_string(),
            "profile": hex::encode(mmr::profile_digest()),
            "frontier": {
                "count": frontier.count.to_string(),
                "peaks": peaks_hex,
            },
            "test_keys_public": test_keys_public
        })
    );
    Ok(())
}
#[cfg(not(feature = "rbb-pqc"))]
fn main() {
    eprintln!("requires rbb-pqc; test only");
    std::process::exit(2);
}
