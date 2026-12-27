#![cfg(feature = "rbb-pqc")]
use arkhe_pqc_core::{keygen_ml_dsa_44_from_seed, MlDsa44PrivateKey, PqcError};
use arkhe_rbb_core::rbb::trust::*;
use arkhe_rbb_core::rbb::{keccak, mmr, Envelope, Error, Header, MLDSA_CONTEXT};
use ed25519_dalek::{Signer as _, SigningKey};
use std::collections::BTreeMap;

fn material(seed: u8) -> (HybridKey, SigningKey, MlDsa44PrivateKey) {
    let ed = SigningKey::from_bytes(&[seed; 32]);
    let (pk, sk) = keygen_ml_dsa_44_from_seed(&[seed; 32]);
    (
        HybridKey {
            ed25519: ed.verifying_key().to_bytes(),
            mldsa: pk.to_bytes().to_vec(),
        },
        ed,
        sk,
    )
}
fn signatures(seed: u8, digest: &[u8; 32], context: &[u8]) -> (Vec<u8>, Vec<u8>) {
    let (_, ed, ml) = material(seed);
    (
        ed.sign(digest).to_bytes().to_vec(),
        ml.sign_deterministic(digest, context).unwrap().to_vec(),
    )
}
fn votes(a: &Assessment, e: &Envelope) -> Vec<Vote> {
    (10..14)
        .map(|seed| {
            let (ed, ml) = signatures(seed, &a.digest(e).unwrap(), ATTEST_CONTEXT);
            Vote {
                witness_id: [seed; 32],
                ed25519_signature: ed,
                mldsa_signature: ml,
            }
        })
        .collect()
}
fn fixture() -> (Envelope, Keyset, Assessment, Vec<Vote>, Trust) {
    let raw: serde_json::Value = serde_json::from_str(include_str!(
        "../../fixtures/protocol-v3.json"
    ))
    .unwrap();
    let mut header: Header = serde_json::from_value(raw["header"].clone()).unwrap();
    let (key, _, _) = material(7);
    header.ed25519_key_id = keccak(&key.ed25519);
    header.mldsa_key_id = keccak(&key.mldsa);
    let (ed, ml) = signatures(7, &header.checkpoint_id().unwrap(), MLDSA_CONTEXT);
    let env = Envelope {
        header: header.clone(),
        ed25519_signature: ed,
        mldsa_signature: ml,
    };
    let keys = Keyset {
        org_id: header.org_id,
        version: 1,
        key,
        registered_block: 2,
        valid_from: 1600000000,
        valid_until: 1900000000,
        revoked_at: None,
    };
    let trust = Trust {
        config_digest: [42; 32],
        epoch: 1,
        min_epoch: 1,
        min_distinct_orgs: 3,
        chain_id: header.anchor_chain_id,
        genesis: header.anchor_genesis_hash,
        registry: header.registry_address,
        anchor: header.anchor_address,
        registry_code_hash: [1; 32],
        anchor_code_hash: [2; 32],
        policy_catalog_digest: [3; 32],
        mmr_profile_digest: mmr::profile_digest(),
        witnesses: (10..14)
            .map(|seed| Witness {
                id: [seed; 32],
                org_id: [seed + 100; 32],
                key: material(seed).0,
                revoked_at: None,
            })
            .collect(),
    };
    let assessment = Assessment {
        config_digest: trust.config_digest,
        epoch: 1,
        block_number: 100,
        block_hash: [4; 32],
        state_root: [5; 32],
        registry_code_hash: trust.registry_code_hash,
        anchor_code_hash: trust.anchor_code_hash,
        envelope_commitment: env.commitment().unwrap(),
        evidence_manifest_digest: [6; 32],
        keyset_digest: keys.digest().unwrap(),
        policy_catalog_digest: trust.policy_catalog_digest,
        watermark: 1,
        expected_events: 1,
        present_events: 1,
        gaps: 0,
        verified_properties: 0x3f,
        issued_at: 1700000100,
        expires_at: 1700003700,
        first_anchored_at: 1700000050,
        first_anchored_block: 50,
        previous_accepted_id: [0; 32],
    };
    let v = votes(&assessment, &env);
    (env, keys, assessment, v, trust)
}

#[test]
fn real_ed25519_and_mldsa44_verify_three_of_four_pinned_witnesses() {
    let (e, k, a, v, t) = fixture();
    let report = verify_attested_checkpoint(&e, &k, &a, &v[..3], &t, Some(1700000200)).unwrap();
    assert_eq!(report.fresh, Some(true));
    assert!(report.coverage_complete);
    assert_eq!(report.trust_mode, "TRUSTED_ATTESTATION");
    assert_eq!(report.reference_block, 100);
}

#[test]
fn two_votes_duplicate_votes_unknown_signers_and_reused_keys_do_not_form_quorum() {
    let (e, k, a, v, t) = fixture();
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &a, &v[..2], &t, None),
        Err(Error::Quorum)
    );
    let duplicate = vec![v[0].clone(), v[0].clone(), v[1].clone()];
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &a, &duplicate, &t, None),
        Err(Error::Quorum)
    );
    let mut unknown = v[..3].to_vec();
    unknown[2].witness_id = [99; 32];
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &a, &unknown, &t, None),
        Err(Error::Quorum)
    );
    let mut same = t.clone();
    same.witnesses[3].key = same.witnesses[0].key.clone();
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &a, &v[..3], &same, None),
        Err(Error::Quorum)
    );
}

#[test]
fn valid_attestation_cannot_be_reused_with_altered_snapshot_or_assessment() {
    let (e, k, a, v, t) = fixture();
    let mut forged = k.clone();
    forged.valid_until += 1;
    assert_eq!(
        verify_attested_checkpoint(&e, &forged, &a, &v[..3], &t, None),
        Err(Error::Binding)
    );
    let mut forged = a.clone();
    forged.block_hash = [99; 32];
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &forged, &v[..3], &t, None),
        Err(Error::Signature)
    );
    let mut forged = a.clone();
    forged.epoch += 1;
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &forged, &v[..3], &t, None),
        Err(Error::Binding)
    );
    let mut changed = e.clone();
    changed.header.org_id = [99; 32];
    assert_eq!(
        verify_attested_checkpoint(&changed, &k, &a, &v[..3], &t, None),
        Err(Error::Binding)
    );
}

#[test]
fn attackers_self_signed_keyset_and_votes_do_not_replace_external_trust() {
    let (mut e, mut k, mut a, _, t) = fixture();
    k.key = material(99).0;
    e.header.ed25519_key_id = keccak(&k.key.ed25519);
    e.header.mldsa_key_id = keccak(&k.key.mldsa);
    let (ed, ml) = signatures(99, &e.header.checkpoint_id().unwrap(), MLDSA_CONTEXT);
    e.ed25519_signature = ed;
    e.mldsa_signature = ml;
    a.keyset_digest = k.digest().unwrap();
    a.envelope_commitment = e.commitment().unwrap();
    let (ed, ml) = signatures(99, &a.digest(&e).unwrap(), ATTEST_CONTEXT);
    let attacker = Vote {
        witness_id: [99; 32],
        ed25519_signature: ed,
        mldsa_signature: ml,
    };
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &a, &[attacker], &t, None),
        Err(Error::Quorum)
    );
}

#[test]
fn hybrid_requires_both_signatures_and_the_exact_mldsa_context() {
    let (e, k, _, _, _) = fixture();
    let id = e.header.checkpoint_id().unwrap();
    let mut ed = e.ed25519_signature.clone();
    ed[0] ^= 1;
    assert_eq!(
        verify_hybrid(&k.key, &id, &ed, &e.mldsa_signature, MLDSA_CONTEXT),
        Err(Error::Signature)
    );
    let mut ml = e.mldsa_signature.clone();
    ml[100] ^= 1;
    assert_eq!(
        verify_hybrid(&k.key, &id, &e.ed25519_signature, &ml, MLDSA_CONTEXT),
        Err(Error::Signature)
    );
    assert_eq!(
        verify_hybrid(
            &k.key,
            &id,
            &e.ed25519_signature,
            &e.mldsa_signature,
            ATTEST_CONTEXT
        ),
        Err(Error::Signature)
    );
    assert_eq!(
        verify_hybrid(
            &k.key,
            &id,
            &e.ed25519_signature,
            &e.mldsa_signature[..5],
            MLDSA_CONTEXT
        ),
        Err(Error::SignatureLength)
    );
}

#[test]
fn revocation_and_registration_block_prevent_backdated_acceptance() {
    let (e, mut k, mut a, _, t) = fixture();
    k.revoked_at = Some(1700000025);
    a.keyset_digest = k.digest().unwrap();
    let v = votes(&a, &e);
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &a, &v[..3], &t, None),
        Err(Error::Time)
    );
    k.revoked_at = None;
    k.registered_block = 51;
    a.keyset_digest = k.digest().unwrap();
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &a, &v[..3], &t, None),
        Err(Error::Binding)
    );
}

#[test]
fn offline_and_stale_attestations_do_not_claim_current_freshness() {
    let (e, k, a, v, t) = fixture();
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &a, &v[..3], &t, None)
            .unwrap()
            .fresh,
        None
    );
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &a, &v[..3], &t, Some(a.expires_at))
            .unwrap()
            .fresh,
        Some(false)
    );
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &a, &v[..3], &t, Some(a.issued_at - 301)),
        Err(Error::Time)
    );
    let mut changed = a.clone();
    changed.expires_at = changed.issued_at + 86401;
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &changed, &v[..3], &t, None),
        Err(Error::Time)
    );
}

#[test]
fn coverage_gaps_are_reported_separately_from_checkpoint_authenticity() {
    let (e, k, mut a, _, t) = fixture();
    a.gaps = 1;
    a.expected_events = 2;
    let v = votes(&a, &e);
    assert!(
        !verify_attested_checkpoint(&e, &k, &a, &v[..3], &t, None)
            .unwrap()
            .coverage_complete
    );
    assert_eq!(a.canonical_cbor(&e).unwrap()[0], 0xae);
}

#[test]
fn unconfigured_production_custody_and_local_seed_guard_fail_closed() {
    let custody = UnconfiguredProductionCustody;
    assert!(matches!(custody.public_key(), Err(Error::Custody(_))));
    assert!(matches!(
        custody.sign_checkpoint_digest(&[1; 32], MLDSA_CONTEXT),
        Err(Error::Custody(_))
    ));
    assert!(matches!(
        require_local_test_seed_opt_in(None, &LOCAL_FIXTURE_CHAIN_ID_BYTES),
        Err(Error::Custody(_))
    ));
    assert!(matches!(
        require_local_test_seed_opt_in(Some("0"), &LOCAL_FIXTURE_CHAIN_ID_BYTES),
        Err(Error::Custody(_))
    ));
    let mut wrong_chain = LOCAL_FIXTURE_CHAIN_ID_BYTES;
    wrong_chain[31] = 0x3a; // 1338
    assert!(matches!(
        require_local_test_seed_opt_in(Some("1"), &wrong_chain),
        Err(Error::Custody(_))
    ));
    assert_eq!(
        require_local_test_seed_opt_in(Some("1"), &LOCAL_FIXTURE_CHAIN_ID_BYTES),
        Ok(())
    );
}

#[test]
fn zeroed_trust_anchor_and_self_attesting_issuer_are_rejected() {
    let (e, mut k, a, v, t) = fixture();
    let mut zero_trust = t.clone();
    zero_trust.config_digest = [0; 32];
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &a, &v[..3], &zero_trust, None),
        Err(Error::Binding)
    );
    let mut zero_registry = t.clone();
    zero_registry.registry = [0; 20];
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &a, &v[..3], &zero_registry, None),
        Err(Error::Binding)
    );
    k.key = t.witnesses[0].key.clone();
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &a, &v[..3], &t, None),
        Err(Error::Binding)
    );
}

#[test]
fn verify_hybrid_rejects_empty_and_oversized_fips204_context() {
    let (e, k, _, _, _) = fixture();
    let id = e.header.checkpoint_id().unwrap();

    // arkhe-pqc-core já bloqueia assinatura com contexto vazio (fail-closed),
    // e verify_hybrid também deve rejeitar contexto vazio com Error::EmptyContext.
    let (_, _, sk) = material(7);
    assert_eq!(sk.sign_deterministic(&id, b""), Err(PqcError::EmptyContext));
    assert_eq!(
        verify_hybrid(&k.key, &id, &e.ed25519_signature, &e.mldsa_signature, b""),
        Err(Error::EmptyContext)
    );

    // Contexts exceeding the FIPS 204 §5.2 255-byte limit must fail closed.
    let oversized_ctx = [b'x'; MAX_FIPS204_CONTEXT_LEN + 1];
    assert_eq!(
        verify_hybrid(
            &k.key,
            &id,
            &e.ed25519_signature,
            &e.mldsa_signature,
            &oversized_ctx
        ),
        Err(Error::ContextTooLong)
    );

    // Boundary check: a 255-byte context is valid per FIPS 204 §5.2.
    let max_ctx = [b'x'; MAX_FIPS204_CONTEXT_LEN];
    let (ed_max, ml_max) = signatures(7, &id, &max_ctx);
    assert_eq!(verify_hybrid(&k.key, &id, &ed_max, &ml_max, &max_ctx), Ok(()));
}

#[test]
fn pqc_error_maps_fail_closed_to_rbb_error() {
    assert_eq!(Error::from(PqcError::EmptyContext), Error::EmptyContext);
    assert_eq!(
        Error::from(PqcError::ContextTooLong {
            max: MAX_FIPS204_CONTEXT_LEN,
            actual: 256,
        }),
        Error::ContextTooLong
    );
    assert_eq!(
        Error::from(PqcError::InvalidPublicKeyLength {
            expected: arkhe_pqc_core::ML_DSA_44_PK_LEN,
            actual: 1,
        }),
        Error::SignatureLength
    );
    assert_eq!(
        Error::from(PqcError::InvalidSecretKeyLength {
            expected: arkhe_pqc_core::ML_DSA_44_SK_LEN,
            actual: 1,
        }),
        Error::SignatureLength
    );
    assert_eq!(
        Error::from(PqcError::InvalidSignatureLength {
            expected: arkhe_pqc_core::ML_DSA_44_SIG_LEN,
            actual: 1,
        }),
        Error::SignatureLength
    );
    assert_eq!(Error::from(PqcError::InvalidSignature), Error::Signature);
    assert_eq!(Error::from(PqcError::InvalidPublicKey), Error::Signature);
    assert_eq!(Error::from(PqcError::SigningFailed), Error::Signature);
    assert_eq!(
        Error::from(PqcError::UnsupportedAlgorithm),
        Error::Signature
    );
}

#[test]
fn witness_quorum_rejects_same_org_revoked_witness_and_epoch_downgrade() {
    let (e, k, a, v, t) = fixture();

    // Testemunha com org_id zerado deve ser rejeitada em Trust::validate() (fail-closed).
    let mut zero_org = t.clone();
    zero_org.witnesses[0].org_id = [0; 32];
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &a, &v[..3], &zero_org, None),
        Err(Error::Quorum)
    );

    // Piso min_distinct_orgs abaixo do quórum 3-de-4 da RBB deve falhar fechado.
    let mut weak_org_quorum = t.clone();
    weak_org_quorum.min_distinct_orgs = 2;
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &a, &v[..3], &weak_org_quorum, None),
        Err(Error::Quorum)
    );

    // Configuração com menos organizações ativas distintas que min_distinct_orgs deve falhar.
    let mut only_two_orgs = t.clone();
    only_two_orgs.witnesses[1].org_id = only_two_orgs.witnesses[0].org_id;
    only_two_orgs.witnesses[3].org_id = only_two_orgs.witnesses[2].org_id;
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &a, &v[..3], &only_two_orgs, None),
        Err(Error::Quorum)
    );

    // 3 votos válidos de testemunhas distintas, porém concentrados em apenas 2 organizações,
    // devem ser rejeitados; com 3 organizações distintas o quórum é aceito.
    let mut shared_org = t.clone();
    shared_org.witnesses[1].org_id = shared_org.witnesses[0].org_id;
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &a, &v[..3], &shared_org, None),
        Err(Error::Quorum)
    );
    let three_distinct_org_votes = vec![v[0].clone(), v[2].clone(), v[3].clone()];
    assert!(
        verify_attested_checkpoint(&e, &k, &a, &three_distinct_org_votes, &shared_org, None)
            .is_ok()
    );

    // Voto de testemunha revogada em ou antes de assessment.issued_at deve ser rejeitado.
    let mut revoked_one = t.clone();
    revoked_one.witnesses[0].revoked_at = Some(a.issued_at);
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &a, &v[..3], &revoked_one, None),
        Err(Error::Quorum)
    );
    // As 3 testemunhas ativas restantes de organizações distintas continuam formando quórum.
    assert!(verify_attested_checkpoint(&e, &k, &a, &v[1..4], &revoked_one, None).is_ok());

    // Revogação estritamente posterior a assessment.issued_at não invalida avaliação anterior.
    let mut revoked_later = t.clone();
    revoked_later.witnesses[0].revoked_at = Some(a.issued_at + 1);
    assert!(verify_attested_checkpoint(&e, &k, &a, &v[..3], &revoked_later, None).is_ok());

    // Duas testemunhas revogadas deixam apenas 2 orgs ativas (< min_distinct_orgs = 3).
    let mut revoked_two = t.clone();
    revoked_two.witnesses[0].revoked_at = Some(a.issued_at + 10);
    revoked_two.witnesses[1].revoked_at = Some(a.issued_at + 10);
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &a, &v[..3], &revoked_two, None),
        Err(Error::Quorum)
    );

    // Downgrade de época (epoch < min_epoch) deve ser rejeitado em Trust::validate().
    let mut downgraded = t.clone();
    downgraded.min_epoch = 2;
    assert_eq!(
        verify_attested_checkpoint(&e, &k, &a, &v[..3], &downgraded, None),
        Err(Error::Binding)
    );
}

#[test]
fn witness_policy_wrapper_rejects_same_org_and_revoked_witness() {
    let (e, k, a, v, t) = fixture();
    let valid_policy = WitnessPolicy {
        witnesses: BTreeMap::from([
            ([10; 32], ([101; 32], None)),
            ([11; 32], ([102; 32], None)),
            ([12; 32], ([103; 32], None)),
            ([13; 32], ([104; 32], None)),
        ]),
        min_epoch: 1,
    };

    // Caso válido: 3 de 4 testemunhas de instituições distintas, sem revogação e época >= min_epoch.
    let report = verify_attested_checkpoint_with_policy(
        &e,
        &k,
        &a,
        &v[..3],
        &t,
        &valid_policy,
        Some(1700000200),
    )
    .unwrap();
    assert_eq!(report.fresh, Some(true));
    assert!(report.coverage_complete);
    assert_eq!(report.trust_mode, "TRUSTED_ATTESTATION");

    // Rejeita testemunhas pertencentes à mesma organização (viola independência institucional).
    let mut same_org = valid_policy.clone();
    same_org.witnesses.insert([11; 32], ([101; 32], None));
    assert_eq!(
        verify_attested_checkpoint_with_policy(&e, &k, &a, &v[..3], &t, &same_org, None),
        Err(Error::Quorum)
    );

    // Rejeita voto de testemunha pertencente à mesma organização emissora do checkpoint.
    let mut issuer_org = valid_policy.clone();
    issuer_org
        .witnesses
        .insert([10; 32], (e.header.org_id, None));
    assert_eq!(
        verify_attested_checkpoint_with_policy(&e, &k, &a, &v[..3], &t, &issuer_org, None),
        Err(Error::Binding)
    );

    // Rejeita quando uma das 3 testemunhas votantes foi revogada em ou antes de assessment.issued_at.
    let mut revoked = valid_policy.clone();
    revoked
        .witnesses
        .insert([12; 32], ([103; 32], Some(a.issued_at)));
    assert_eq!(
        verify_attested_checkpoint_with_policy(&e, &k, &a, &v[..3], &t, &revoked, None),
        Err(Error::Quorum)
    );

    // Com os 4 votos presentes, a testemunha revogada não conta, mas as 3 restantes válidas formam quórum.
    assert!(
        verify_attested_checkpoint_with_policy(&e, &k, &a, &v[..4], &t, &revoked, None).is_ok()
    );

    // Revogação estritamente posterior a assessment.issued_at não invalida atestação histórica.
    let mut revoked_later = valid_policy.clone();
    revoked_later
        .witnesses
        .insert([12; 32], ([103; 32], Some(a.issued_at + 1)));
    assert!(
        verify_attested_checkpoint_with_policy(&e, &k, &a, &v[..3], &t, &revoked_later, None)
            .is_ok()
    );

    // Rejeita rollback de época (trust.epoch < policy.min_epoch).
    let mut rollback = valid_policy.clone();
    rollback.min_epoch = t.epoch + 1;
    assert_eq!(
        verify_attested_checkpoint_with_policy(&e, &k, &a, &v[..3], &t, &rollback, None),
        Err(Error::Binding)
    );

    // Fail-closed: testemunha confiada sem entrada na política externa é rejeitada.
    let mut missing_witness = valid_policy.clone();
    missing_witness.witnesses.remove(&[13; 32]);
    assert_eq!(
        verify_attested_checkpoint_with_policy(&e, &k, &a, &v[..3], &t, &missing_witness, None),
        Err(Error::Quorum)
    );

    // Fail-closed: org_id zerado na política externa é rejeitado.
    let mut zero_org = valid_policy;
    zero_org.witnesses.insert([10; 32], ([0; 32], None));
    assert_eq!(
        verify_attested_checkpoint_with_policy(&e, &k, &a, &v[..3], &t, &zero_org, None),
        Err(Error::Binding)
    );
}
