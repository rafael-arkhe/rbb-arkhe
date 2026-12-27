//! Testes consumidores e de integração fail-closed do Vade Mecum Jurídico-Normativo.
//!
//! Guardrail 1 ("Se eu deletar isto, qual teste falha?"):
//! Cada validação crítica do pipeline (SHA-256 canônico, vigência, autoridade/jurisdição,
//! prova e raiz MMR v3, `ConstitutionGraph`, `ContainmentGate` e vínculo com `Header::policy_digest`)
//! possui teste consumidor dedicado que falha imediatamente caso o controle seja removido.

use arkhe_rbb_core::rbb::vade_mecum::{
    compile_catalog, sha256, verify_catalog_offline, ActFacts, CatalogTrustAnchor, ContainmentGate,
    JurisdictionScope, LegalNorm, NormClause, PolicyMapping, PolicyRule, PolicyRuleKind,
    PolicyVerdict, VadeMecumCatalog, EVALUATOR_VERSION, LEGAL_DISCLAIMER_PT_BR,
};
use arkhe_rbb_core::rbb::{mmr, Error, Header};
use std::collections::{BTreeMap, BTreeSet};

const REF_TIME_VIGENTE: u64 = 1_750_000_000;

fn montar_norma(
    norm_id: &str,
    title: &str,
    authority: &str,
    jurisdiction: &str,
    scope: JurisdictionScope,
    version: u64,
    effective_from: u64,
    effective_until: Option<u64>,
    clauses: Vec<NormClause>,
    policy_mapping: PolicyMapping,
) -> LegalNorm {
    let mut norm = LegalNorm {
        norm_id: norm_id.to_string(),
        title: title.to_string(),
        authority: authority.to_string(),
        jurisdiction: jurisdiction.to_string(),
        scope,
        version,
        revision: format!("rev-{version}"),
        effective_from,
        effective_until,
        clauses,
        canonical_text_sha256: [0; 32],
        policy_mapping,
    };
    norm.canonical_text_sha256 = norm
        .compute_canonical_text_sha256()
        .expect("cláusulas de fixture devem gerar SHA-256 canônico");
    norm
}

fn normas_base_br_rbb() -> Vec<LegalNorm> {
    let cf88_art37 = montar_norma(
        "BR-CF-1988-ART37",
        "Constituição Federal de 1988 — Art. 37 (Publicidade e Legalidade)",
        "CONGRESSO-NACIONAL",
        "BR-FED",
        JurisdictionScope::Federal,
        1,
        1_600_000_000,
        None,
        vec![NormClause {
            clause_id: "art-37-caput".to_string(),
            text: "A administração pública direta e indireta obedecerá aos princípios de legalidade, impessoalidade, moralidade, publicidade e eficiência.".to_string(),
        }],
        PolicyMapping {
            policy_id: "POL-PUBLICIDADE-DELIBERACAO".to_string(),
            act_types: vec!["DELIBERACAO_PLENARIO".to_string()],
            evaluator_version: EVALUATOR_VERSION,
            rules: vec![
                PolicyRule {
                    rule_id: "R-PUB-01".to_string(),
                    description: "Ato deliberativo exige publicação oficial em diário autenticado."
                        .to_string(),
                    mandatory: true,
                    kind: PolicyRuleKind::RequireFact {
                        fact_key: "publicacao_oficial".to_string(),
                        expected_value: "CONFIRMADA".to_string(),
                    },
                },
                PolicyRule {
                    rule_id: "R-IMP-01".to_string(),
                    description: "Vedada deliberação sob conflito de interesses declarado."
                        .to_string(),
                    mandatory: true,
                    kind: PolicyRuleKind::ForbidFact {
                        fact_key: "conflito_interesses".to_string(),
                        forbidden_value: "PRESENTE".to_string(),
                    },
                },
            ],
        },
    );

    let regimento_rbb = montar_norma(
        "RBB-REGIMENTO-001",
        "Regimento Interno do Comitê de Governança RBB — Quórum e Dois Turnos",
        "COMITE-EXECUTIVO-RBB",
        "BR-FED",
        JurisdictionScope::Institucional,
        2,
        1_700_000_000,
        Some(1_900_000_000),
        vec![
            NormClause {
                clause_id: "art-12-quorum".to_string(),
                text: "As deliberações qualificadas exigem quórum mínimo de três quintos dos membros votantes.".to_string(),
            },
            NormClause {
                clause_id: "art-14-turnos".to_string(),
                text: "Alterações estatutárias exigem aprovação em dois turnos com interstício mínimo de 86400 segundos.".to_string(),
            },
        ],
        PolicyMapping {
            policy_id: "POL-RBB-QUORUM-TURNOS".to_string(),
            act_types: vec!["DELIBERACAO_PLENARIO".to_string()],
            evaluator_version: EVALUATOR_VERSION,
            rules: vec![
                PolicyRule {
                    rule_id: "R-QUORUM-01".to_string(),
                    description: "Quórum mínimo de 309 votos favoráveis para aprovação qualificada."
                        .to_string(),
                    mandatory: true,
                    kind: PolicyRuleKind::RequireMinimumQuorum {
                        metric_key: "votos_favoraveis".to_string(),
                        minimum: 309,
                    },
                },
                PolicyRule {
                    rule_id: "R-TURNOS-01".to_string(),
                    description: "Aprovação em dois turnos com intervalo mínimo de 24 horas."
                        .to_string(),
                    mandatory: true,
                    kind: PolicyRuleKind::RequireApprovalRounds {
                        rounds_key: "turnos_aprovados".to_string(),
                        minimum_rounds: 2,
                        interval_key: "intersticio_segundos".to_string(),
                        min_interval_seconds: 86_400,
                    },
                },
            ],
        },
    );

    vec![regimento_rbb, cf88_art37]
}

fn ancora_confianca(catalog: &VadeMecumCatalog) -> CatalogTrustAnchor {
    CatalogTrustAnchor {
        expected_catalog_id: catalog.catalog_id.clone(),
        expected_mmr_root: catalog.mmr_root,
        expected_policy_catalog_digest: catalog.policy_catalog_digest,
        expected_mmr_profile_digest: mmr::profile_digest(),
        allowed_authorities: BTreeSet::from([
            "CONGRESSO-NACIONAL".to_string(),
            "COMITE-EXECUTIVO-RBB".to_string(),
        ]),
        allowed_jurisdictions: BTreeSet::from(["BR-FED".to_string()]),
    }
}

fn fatos_ato_conforme() -> ActFacts {
    ActFacts {
        act_id: "ATO-2026-0042".to_string(),
        act_type: "DELIBERACAO_PLENARIO".to_string(),
        jurisdiction: "BR-FED".to_string(),
        facts: BTreeMap::from([
            ("publicacao_oficial".to_string(), "CONFIRMADA".to_string()),
            ("conflito_interesses".to_string(), "AUSENTE".to_string()),
        ]),
        metrics: BTreeMap::from([
            ("votos_favoraveis".to_string(), 320),
            ("turnos_aprovados".to_string(), 2),
            ("intersticio_segundos".to_string(), 90_000),
        ]),
    }
}

fn header_fixture_com_policy(policy_digest: [u8; 32]) -> Header {
    let raw: serde_json::Value =
        serde_json::from_str(include_str!("../../fixtures/protocol-v3.json")).unwrap();
    let mut header: Header = serde_json::from_value(raw["header"].clone()).unwrap();
    header.policy_digest = policy_digest;
    header
}

#[test]
fn sha256_corresponde_aos_vetores_oficiais_nist_fips_180_4() {
    assert_eq!(
        hex::encode(sha256(b"")),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    assert_eq!(
        hex::encode(sha256(b"abc")),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    assert_eq!(
        hex::encode(sha256(
            b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"
        )),
        "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
    );
}

#[test]
fn fluxo_consumidor_completo_compila_verifica_offline_e_alimenta_containment_gate() {
    let normas = normas_base_br_rbb();
    let catalog = compile_catalog("VADE-MECUM-BR-RBB", 1, normas).unwrap();

    // Roundtrip JSON offline (simula carregamento de disco em ambiente isolado sem rede).
    let serialized = serde_json::to_string(&catalog).unwrap();
    let reloaded: VadeMecumCatalog = serde_json::from_str(&serialized).unwrap();
    let anchor = ancora_confianca(&reloaded);

    let verified = verify_catalog_offline(&reloaded, &anchor, REF_TIME_VIGENTE).unwrap();
    assert_eq!(verified.catalog_id(), "VADE-MECUM-BR-RBB");
    assert_eq!(verified.catalog_version(), 1);
    assert_eq!(verified.mmr_root(), reloaded.mmr_root);
    assert_eq!(
        verified.policy_catalog_digest(),
        reloaded.policy_catalog_digest
    );
    assert_eq!(verified.reference_time(), REF_TIME_VIGENTE);
    assert_eq!(verified.active_norms().len(), 2);
    assert!(verified.find_norm("BR-CF-1988-ART37").is_some());

    let graph = verified
        .build_constitution_graph("BR-FED", "DELIBERACAO_PLENARIO")
        .unwrap();
    assert_eq!(graph.jurisdiction(), "BR-FED");
    assert_eq!(graph.act_type(), "DELIBERACAO_PLENARIO");
    assert_eq!(graph.norms().len(), 2);
    assert_ne!(graph.policy_digest(), [0; 32]);

    let gate = ContainmentGate::new(graph);
    let act = fatos_ato_conforme();
    let header = header_fixture_com_policy(gate.policy_digest());

    let report = gate.evaluate_against_header(&act, &header).unwrap();
    assert_eq!(report.verdict, PolicyVerdict::Pass);
    assert_eq!(report.policy_digest, gate.policy_digest());
    assert_eq!(
        report.policy_catalog_digest,
        verified.policy_catalog_digest()
    );
    assert_eq!(report.evaluator_version, EVALUATOR_VERSION);
    assert!(report.violations.is_empty());
    assert!(report.missing_facts.is_empty());
    assert_eq!(report.legal_disclaimer, LEGAL_DISCLAIMER_PT_BR);
}

#[test]
fn compilacao_e_policy_digest_sao_deterministas_independente_da_ordem_de_entrada() {
    let normas_a = normas_base_br_rbb();
    let mut normas_b = normas_base_br_rbb();
    normas_b.reverse();

    let cat_a = compile_catalog("VADE-MECUM-BR-RBB", 1, normas_a).unwrap();
    let cat_b = compile_catalog("VADE-MECUM-BR-RBB", 1, normas_b).unwrap();

    assert_eq!(cat_a.mmr_root, cat_b.mmr_root);
    assert_eq!(cat_a.policy_catalog_digest, cat_b.policy_catalog_digest);

    let ver_a = verify_catalog_offline(&cat_a, &ancora_confianca(&cat_a), REF_TIME_VIGENTE).unwrap();
    let ver_b = verify_catalog_offline(&cat_b, &ancora_confianca(&cat_b), REF_TIME_VIGENTE).unwrap();
    let g_a = ver_a
        .build_constitution_graph("BR-FED", "DELIBERACAO_PLENARIO")
        .unwrap();
    let g_b = ver_b
        .build_constitution_graph("BR-FED", "DELIBERACAO_PLENARIO")
        .unwrap();
    assert_eq!(g_a.policy_digest(), g_b.policy_digest());
}

#[test]
fn falha_fechado_quando_texto_canonico_ou_digest_sha256_e_adulterado() {
    let mut catalog = compile_catalog("VADE-MECUM-BR-RBB", 1, normas_base_br_rbb()).unwrap();
    let anchor = ancora_confianca(&catalog);

    // Adultera o texto da cláusula sem atualizar o digest SHA-256.
    catalog.entries[0].norm.clauses[0].text.push_str(" [ADULTERADO]");
    assert_eq!(
        verify_catalog_offline(&catalog, &anchor, REF_TIME_VIGENTE).unwrap_err(),
        Error::CanonicalTextDigestMismatch
    );
}

#[test]
fn falha_fechado_quando_norma_esta_expirada_ou_ainda_nao_vigente() {
    let catalog = compile_catalog("VADE-MECUM-BR-RBB", 1, normas_base_br_rbb()).unwrap();
    let anchor = ancora_confianca(&catalog);

    // Antes do início da vigência de RBB-REGIMENTO-001 (1_700_000_000).
    assert_eq!(
        verify_catalog_offline(&catalog, &anchor, 1_650_000_000).unwrap_err(),
        Error::ExpiredOrInactiveNorm
    );

    // Exatamente no limite exclusivo effective_until (1_900_000_000).
    assert_eq!(
        verify_catalog_offline(&catalog, &anchor, 1_900_000_000).unwrap_err(),
        Error::ExpiredOrInactiveNorm
    );

    // Timestamp zero nunca é aceito.
    assert_eq!(
        verify_catalog_offline(&catalog, &anchor, 0).unwrap_err(),
        Error::Time
    );
}

#[test]
fn falha_fechado_para_autoridade_ou_jurisdicao_nao_autorizada() {
    let catalog = compile_catalog("VADE-MECUM-BR-RBB", 1, normas_base_br_rbb()).unwrap();

    // Remove uma autoridade da âncora de confiança externa.
    let mut anchor_sem_autoridade = ancora_confianca(&catalog);
    anchor_sem_autoridade
        .allowed_authorities
        .remove("COMITE-EXECUTIVO-RBB");
    assert_eq!(
        verify_catalog_offline(&catalog, &anchor_sem_autoridade, REF_TIME_VIGENTE).unwrap_err(),
        Error::UntrustedAuthorityOrJurisdiction
    );

    // Troca jurisdição permitida na âncora.
    let mut anchor_outra_jurisdicao = ancora_confianca(&catalog);
    anchor_outra_jurisdicao.allowed_jurisdictions = BTreeSet::from(["BR-SP".to_string()]);
    assert_eq!(
        verify_catalog_offline(&catalog, &anchor_outra_jurisdicao, REF_TIME_VIGENTE).unwrap_err(),
        Error::UntrustedAuthorityOrJurisdiction
    );
}

#[test]
fn falha_fechado_para_raiz_ou_prova_mmr_e_ancora_adulteradas() {
    let catalog = compile_catalog("VADE-MECUM-BR-RBB", 1, normas_base_br_rbb()).unwrap();
    let anchor = ancora_confianca(&catalog);

    // 1. Raiz MMR divergente da âncora confiada.
    let mut anchor_raiz_errada = anchor.clone();
    anchor_raiz_errada.expected_mmr_root[0] ^= 0xff;
    assert_eq!(
        verify_catalog_offline(&catalog, &anchor_raiz_errada, REF_TIME_VIGENTE).unwrap_err(),
        Error::Mmr
    );

    // 2. Prova MMR de uma entrada adulterada.
    let mut cat_prova_adulterada = catalog.clone();
    cat_prova_adulterada.entries[0].mmr_proof.siblings[0][0] ^= 0x01;
    assert_eq!(
        verify_catalog_offline(&cat_prova_adulterada, &anchor, REF_TIME_VIGENTE).unwrap_err(),
        Error::Mmr
    );

    // 3. Digest do perfil MMR adulterado.
    let mut cat_perfil_errado = catalog.clone();
    cat_perfil_errado.mmr_profile_digest[31] ^= 0x01;
    assert_eq!(
        verify_catalog_offline(&cat_perfil_errado, &anchor, REF_TIME_VIGENTE).unwrap_err(),
        Error::Binding
    );

    // 4. Âncora de confiança com raiz zerada.
    let mut anchor_zerada = anchor;
    anchor_zerada.expected_mmr_root = [0; 32];
    assert_eq!(
        verify_catalog_offline(&catalog, &anchor_zerada, REF_TIME_VIGENTE).unwrap_err(),
        Error::Binding
    );
}

#[test]
fn containment_gate_detecta_violacoes_fatos_ausentes_e_header_divergente() {
    let catalog = compile_catalog("VADE-MECUM-BR-RBB", 1, normas_base_br_rbb()).unwrap();
    let verified =
        verify_catalog_offline(&catalog, &ancora_confianca(&catalog), REF_TIME_VIGENTE).unwrap();
    let gate = ContainmentGate::new(
        verified
            .build_constitution_graph("BR-FED", "DELIBERACAO_PLENARIO")
            .unwrap(),
    );

    // Caso 1: Violação de quórum, dois turnos e conflito de interesses -> FAIL.
    let mut ato_violador = fatos_ato_conforme();
    ato_violador
        .facts
        .insert("conflito_interesses".to_string(), "PRESENTE".to_string());
    ato_violador.metrics.insert("votos_favoraveis".to_string(), 250);
    ato_violador
        .metrics
        .insert("intersticio_segundos".to_string(), 3_600);
    let relatorio_fail = gate.evaluate(&ato_violador);
    assert_eq!(relatorio_fail.verdict, PolicyVerdict::Fail);
    assert_eq!(relatorio_fail.violations.len(), 3);

    // Caso 2: Fato obrigatório ausente -> INDETERMINATE (nunca selo verde).
    let mut ato_incompleto = fatos_ato_conforme();
    ato_incompleto.facts.remove("publicacao_oficial");
    let relatorio_indet = gate.evaluate(&ato_incompleto);
    assert_eq!(relatorio_indet.verdict, PolicyVerdict::Indeterminate);
    assert!(relatorio_indet
        .missing_facts
        .contains(&"publicacao_oficial".to_string()));

    // Caso 3: Tipo de ato incompatível -> INDETERMINATE.
    let mut ato_desconhecido = fatos_ato_conforme();
    ato_desconhecido.act_type = "DECRETO_DESCONHECIDO".to_string();
    assert_eq!(
        gate.evaluate(&ato_desconhecido).verdict,
        PolicyVerdict::Indeterminate
    );

    // Caso 4: Header com policy_digest divergente -> Error::Binding.
    let mut wrong_digest = gate.policy_digest();
    wrong_digest[0] ^= 0xaa;
    let header_errado = header_fixture_com_policy(wrong_digest);
    assert_eq!(
        gate.evaluate_against_header(&fatos_ato_conforme(), &header_errado)
            .unwrap_err(),
        Error::Binding
    );
}

#[test]
fn compilacao_rejeita_duplicatas_vigencia_invertida_e_avaliador_desconhecido() {
    // 1. Duplicata de (norm_id, version).
    let mut dup = normas_base_br_rbb();
    dup.push(dup[0].clone());
    assert!(matches!(
        compile_catalog("VADE-MECUM-BR-RBB", 1, dup),
        Err(Error::Normative(_))
    ));

    // 2. Janela de vigência invertida (effective_until <= effective_from).
    let mut inv = normas_base_br_rbb();
    inv[0].effective_until = Some(inv[0].effective_from);
    assert!(matches!(
        compile_catalog("VADE-MECUM-BR-RBB", 1, inv),
        Err(Error::Normative(_))
    ));

    // 3. Versão de avaliador desconhecida (REQ-POL-02).
    let mut versao_errada = normas_base_br_rbb();
    versao_errada[0].policy_mapping.evaluator_version = EVALUATOR_VERSION + 99;
    assert!(matches!(
        compile_catalog("VADE-MECUM-BR-RBB", 1, versao_errada),
        Err(Error::Normative(_))
    ));
}
