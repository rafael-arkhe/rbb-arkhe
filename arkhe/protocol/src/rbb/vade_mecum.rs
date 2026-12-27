//! Vade Mecum Jurídico-Normativo verificável do Arkhe-RBB.
//!
//! Define o catálogo versionado de normas, leis e regimentos com metadados de
//! autoridade, jurisdição e janela de vigência, comprometimento criptográfico
//! determinístico (SHA-256 canônico + BLAKE3 + MMR v3), verificação 100% offline
//! fail-closed e alimentação de políticas para `ConstitutionGraph` e
//! `ContainmentGate` (REQ-POL-01 a REQ-POL-04).

use super::{mmr, Error, Header};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// Versão canônica do esquema do catálogo do Vade Mecum Jurídico-Normativo.
pub const VADE_MECUM_SCHEMA_VERSION: u16 = 1;

/// Versão canônica do avaliador de políticas do `ContainmentGate`.
pub const EVALUATOR_VERSION: u16 = 1;

/// Limite máximo de normas por catálogo (alinhado ao limite de `mmr::prove`).
pub const MAX_NORMS_PER_CATALOG: usize = 4096;

/// Limite máximo de cláusulas por norma.
pub const MAX_CLAUSES_PER_NORM: usize = 256;

/// Limite máximo de regras de política por norma.
pub const MAX_RULES_PER_NORM: usize = 64;

/// Limite máximo de caracteres para campos de metadados e identificadores.
pub const MAX_FIELD_LEN: usize = 256;

/// Limite máximo de caracteres por cláusula canônica.
pub const MAX_CLAUSE_TEXT_LEN: usize = 4096;

/// Aviso legal obrigatório nos relatórios de avaliação (REQ-POL-04).
pub const LEGAL_DISCLAIMER_PT_BR: &str =
    "Resultado técnico de conformidade regimental; não substitui decisão jurídica.";

/// Domínio criptográfico para digest SHA-256 do texto canônico de cláusulas.
const CANONICAL_TEXT_DOMAIN: &[u8] = b"AKG:VADE_MECUM:TEXT:v1\0";

/// Domínio criptográfico para digest canônico de uma norma.
pub const NORM_DIGEST_DOMAIN: &[u8] = b"AKG:VADE_MECUM:NORM:v1\0";

/// Domínio criptográfico para digest agregado do catálogo (`policy_catalog_digest`).
pub const CATALOG_DIGEST_DOMAIN: &[u8] = b"AKG:VADE_MECUM:CATALOG:v1\0";

/// Domínio criptográfico para digest de política do `ConstitutionGraph` (`policy_digest`).
pub const POLICY_DIGEST_DOMAIN: &[u8] = b"AKG:CONSTITUTION_GRAPH:POLICY:v1\0";

/// Âmbito federativo ou institucional da norma jurídica.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum JurisdictionScope {
    Federal,
    Estadual,
    Municipal,
    Distrital,
    Institucional,
}

impl JurisdictionScope {
    fn tag(self) -> u8 {
        match self {
            Self::Federal => 1,
            Self::Estadual => 2,
            Self::Municipal => 3,
            Self::Distrital => 4,
            Self::Institucional => 5,
        }
    }
}

/// Cláusula canônica de uma norma, lei ou regimento.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NormClause {
    /// Identificador estável da cláusula (ex.: `"art-37-caput"`).
    pub clause_id: String,
    /// Texto canônico da cláusula em UTF-8.
    pub text: String,
}

/// Tipo fechado de regra regimental avaliável de forma determinística pelo `ContainmentGate`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "SCREAMING_SNAKE_CASE", deny_unknown_fields)]
pub enum PolicyRuleKind {
    /// Exige que um fato autenticado esteja presente com valor exatamente igual ao esperado.
    RequireFact {
        fact_key: String,
        expected_value: String,
    },
    /// Veda a ocorrência de um valor proibido para um fato autenticado (ex.: conflito de interesses).
    ForbidFact {
        fact_key: String,
        forbidden_value: String,
    },
    /// Exige quórum mínimo derivado exclusivamente da norma autenticada (REQ-POL-02).
    RequireMinimumQuorum { metric_key: String, minimum: u64 },
    /// Exige múltiplos turnos de deliberação com intervalo mínimo entre turnos (REQ-POL-03).
    RequireApprovalRounds {
        rounds_key: String,
        minimum_rounds: u64,
        interval_key: String,
        min_interval_seconds: u64,
    },
}

/// Regra normativa ordenada dentro de um mapeamento de política.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PolicyRule {
    /// Identificador único da regra dentro da norma.
    pub rule_id: String,
    /// Descrição operacional da regra em português do Brasil (`pt-BR`).
    pub description: String,
    /// Indica se a regra é obrigatória para aprovação do ato.
    pub mandatory: bool,
    /// Definição estruturada e determinística da regra.
    pub kind: PolicyRuleKind,
}

/// Mapeamento de política associado a uma norma para consumo por `ConstitutionGraph` e `ContainmentGate`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PolicyMapping {
    /// Identificador estável da política derivada da norma.
    pub policy_id: String,
    /// Tipos de ato aos quais esta política se aplica.
    pub act_types: Vec<String>,
    /// Versão esperada do avaliador (deve coincidir com `EVALUATOR_VERSION`).
    pub evaluator_version: u16,
    /// Regras ordenadas de forma determinística.
    pub rules: Vec<PolicyRule>,
}

/// Norma, lei ou regimento versionado do Vade Mecum Jurídico-Normativo.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LegalNorm {
    /// Identificador estável da norma (ex.: `"BR-CF-1988"`, `"BR-LEI-13709-2018"`).
    pub norm_id: String,
    /// Título oficial da norma em português do Brasil (`pt-BR`).
    pub title: String,
    /// Autoridade emissora da norma (ex.: `"CONGRESSO-NACIONAL"`).
    pub authority: String,
    /// Jurisdição aplicável (ex.: `"BR-FED"`, `"BR-RBB"`).
    pub jurisdiction: String,
    /// Âmbito federativo ou institucional.
    pub scope: JurisdictionScope,
    /// Versão monotônica da norma (>= 1).
    pub version: u64,
    /// Identificador textual da revisão ou emenda.
    pub revision: String,
    /// Início da janela de vigência (timestamp UNIX em segundos, inclusivo, > 0).
    pub effective_from: u64,
    /// Término opcional da janela de vigência (timestamp UNIX em segundos, exclusivo).
    pub effective_until: Option<u64>,
    /// Cláusulas canônicas da norma.
    pub clauses: Vec<NormClause>,
    /// Digest SHA-256 do texto/cláusulas canônicas.
    pub canonical_text_sha256: [u8; 32],
    /// Mapeamento de política para consumo por `ConstitutionGraph` e `ContainmentGate`.
    pub policy_mapping: PolicyMapping,
}

/// Entrada comprometida de uma norma dentro do catálogo com prova de inclusão MMR.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NormEntry {
    /// Índice da folha na árvore MMR do catálogo.
    pub leaf_index: u64,
    /// Digest canônico determinístico da norma comprometido na folha MMR.
    pub norm_digest: [u8; 32],
    /// Prova de inclusão MMR v3 vinculada à `mmr_root` do catálogo.
    pub mmr_proof: mmr::Proof,
    /// Norma jurídica versionada.
    pub norm: LegalNorm,
}

/// Catálogo versionado e criptograficamente comprometido do Vade Mecum Jurídico-Normativo.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VadeMecumCatalog {
    /// Versão do esquema do catálogo.
    pub schema_version: u16,
    /// Identificador estável do catálogo normativo.
    pub catalog_id: String,
    /// Versão monotônica do catálogo (>= 1).
    pub catalog_version: u64,
    /// Digest do perfil MMR utilizado (deve ser `mmr::profile_digest()`).
    pub mmr_profile_digest: [u8; 32],
    /// Raiz MMR v3 sobre todos os digests canônicos das normas ordenadas.
    pub mmr_root: [u8; 32],
    /// Digest agregado do catálogo compatível com `Trust::policy_catalog_digest`.
    pub policy_catalog_digest: [u8; 32],
    /// Entradas canonicamente ordenadas por `(norm_id, version)`.
    pub entries: Vec<NormEntry>,
}

/// Âncora de confiança externa fornecida pelo verificador offline (nunca pelo catálogo não confiável).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CatalogTrustAnchor {
    /// Identificador esperado do catálogo.
    pub expected_catalog_id: String,
    /// Raiz MMR esperada e previamente autenticada.
    pub expected_mmr_root: [u8; 32],
    /// Digest agregado do catálogo esperado (`policy_catalog_digest`).
    pub expected_policy_catalog_digest: [u8; 32],
    /// Digest do perfil MMR esperado (`mmr::profile_digest()`).
    pub expected_mmr_profile_digest: [u8; 32],
    /// Conjunto fechado de autoridades emissoras aceitas.
    pub allowed_authorities: BTreeSet<String>,
    /// Conjunto fechado de jurisdições aceitas.
    pub allowed_jurisdictions: BTreeSet<String>,
}

/// Catálogo verificado offline com sucesso; único insumo aceito para construir `ConstitutionGraph`.
#[derive(Debug, Clone)]
pub struct VerifiedVadeMecum {
    catalog_id: String,
    catalog_version: u64,
    mmr_root: [u8; 32],
    pub(super) policy_catalog_digest: [u8; 32],
    reference_time: u64,
    pub(super) norms: Vec<LegalNorm>,
}

/// Veredito determinístico de avaliação regimental (REQ-POL-04).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PolicyVerdict {
    Pass,
    Fail,
    Indeterminate,
}

/// Violação tipada identificada durante avaliação pelo `ContainmentGate`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PolicyViolation {
    pub norm_id: String,
    pub norm_version: u64,
    pub rule_id: String,
    pub reason: String,
}

/// Fatos e métricas estruturadas de um ato submetido ao `ContainmentGate`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ActFacts {
    pub act_id: String,
    pub act_type: String,
    pub jurisdiction: String,
    pub facts: BTreeMap<String, String>,
    pub metrics: BTreeMap<String, u64>,
}

/// Relatório determinístico de avaliação de conformidade regimental (REQ-POL-04).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PolicyEvaluationReport {
    pub verdict: PolicyVerdict,
    pub policy_digest: [u8; 32],
    pub policy_catalog_digest: [u8; 32],
    pub evaluator_version: u16,
    pub evaluated_norms: Vec<(String, u64)>,
    pub violations: Vec<PolicyViolation>,
    pub missing_facts: Vec<String>,
    pub legal_disclaimer: &'static str,
}

/// Grafo constitucional determinístico derivado exclusivamente de um `VerifiedVadeMecum`.
#[derive(Debug, Clone)]
pub struct ConstitutionGraph {
    pub(super) jurisdiction: String,
    pub(super) act_type: String,
    pub(super) policy_catalog_digest: [u8; 32],
    pub(super) policy_digest: [u8; 32],
    pub(super) norms: Vec<LegalNorm>,
}

/// Portão de contenção normativa (`ContainmentGate`) que avalia atos contra um `ConstitutionGraph`.
#[derive(Debug, Clone)]
pub struct ContainmentGate {
    pub(super) graph: ConstitutionGraph,
}

/// Calcula o digest SHA-256 (FIPS 180-4) de forma determinística e sem dependências externas.
pub fn sha256(data: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];

    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for block in padded.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for (i, word) in block.as_chunks::<4>().0.iter().enumerate() {
            w[i] = u32::from_be_bytes(*word);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..(i + 1) * 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

pub(super) fn validate_text(
    value: &str,
    max_len: usize,
    label: &'static str,
) -> Result<(), Error> {
    if value.len() > max_len {
        return Err(Error::ResourceLimit);
    }
    if value.trim().is_empty() || value.chars().any(char::is_control) {
        return Err(Error::Normative(label));
    }
    Ok(())
}

pub(super) fn write_u16(out: &mut Vec<u8>, value: u16) {
    out.extend_from_slice(&value.to_be_bytes());
}

pub(super) fn write_u64(out: &mut Vec<u8>, value: u64) {
    out.extend_from_slice(&value.to_be_bytes());
}

pub(super) fn write_str(out: &mut Vec<u8>, value: &str) {
    write_u64(out, value.len() as u64);
    out.extend_from_slice(value.as_bytes());
}

pub(super) fn blake3_domain(domain: &[u8], payload: &[u8]) -> [u8; 32] {
    let mut hasher = blake3::Hasher::new();
    hasher.update(domain);
    hasher.update(payload);
    *hasher.finalize().as_bytes()
}

fn compute_policy_catalog_digest(
    catalog_id: &str,
    catalog_version: u64,
    mmr_profile_digest: &[u8; 32],
    mmr_root: &[u8; 32],
    norm_count: u64,
) -> [u8; 32] {
    let mut out = Vec::new();
    write_u16(&mut out, VADE_MECUM_SCHEMA_VERSION);
    write_str(&mut out, catalog_id);
    write_u64(&mut out, catalog_version);
    out.extend_from_slice(mmr_profile_digest);
    out.extend_from_slice(mmr_root);
    write_u64(&mut out, norm_count);
    blake3_domain(CATALOG_DIGEST_DOMAIN, &out)
}

impl LegalNorm {
    /// Recalcula o digest SHA-256 canônico das cláusulas da norma.
    pub fn compute_canonical_text_sha256(&self) -> Result<[u8; 32], Error> {
        if self.clauses.is_empty() {
            return Err(Error::Normative("norma sem cláusulas canônicas"));
        }
        if self.clauses.len() > MAX_CLAUSES_PER_NORM {
            return Err(Error::ResourceLimit);
        }
        let mut seen = BTreeSet::new();
        let mut buf = Vec::new();
        buf.extend_from_slice(CANONICAL_TEXT_DOMAIN);
        write_u64(&mut buf, self.clauses.len() as u64);
        for clause in &self.clauses {
            validate_text(&clause.clause_id, MAX_FIELD_LEN, "identificador de cláusula inválido")?;
            validate_text(&clause.text, MAX_CLAUSE_TEXT_LEN, "texto de cláusula inválido")?;
            if !seen.insert(clause.clause_id.as_str()) {
                return Err(Error::Normative("identificador de cláusula duplicado"));
            }
            write_str(&mut buf, &clause.clause_id);
            write_str(&mut buf, &clause.text);
        }
        Ok(sha256(&buf))
    }

    /// Valida invariantes estruturais, limites de recurso, janela de vigência e digest SHA-256.
    pub fn validate(&self) -> Result<(), Error> {
        validate_text(&self.norm_id, MAX_FIELD_LEN, "identificador de norma inválido")?;
        validate_text(&self.title, MAX_FIELD_LEN, "título de norma inválido")?;
        validate_text(&self.authority, MAX_FIELD_LEN, "autoridade emissora inválida")?;
        validate_text(&self.jurisdiction, MAX_FIELD_LEN, "jurisdição inválida")?;
        validate_text(&self.revision, MAX_FIELD_LEN, "revisão de norma inválida")?;

        if self.version == 0 {
            return Err(Error::Normative("versão da norma deve ser maior que zero"));
        }
        if self.effective_from == 0 {
            return Err(Error::Normative("início de vigência deve ser maior que zero"));
        }
        if let Some(until) = self.effective_until {
            if until <= self.effective_from {
                return Err(Error::Normative("janela de vigência invertida ou vazia"));
            }
        }

        let recomputed_sha = self.compute_canonical_text_sha256()?;
        if recomputed_sha != self.canonical_text_sha256 {
            return Err(Error::CanonicalTextDigestMismatch);
        }

        let pm = &self.policy_mapping;
        validate_text(&pm.policy_id, MAX_FIELD_LEN, "identificador de política inválido")?;
        if pm.evaluator_version != EVALUATOR_VERSION {
            return Err(Error::Normative("versão do avaliador de políticas desconhecida"));
        }
        if pm.act_types.is_empty() {
            return Err(Error::Normative("mapeamento de política sem tipos de ato"));
        }
        if pm.act_types.len() > MAX_RULES_PER_NORM || pm.rules.len() > MAX_RULES_PER_NORM {
            return Err(Error::ResourceLimit);
        }
        let mut seen_acts = BTreeSet::new();
        for act_type in &pm.act_types {
            validate_text(act_type, MAX_FIELD_LEN, "tipo de ato inválido")?;
            if !seen_acts.insert(act_type.as_str()) {
                return Err(Error::Normative("tipo de ato duplicado no mapeamento"));
            }
        }
        if pm.rules.is_empty() {
            return Err(Error::Normative("mapeamento de política sem regras"));
        }
        let mut seen_rules = BTreeSet::new();
        for rule in &pm.rules {
            validate_text(&rule.rule_id, MAX_FIELD_LEN, "identificador de regra inválido")?;
            validate_text(&rule.description, MAX_FIELD_LEN, "descrição de regra inválida")?;
            if !seen_rules.insert(rule.rule_id.as_str()) {
                return Err(Error::Normative("identificador de regra duplicado"));
            }
            match &rule.kind {
                PolicyRuleKind::RequireFact {
                    fact_key,
                    expected_value,
                } => {
                    validate_text(fact_key, MAX_FIELD_LEN, "chave de fato obrigatória inválida")?;
                    validate_text(expected_value, MAX_FIELD_LEN, "valor esperado de fato inválido")?;
                }
                PolicyRuleKind::ForbidFact {
                    fact_key,
                    forbidden_value,
                } => {
                    validate_text(fact_key, MAX_FIELD_LEN, "chave de fato proibida inválida")?;
                    validate_text(forbidden_value, MAX_FIELD_LEN, "valor proibido de fato inválido")?;
                }
                PolicyRuleKind::RequireMinimumQuorum {
                    metric_key,
                    minimum,
                } => {
                    validate_text(metric_key, MAX_FIELD_LEN, "chave de métrica de quórum inválida")?;
                    if *minimum == 0 {
                        return Err(Error::Normative("quórum mínimo deve ser maior que zero"));
                    }
                }
                PolicyRuleKind::RequireApprovalRounds {
                    rounds_key,
                    minimum_rounds,
                    interval_key,
                    min_interval_seconds: _,
                } => {
                    validate_text(rounds_key, MAX_FIELD_LEN, "chave de turnos inválida")?;
                    validate_text(interval_key, MAX_FIELD_LEN, "chave de interstício inválida")?;
                    if *minimum_rounds == 0 {
                        return Err(Error::Normative("número mínimo de turnos deve ser maior que zero"));
                    }
                }
            }
        }

        Ok(())
    }

    /// Indica se a norma está vigente no instante `reference_time` (`[effective_from, effective_until)`).
    pub fn is_effective_at(&self, reference_time: u64) -> bool {
        reference_time >= self.effective_from
            && self
                .effective_until
                .is_none_or(|until| reference_time < until)
    }

    /// Calcula o digest canônico determinístico da norma (BLAKE3 com separação de domínio).
    pub fn canonical_digest(&self) -> Result<[u8; 32], Error> {
        self.validate()?;
        let mut out = Vec::new();
        write_str(&mut out, &self.norm_id);
        write_str(&mut out, &self.title);
        write_str(&mut out, &self.authority);
        write_str(&mut out, &self.jurisdiction);
        out.push(self.scope.tag());
        write_u64(&mut out, self.version);
        write_str(&mut out, &self.revision);
        write_u64(&mut out, self.effective_from);
        match self.effective_until {
            Some(until) => {
                out.push(1);
                write_u64(&mut out, until);
            }
            None => out.push(0),
        }
        out.extend_from_slice(&self.canonical_text_sha256);

        let pm = &self.policy_mapping;
        write_str(&mut out, &pm.policy_id);
        write_u16(&mut out, pm.evaluator_version);

        let sorted_acts: BTreeSet<&str> = pm.act_types.iter().map(String::as_str).collect();
        write_u64(&mut out, sorted_acts.len() as u64);
        for act_type in sorted_acts {
            write_str(&mut out, act_type);
        }

        write_u64(&mut out, pm.rules.len() as u64);
        for rule in &pm.rules {
            write_str(&mut out, &rule.rule_id);
            write_str(&mut out, &rule.description);
            out.push(u8::from(rule.mandatory));
            match &rule.kind {
                PolicyRuleKind::RequireFact {
                    fact_key,
                    expected_value,
                } => {
                    out.push(1);
                    write_str(&mut out, fact_key);
                    write_str(&mut out, expected_value);
                }
                PolicyRuleKind::ForbidFact {
                    fact_key,
                    forbidden_value,
                } => {
                    out.push(2);
                    write_str(&mut out, fact_key);
                    write_str(&mut out, forbidden_value);
                }
                PolicyRuleKind::RequireMinimumQuorum {
                    metric_key,
                    minimum,
                } => {
                    out.push(3);
                    write_str(&mut out, metric_key);
                    write_u64(&mut out, *minimum);
                }
                PolicyRuleKind::RequireApprovalRounds {
                    rounds_key,
                    minimum_rounds,
                    interval_key,
                    min_interval_seconds,
                } => {
                    out.push(4);
                    write_str(&mut out, rounds_key);
                    write_u64(&mut out, *minimum_rounds);
                    write_str(&mut out, interval_key);
                    write_u64(&mut out, *min_interval_seconds);
                }
            }
        }

        Ok(blake3_domain(NORM_DIGEST_DOMAIN, &out))
    }
}

impl CatalogTrustAnchor {
    /// Valida invariantes mínimos da âncora de confiança externa (fail-closed).
    pub fn validate(&self) -> Result<(), Error> {
        validate_text(
            &self.expected_catalog_id,
            MAX_FIELD_LEN,
            "identificador esperado do catálogo inválido",
        )
        .map_err(|_| Error::Binding)?;

        if self.expected_mmr_root == [0; 32]
            || self.expected_policy_catalog_digest == [0; 32]
            || self.expected_mmr_profile_digest == [0; 32]
            || self.expected_mmr_profile_digest != mmr::profile_digest()
            || self.allowed_authorities.is_empty()
            || self.allowed_jurisdictions.is_empty()
        {
            return Err(Error::Binding);
        }

        for authority in &self.allowed_authorities {
            validate_text(authority, MAX_FIELD_LEN, "autoridade confiável inválida")
                .map_err(|_| Error::Binding)?;
        }
        for jurisdiction in &self.allowed_jurisdictions {
            validate_text(jurisdiction, MAX_FIELD_LEN, "jurisdição confiável inválida")
                .map_err(|_| Error::Binding)?;
        }

        Ok(())
    }
}

/// Compila normas versionadas em um `VadeMecumCatalog` ordenado canonicamente e comprometido via MMR v3.
pub fn compile_catalog(
    catalog_id: impl Into<String>,
    catalog_version: u64,
    mut norms: Vec<LegalNorm>,
) -> Result<VadeMecumCatalog, Error> {
    let catalog_id = catalog_id.into();
    validate_text(&catalog_id, MAX_FIELD_LEN, "identificador do catálogo inválido")?;
    if catalog_version == 0 {
        return Err(Error::Normative("versão do catálogo deve ser maior que zero"));
    }
    if norms.is_empty() {
        return Err(Error::Normative("catálogo normativo não pode ser vazio"));
    }
    if norms.len() > MAX_NORMS_PER_CATALOG {
        return Err(Error::ResourceLimit);
    }

    for norm in &norms {
        norm.validate()?;
    }

    norms.sort_by(|a, b| a.norm_id.cmp(&b.norm_id).then(a.version.cmp(&b.version)));
    for pair in norms.windows(2) {
        if pair[0].norm_id == pair[1].norm_id && pair[0].version == pair[1].version {
            return Err(Error::Normative("norma duplicada para mesmo identificador e versão"));
        }
    }

    let mut digests = Vec::with_capacity(norms.len());
    let mut frontier = mmr::Frontier::default();
    for norm in &norms {
        let digest = norm.canonical_digest()?;
        frontier.append(&digest)?;
        digests.push(digest);
    }

    let mmr_root = frontier.root()?;
    let mmr_profile_digest = mmr::profile_digest();
    let policy_catalog_digest = compute_policy_catalog_digest(
        &catalog_id,
        catalog_version,
        &mmr_profile_digest,
        &mmr_root,
        norms.len() as u64,
    );

    let mut entries = Vec::with_capacity(norms.len());
    for (idx, (norm, norm_digest)) in norms.into_iter().zip(digests.iter().copied()).enumerate() {
        let mmr_proof = mmr::prove(&digests, idx)?;
        entries.push(NormEntry {
            leaf_index: idx as u64,
            norm_digest,
            mmr_proof,
            norm,
        });
    }

    Ok(VadeMecumCatalog {
        schema_version: VADE_MECUM_SCHEMA_VERSION,
        catalog_id,
        catalog_version,
        mmr_profile_digest,
        mmr_root,
        policy_catalog_digest,
        entries,
    })
}

/// Verifica um `VadeMecumCatalog` 100% offline em modo fail-closed contra uma `CatalogTrustAnchor`.
pub fn verify_catalog_offline(
    catalog: &VadeMecumCatalog,
    anchor: &CatalogTrustAnchor,
    reference_time: u64,
) -> Result<VerifiedVadeMecum, Error> {
    anchor.validate()?;
    if reference_time == 0 {
        return Err(Error::Time);
    }
    if catalog.schema_version != VADE_MECUM_SCHEMA_VERSION {
        return Err(Error::Normative("versão de esquema do catálogo não suportada"));
    }
    if catalog.catalog_version == 0 {
        return Err(Error::Normative("versão do catálogo deve ser maior que zero"));
    }
    if catalog.catalog_id != anchor.expected_catalog_id
        || catalog.mmr_profile_digest != anchor.expected_mmr_profile_digest
    {
        return Err(Error::Binding);
    }
    if catalog.entries.is_empty() {
        return Err(Error::Normative("catálogo normativo sem entradas"));
    }
    if catalog.entries.len() > MAX_NORMS_PER_CATALOG {
        return Err(Error::ResourceLimit);
    }

    let total_count = catalog.entries.len() as u64;
    let mut frontier = mmr::Frontier::default();
    let mut verified_norms = Vec::with_capacity(catalog.entries.len());
    let mut prev_key: Option<(&str, u64)> = None;

    for (idx, entry) in catalog.entries.iter().enumerate() {
        if entry.leaf_index != idx as u64 {
            return Err(Error::Mmr);
        }

        // Valida estrutura, limites e SHA-256 canônico da norma antes de qualquer uso.
        entry.norm.validate()?;

        let current_key = (entry.norm.norm_id.as_str(), entry.norm.version);
        if let Some(prev) = prev_key {
            if prev >= current_key {
                return Err(Error::Normative("entradas do catálogo fora da ordem canônica ou duplicadas"));
            }
        }
        prev_key = Some(current_key);

        if !anchor.allowed_authorities.contains(&entry.norm.authority)
            || !anchor.allowed_jurisdictions.contains(&entry.norm.jurisdiction)
        {
            return Err(Error::UntrustedAuthorityOrJurisdiction);
        }

        if !entry.norm.is_effective_at(reference_time) {
            return Err(Error::ExpiredOrInactiveNorm);
        }

        let recomputed_digest = entry.norm.canonical_digest()?;
        if recomputed_digest != entry.norm_digest {
            return Err(Error::Mmr);
        }

        mmr::verify(&recomputed_digest, &entry.mmr_proof, total_count, &catalog.mmr_root)?;
        frontier.append(&recomputed_digest)?;
        verified_norms.push(entry.norm.clone());
    }

    let recomputed_root = frontier.root()?;
    if recomputed_root != catalog.mmr_root || recomputed_root != anchor.expected_mmr_root {
        return Err(Error::Mmr);
    }

    let recomputed_catalog_digest = compute_policy_catalog_digest(
        &catalog.catalog_id,
        catalog.catalog_version,
        &catalog.mmr_profile_digest,
        &recomputed_root,
        total_count,
    );
    if recomputed_catalog_digest != catalog.policy_catalog_digest
        || recomputed_catalog_digest != anchor.expected_policy_catalog_digest
    {
        return Err(Error::Binding);
    }

    Ok(VerifiedVadeMecum {
        catalog_id: catalog.catalog_id.clone(),
        catalog_version: catalog.catalog_version,
        mmr_root: recomputed_root,
        policy_catalog_digest: recomputed_catalog_digest,
        reference_time,
        norms: verified_norms,
    })
}

impl VerifiedVadeMecum {
    /// Retorna o identificador estável do catálogo verificado.
    pub fn catalog_id(&self) -> &str {
        &self.catalog_id
    }

    /// Retorna a versão do catálogo verificado.
    pub fn catalog_version(&self) -> u64 {
        self.catalog_version
    }

    /// Retorna a raiz MMR verificada do catálogo.
    pub fn mmr_root(&self) -> [u8; 32] {
        self.mmr_root
    }

    /// Retorna o `policy_catalog_digest` verificado, compatível com `Trust::policy_catalog_digest`.
    pub fn policy_catalog_digest(&self) -> [u8; 32] {
        self.policy_catalog_digest
    }

    /// Retorna o timestamp de referência usado na verificação de vigência.
    pub fn reference_time(&self) -> u64 {
        self.reference_time
    }

    /// Retorna todas as normas verificadas e vigentes no catálogo.
    pub fn active_norms(&self) -> &[LegalNorm] {
        &self.norms
    }

    /// Localiza a norma verificada pelo identificador estável.
    pub fn find_norm(&self, norm_id: &str) -> Option<&LegalNorm> {
        self.norms.iter().find(|n| n.norm_id == norm_id)
    }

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
