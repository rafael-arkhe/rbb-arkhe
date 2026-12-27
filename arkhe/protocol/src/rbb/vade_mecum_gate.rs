//! Construção do `ConstitutionGraph` e motor de avaliação fail-closed do `ContainmentGate`.
//!
//! Mantém a superfície pública canônica em `arkhe_rbb_core::rbb::vade_mecum`,
//! isolando a avaliação determinística de conformidade regimental (REQ-POL-01 a REQ-POL-04).

use super::vade_mecum::{
    blake3_domain, validate_text, write_str, write_u16, write_u64, ActFacts, ConstitutionGraph,
    ContainmentGate, LegalNorm, PolicyEvaluationReport, PolicyRuleKind, PolicyVerdict,
    PolicyViolation, VerifiedVadeMecum, EVALUATOR_VERSION, LEGAL_DISCLAIMER_PT_BR, MAX_FIELD_LEN,
    POLICY_DIGEST_DOMAIN,
};
use super::{Error, Header};

impl VerifiedVadeMecum {
    /// Constrói um `ConstitutionGraph` determinístico para a jurisdição e tipo de ato informados.
    pub fn build_constitution_graph(
        &self,
        jurisdiction: &str,
        act_type: &str,
    ) -> Result<ConstitutionGraph, Error> {
        validate_text(jurisdiction, MAX_FIELD_LEN, "jurisdição consultada inválida")?;
        validate_text(act_type, MAX_FIELD_LEN, "tipo de ato consultado inválido")?;

        let applicable: Vec<LegalNorm> = self
            .norms
            .iter()
            .filter(|norm| {
                norm.jurisdiction == jurisdiction
                    && norm
                        .policy_mapping
                        .act_types
                        .iter()
                        .any(|t| t == act_type)
            })
            .cloned()
            .collect();

        if applicable.is_empty() {
            return Err(Error::Normative(
                "nenhuma norma aplicável para a jurisdição e tipo de ato",
            ));
        }

        let mut buf = Vec::new();
        write_u16(&mut buf, EVALUATOR_VERSION);
        buf.extend_from_slice(&self.policy_catalog_digest);
        write_str(&mut buf, jurisdiction);
        write_str(&mut buf, act_type);
        write_u64(&mut buf, applicable.len() as u64);
        for norm in &applicable {
            let norm_digest = norm.canonical_digest()?;
            buf.extend_from_slice(&norm_digest);
        }
        let policy_digest = blake3_domain(POLICY_DIGEST_DOMAIN, &buf);

        Ok(ConstitutionGraph {
            jurisdiction: jurisdiction.to_string(),
            act_type: act_type.to_string(),
            policy_catalog_digest: self.policy_catalog_digest,
            policy_digest,
            norms: applicable,
        })
    }
}

impl ConstitutionGraph {
    /// Retorna o digest determinístico da política (`Header::policy_digest`).
    pub fn policy_digest(&self) -> [u8; 32] {
        self.policy_digest
    }

    /// Retorna o digest do catálogo de origem (`Trust::policy_catalog_digest`).
    pub fn policy_catalog_digest(&self) -> [u8; 32] {
        self.policy_catalog_digest
    }

    /// Retorna a jurisdição vinculada ao grafo constitucional.
    pub fn jurisdiction(&self) -> &str {
        &self.jurisdiction
    }

    /// Retorna o tipo de ato vinculado ao grafo constitucional.
    pub fn act_type(&self) -> &str {
        &self.act_type
    }

    /// Retorna as normas verificadas que compõem este grafo constitucional.
    pub fn norms(&self) -> &[LegalNorm] {
        &self.norms
    }
}

fn push_unique(list: &mut Vec<String>, item: &str) {
    if !list.iter().any(|existing| existing == item) {
        list.push(item.to_string());
    }
}

impl ContainmentGate {
    /// Cria um `ContainmentGate` vinculado a um `ConstitutionGraph` verificado.
    pub fn new(graph: ConstitutionGraph) -> Self {
        Self { graph }
    }

    /// Retorna o digest da política aplicada por este portão.
    pub fn policy_digest(&self) -> [u8; 32] {
        self.graph.policy_digest
    }

    /// Retorna o digest do catálogo de origem aplicado por este portão.
    pub fn policy_catalog_digest(&self) -> [u8; 32] {
        self.graph.policy_catalog_digest
    }

    /// Avalia os fatos de um ato contra o `ConstitutionGraph` em modo fail-closed.
    pub fn evaluate(&self, act: &ActFacts) -> PolicyEvaluationReport {
        let evaluated_norms: Vec<(String, u64)> = self
            .graph
            .norms
            .iter()
            .map(|n| (n.norm_id.clone(), n.version))
            .collect();
        let mut violations = Vec::new();
        let mut missing_facts = Vec::new();

        if self.graph.norms.is_empty() {
            push_unique(&mut missing_facts, "politica:ausente");
            return PolicyEvaluationReport {
                verdict: PolicyVerdict::Indeterminate,
                policy_digest: self.graph.policy_digest,
                policy_catalog_digest: self.graph.policy_catalog_digest,
                evaluator_version: EVALUATOR_VERSION,
                evaluated_norms,
                violations,
                missing_facts,
                legal_disclaimer: LEGAL_DISCLAIMER_PT_BR,
            };
        }

        if act.jurisdiction != self.graph.jurisdiction {
            push_unique(&mut missing_facts, "escopo:jurisdicao_incompativel");
            return PolicyEvaluationReport {
                verdict: PolicyVerdict::Indeterminate,
                policy_digest: self.graph.policy_digest,
                policy_catalog_digest: self.graph.policy_catalog_digest,
                evaluator_version: EVALUATOR_VERSION,
                evaluated_norms,
                violations,
                missing_facts,
                legal_disclaimer: LEGAL_DISCLAIMER_PT_BR,
            };
        }

        if act.act_type != self.graph.act_type {
            push_unique(&mut missing_facts, "escopo:tipo_ato_incompativel");
            return PolicyEvaluationReport {
                verdict: PolicyVerdict::Indeterminate,
                policy_digest: self.graph.policy_digest,
                policy_catalog_digest: self.graph.policy_catalog_digest,
                evaluator_version: EVALUATOR_VERSION,
                evaluated_norms,
                violations,
                missing_facts,
                legal_disclaimer: LEGAL_DISCLAIMER_PT_BR,
            };
        }

        for norm in &self.graph.norms {
            for rule in &norm.policy_mapping.rules {
                if !rule.mandatory {
                    continue;
                }
                match &rule.kind {
                    PolicyRuleKind::RequireFact {
                        fact_key,
                        expected_value,
                    } => match act.facts.get(fact_key) {
                        None => push_unique(&mut missing_facts, fact_key),
                        Some(actual) if actual != expected_value => {
                            violations.push(PolicyViolation {
                                norm_id: norm.norm_id.clone(),
                                norm_version: norm.version,
                                rule_id: rule.rule_id.clone(),
                                reason: format!(
                                    "Fato '{}' diverge do exigido pela norma (esperado '{}', obtido '{}').",
                                    fact_key, expected_value, actual
                                ),
                            });
                        }
                        Some(_) => {}
                    },
                    PolicyRuleKind::ForbidFact {
                        fact_key,
                        forbidden_value,
                    } => match act.facts.get(fact_key) {
                        None => push_unique(&mut missing_facts, fact_key),
                        Some(actual) if actual == forbidden_value => {
                            violations.push(PolicyViolation {
                                norm_id: norm.norm_id.clone(),
                                norm_version: norm.version,
                                rule_id: rule.rule_id.clone(),
                                reason: format!(
                                    "Fato '{}' apresentou valor vedado '{}' pela norma.",
                                    fact_key, forbidden_value
                                ),
                            });
                        }
                        Some(_) => {}
                    },
                    PolicyRuleKind::RequireMinimumQuorum {
                        metric_key,
                        minimum,
                    } => match act.metrics.get(metric_key) {
                        None => push_unique(&mut missing_facts, metric_key),
                        Some(actual) if actual < minimum => {
                            violations.push(PolicyViolation {
                                norm_id: norm.norm_id.clone(),
                                norm_version: norm.version,
                                rule_id: rule.rule_id.clone(),
                                reason: format!(
                                    "Métrica '{}' abaixo do quórum mínimo normativo (mínimo {}, obtido {}).",
                                    metric_key, minimum, actual
                                ),
                            });
                        }
                        Some(_) => {}
                    },
                    PolicyRuleKind::RequireApprovalRounds {
                        rounds_key,
                        minimum_rounds,
                        interval_key,
                        min_interval_seconds,
                    } => {
                        match act.metrics.get(rounds_key) {
                            None => push_unique(&mut missing_facts, rounds_key),
                            Some(actual_rounds) if actual_rounds < minimum_rounds => {
                                violations.push(PolicyViolation {
                                    norm_id: norm.norm_id.clone(),
                                    norm_version: norm.version,
                                    rule_id: rule.rule_id.clone(),
                                    reason: format!(
                                        "Turnos aprovados '{}' abaixo do mínimo normativo (mínimo {}, obtido {}).",
                                        rounds_key, minimum_rounds, actual_rounds
                                    ),
                                });
                            }
                            Some(_) => {}
                        }
                        match act.metrics.get(interval_key) {
                            None => push_unique(&mut missing_facts, interval_key),
                            Some(actual_interval) if actual_interval < min_interval_seconds => {
                                violations.push(PolicyViolation {
                                    norm_id: norm.norm_id.clone(),
                                    norm_version: norm.version,
                                    rule_id: rule.rule_id.clone(),
                                    reason: format!(
                                        "Interstício '{}' abaixo do mínimo normativo (mínimo {}s, obtido {}s).",
                                        interval_key, min_interval_seconds, actual_interval
                                    ),
                                });
                            }
                            Some(_) => {}
                        }
                    }
                }
            }
        }

        let verdict = if !violations.is_empty() {
            PolicyVerdict::Fail
        } else if !missing_facts.is_empty() {
            PolicyVerdict::Indeterminate
        } else {
            PolicyVerdict::Pass
        };

        PolicyEvaluationReport {
            verdict,
            policy_digest: self.graph.policy_digest,
            policy_catalog_digest: self.graph.policy_catalog_digest,
            evaluator_version: EVALUATOR_VERSION,
            evaluated_norms,
            violations,
            missing_facts,
            legal_disclaimer: LEGAL_DISCLAIMER_PT_BR,
        }
    }

    /// Valida o vínculo criptográfico com `Header::policy_digest` antes de avaliar o ato.
    pub fn evaluate_against_header(
        &self,
        act: &ActFacts,
        header: &Header,
    ) -> Result<PolicyEvaluationReport, Error> {
        header.validate()?;
        if header.policy_digest != self.graph.policy_digest {
            return Err(Error::Binding);
        }
        Ok(self.evaluate(act))
    }
}
