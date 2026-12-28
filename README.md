# Arkhe-RBB

**Camada experimental de evidências verificáveis para aplicações públicas sobre a Rede Blockchain Brasil (RBB).**

![Protocolo](https://img.shields.io/badge/Protocolo-arkhe--evidence%2F3_(rev._2)-1f6feb)
![Estado](https://img.shields.io/badge/Estado-Prot%C3%B3tipo_experimental_local-d97706)
![Rust](https://img.shields.io/badge/Rust-1.96.0-ea580c)
![Solidity](https://img.shields.io/badge/Solidity-0.8.30-363636)
![Node.js](https://img.shields.io/badge/Node.js-22_%7C_npm_10.9.9-2e7d32)
![Licença](https://img.shields.io/badge/Licen%C3%A7a-GPL--3.0_(RBB)_%7C_Apache--2.0_(arkhe%2F)-0969da)

> **Transparência sobre o estado atual:** este repositório é um *fork* de [RBBNet/rbb](https://github.com/RBBNet/rbb) que reúne uma proposta arquitetural e um núcleo experimental executável em [`arkhe/`](arkhe/README.md). O protocolo de evidências, a verificação criptográfica offline, o acumulador MMR, o contrato de ancoragem em EVM local e o piloto sintético de custódia possuem implementação e testes locais. Integrações reais com SAPL, Fabric e a rede RBB, registro institucional governado, HSM/KMS e rede operacional de testemunhas **ainda não estão implantados**. A publicação deste *fork* **não representa aprovação, parceria formal ou homologação pela governança da RBB**. A apresentação institucional original da RBB foi preservada em [README-RBB.md](README-RBB.md).

## Navegação rápida

- [O que é o Arkhe-RBB? (Explicação simples)](#o-que-é-o-arkhe-rbb-explicação-simples)
- [Como o Arkhe se relaciona com a RBB](#como-o-arkhe-se-relaciona-com-a-rbb)
- [Casos de uso previstos nos três poderes](#casos-de-uso-previstos-nos-três-poderes)
- [Arquitetura, protocolo e módulos do repositório](#arquitetura-protocolo-e-módulos-do-repositório)
- [Modelo de confiança e limites epistêmicos](#modelo-de-confiança-e-limites-epistêmicos)
- [Estado real da implementação](#estado-real-da-implementação)
- [Como executar e validar localmente](#como-executar-e-validar-localmente)
- [Governança, privacidade e próximos marcos](#governança-privacidade-e-próximos-marcos)
- [Mapa da documentação e licenças](#mapa-da-documentação-e-licenças)

---

## O que é o Arkhe-RBB? (Explicação simples)

Quando um órgão público publica uma ata, uma votação ou um documento em um site, quem lê precisa confiar apenas na página exibida naquele momento. Se o arquivo for alterado depois, se sistemas diferentes registrarem versões incompatíveis ou se surgir dúvida sobre quem emitiu o ato, nem sempre é simples conferir o histórico de forma independente.

O **Arkhe-RBB** propõe funcionar como um **recibo digital à prova de adulteração** para atos produzidos por sistemas públicos, usando a **Rede Blockchain Brasil (RBB)** como ponto de ancoragem. A ideia é permitir que outro órgão, um auditor ou qualquer cidadão confira um pacote de evidências de forma padronizada — mesmo offline — sabendo exatamente o que foi verificado e o que não foi.

### Qual problema ele resolve?

O projeto organiza cada evidência para responder de forma verificável a cinco perguntas concretas:

1. **Conteúdo:** exatamente quais bytes representam o ato ou evento registrado?
2. **Autoria das chaves:** quais chaves criptográficas assinaram a evidência e a qual órgão estavam vinculadas?
3. **Ordem:** em qual sequência ordenada de registros esse ato foi incluído?
4. **Ancoragem:** qual resumo (*checkpoint*) selou esse lote e onde ele foi registrado?
5. **Escopo e limites:** qual política foi considerada e quais pontos permaneceram sem verificação?

### Por que isso importa — e qual é o limite?

Com um formato comum de recibo, a auditoria deixa de depender apenas de consultas manuais a portais isolados. Ao mesmo tempo, o Arkhe adota **transparência epistêmica estrita**:

- **O que a criptografia consegue provar:** que os bytes da evidência não foram alterados após o registro, que determinadas chaves assinaram o lote e que o registro pertence a uma sequência ordenada.
- **O que a criptografia NÃO prova sozinha:** que o fato descrito no documento realmente aconteceu no mundo físico ou que o ato é juridicamente válido. A veracidade material e a validade legal continuam dependendo das fontes oficiais, das normas aplicáveis e das autoridades competentes.

### Como funciona na prática (em 4 passos)

| Passo | O que acontece | Estado atual neste repositório |
|---|---|---|
| **1. Captura do ato** | Um sistema público (como um sistema legislativo, administrativo ou judicial) gera um evento ou documento. | Arquitetura e formatos propostos; conectores reais ainda pendentes. |
| **2. Empacotamento e assinatura dupla** | Os registros entram em uma estrutura encadeada de hashes (**MMR**) e são fechados em um **checkpoint** com duas assinaturas digitais (**Ed25519 + ML-DSA-44**). | Implementado e testado localmente em Rust (`arkhe/protocol/`). |
| **3. Ancoragem na blockchain** | O identificador e o compromisso do checkpoint são registrados em um contrato inteligente compatível com EVM. | Contrato experimental testado em EVM local (`arkhe/contracts/`). |
| **4. Verificação independente** | Um auditor ou cidadão recebe o pacote de evidências e confere assinaturas, inclusão e atestação offline, usando chaves de confiança obtidas por canal independente. | Biblioteca de verificação e CLI de custódia sintética implementados localmente. |

---

## Como o Arkhe se relaciona com a RBB

A documentação herdada em [README-RBB.md](README-RBB.md) descreve a **Rede Blockchain Brasil (RBB)** como uma rede público-permissionada iniciada por **BNDES** e **TCU** para aplicações de interesse público, combinando leitura pública dos registros expostos com regras claras de adesão, governança e permissão para envio de transações.

A RBB fornece a infraestrutura institucional e de rede; o Arkhe propõe a camada de aplicação acima dela, **sem alterar o consenso da rede**:

| Dimensão | Papel da RBB | Papel proposto do Arkhe |
|---|---|---|
| **Participação institucional** | Regras de adesão, governança e operação compartilhada | Vincular a aplicação e seus responsáveis às autorizações vigentes |
| **Rede e consenso** | Infraestrutura Hyperledger Besu e configuração autorizada | Submeter checkpoints sem modificar o consenso QBFT |
| **Registro** | Ordenação e persistência das transações aceitas | Registrar compromissos que identifiquem os bytes da evidência |
| **Identidade da aplicação** | Permissionamento de participantes e contas conforme política da rede | Associar órgãos, *streams*, operadores e conjuntos de chaves |
| **Verificação** | Disponibilidade de blocos, estado e eventos conforme acesso à rede | Conferir assinaturas, inclusão MMR, vínculo institucional e ancoragem sob perfil explícito |

O [genesis de referência do observer](artefatos/observer/genesis.json) herdado da RBB contém configuração **QBFT**. O Arkhe não altera esse arquivo nem exige assinaturas pós-quânticas no consenso da rede.

### Papéis dos nós na rede

Na topologia descrita pelos roteiros herdados da RBB:

- **Writer:** nó autorizado a enviar transações (papel com o qual o publicador Arkhe se integraria).
- **Observer:** nó voltado à leitura de dados e apoio a auditorias.
- **Validador e Boot Node:** mantêm suas funções originais de consenso e descoberta; operar uma aplicação Arkhe não transforma um participante em validador.

Operar um nó, possuir conta autorizada e obter aprovação institucional para um caso de uso são etapas separadas. Consulte os roteiros herdados de [adesão](roteiro_adesao.md), [adição de nós](roteiro_adicao_nos.md), [acesso de leitura](roteiro_acesso_leitura.md) e [criação de rede de testes](roteiro_criacao_rede_teste.md).

---

## Casos de uso previstos nos três poderes

A proposta utiliza um núcleo comum de evidências e adapta captura, política e divulgação a cada contexto. Os cenários abaixo descrevem **integrações previstas**, e não conectores operacionais já entregues por este *fork*:

| Poder | Integração candidata | Evidência pretendida | Pergunta de auditoria |
|---|---|---|---|
| **Legislativo** | SAPL ou sistema equivalente | Intenção, ato, versões relevantes da matéria, resultado e checkpoint de sessão | A evidência corresponde à deliberação e à política identificadas? |
| **Executivo** | Sistemas setoriais e eventos Fabric autorizados | Evento confirmado, referência de origem e compromissos de entrada/saída | Qual evento de origem está vinculado ao registro ancorado? |
| **Judiciário** | Sistemas processuais e documentais autorizados | Versão de documento, evento processual e referências de custódia | Qual conteúdo foi preservado e quais mudanças constam na trilha? |

**Exemplo ilustrativo (Legislativo):** em uma votação, um adaptador capturaria a ocorrência identificada e sua revisão, associando compromissos dos estados antes/depois, o resultado e a referência da política aplicável. Os registros entrariam no acumulador MMR daquele órgão e *stream*, seriam selados em um checkpoint assinado e ancorados via conta autorizada. O protótipo atual valida o núcleo de protocolo e o contrato em EVM local — **não** se conecta a uma sessão real do SAPL nem certifica a regularidade de votações.

---

## Arquitetura, protocolo e módulos do repositório

### Fluxo de referência de ponta a ponta

O desenho mantém o sistema setorial como origem do ato e desacopla a captura local da disponibilidade momentânea da blockchain:

```mermaid
flowchart LR
    ORIGEM["Sistema de origem<br/>SAPL, Fabric ou judicial"]
    CAPTURA["Adaptador e captura durável<br/>Previstos em produção"]
    WER["Registro de evidência (WER)<br/>Schemas setoriais a completar"]
    MMR["MMR BLAKE3 e provas<br/>Implementado em Rust"]
    CP["Checkpoint ABI + assinatura híbrida<br/>Implementado em Rust"]
    ANCHOR["ArkheCheckpointAnchor.sol<br/>Testado em EVM local"]
    RBB["Rede RBB<br/>Integração prevista"]
    PACOTE["Pacote de verificação<br/>Distribuição operacional prevista"]
    VER["Verificador offline<br/>Biblioteca implementada"]
    TRUST["Contexto de confiança externo<br/>Custódia operacional a definir"]

    ORIGEM -.-> CAPTURA
    CAPTURA -.-> WER
    WER -.-> MMR
    MMR --> CP
    CP --> ANCHOR
    ANCHOR -.-> RBB
    CP -.-> PACOTE
    RBB -.-> PACOTE
    PACOTE -.-> VER
    TRUST --> VER
```

> Linhas tracejadas indicam integrações ou serviços operacionais ainda previstos; linhas contínuas indicam interfaces exercitadas pelos testes locais deste repositório.

### Conceitos-chave da arquitetura

| Elemento | Função |
|---|---|
| **WER (registro de evidência)** | Representa uma ocorrência de origem, sua revisão, compromissos de conteúdo e referências de política. |
| **Stream** | Sequência ordenada de evidências pertencente a um órgão e a um contexto específico. |
| **MMR (Merkle Mountain Range)** | Acumulador baseado em hashes **BLAKE3** que permite provar inclusão de um registro e extensão contínua da sequência. |
| **Manifesto de lote** | Identifica o conjunto ordenado de registros comprometido por um checkpoint. |
| **Checkpoint** | Estrutura que vincula rede, contratos, órgão, *stream*, sequência, raiz MMR, contadores, manifestos, política e identificadores de chaves. |
| **Anchor** | Contrato Solidity que registra o ID e o compromisso do envelope segundo as regras de admissão on-chain. |
| **Atestação** | Avaliação assinada do checkpoint por testemunhas previamente confiadas pelo verificador. |
| **ConstitutionGraph / ContainmentGate** | Desenho previsto para políticas versionadas e avaliação de fatos; ainda não há motor regimental operacional neste módulo. |

### Registro, confirmação e aceitação são etapas distintas

- **Registro:** uma conta autorizada submeteu um checkpoint admitido pelas regras do contrato `ArkheCheckpointAnchor.sol`.
- **Confirmação:** a aplicação conferiu recibo, evento `Recorded` e referência de bloco segundo o perfil da rede.
- **Aceitação da evidência:** o consumidor verificou offline as assinaturas híbridas, a continuidade/inclusão MMR e o contexto de confiança externo.

Uma transação aceita pela EVM **não** verifica assinaturas ML-DSA-44 nem prova validade material do ato. Além disso, integridade e conformidade permanecem separadas: uma evidência criptograficamente íntegra pode registrar uma violação de regra.

### Especificação resumida do protocolo `arkhe-evidence/3` (revisão 2)

O núcleo experimental em [`arkhe/protocol/`](arkhe/protocol/Cargo.toml) (crate `arkhe-rbb-core`) implementa:

- **Cabeçalho ABI estático (`864` bytes / `27` palavras de 32 bytes):** identificador `checkpointId` derivado via Keccak-256 com domínio `AKG:CHECKPOINT:HEADER:v3\0`. O decodificador Rust aplica validação *fail-closed* estrita (`#[serde(deny_unknown_fields)]`), rejeitando padding, offsets, comprimentos não canônicos e intervalos de folhas inconsistentes.
- **Envelope híbrido (`3.488` bytes):** agrega o cabeçalho e duas assinaturas obrigatórias sobre o mesmo digest — **Ed25519** (`64` bytes, `ed25519-dalek` com `verify_strict`) **AND ML-DSA-44** (`2.420` bytes, padronizado em [FIPS 204](https://csrc.nist.gov/pubs/fips/204/final) via `arkhe-pqc-core`), com contextos separados para checkpoint (`ARKHE_RBB_EVIDENCE_V3`) e atestação (`ARKHE_RBB_ATTEST_V1`).
- **MMR isolado com BLAKE3:** separação explícita de domínios para folha, nó interno, *bagging* de picos e raiz vinculada à contagem de folhas, com verificação distinta de **inclusão** e **extensão** a partir de uma `Frontier` anterior autenticada.
- **Verificação cruzada:** os mesmos vetores em [`arkhe/fixtures/protocol-v3.json`](arkhe/fixtures/protocol-v3.json) são comparados entre Rust, o oráculo independente em Python ([`arkhe/python/reference_vectors.py`](arkhe/python/reference_vectors.py)) e o contrato Solidity em EVM local.

> **Nota sobre pós-quântica:** o uso de ML-DSA-44 no envelope **não** certifica esta implementação nem torna a RBB inteira resistente a computadores quânticos — contas EVM, consenso, transporte, administração e custódia de chaves mantêm suas próprias superfícies de segurança. O protótipo não pressupõe precompile pós-quântica nem EIP-8051 na EVM.

### Organização dos diretórios do repositório

| Caminho | Conteúdo verificado |
|---|---|
| [`arkhe/protocol/`](arkhe/protocol/Cargo.toml) | Crate `arkhe-rbb-core`: codec v3, MMR BLAKE3, verificação offline 3/4, testes adversariais e exemplos de fixture. |
| [`arkhe/contracts/`](arkhe/contracts/ArkheCheckpointAnchor.sol) | Contrato experimental `ArkheCheckpointAnchor.sol` e fixture de teste `RegistryFixture.sol`. |
| [`arkhe/custody/`](arkhe/custody/README.md) | Piloto experimental de reconciliação de custódia (`arkhe-custody/1`): CLI (`cli.mjs`), `outbox-store.mjs` com WAL *append-only* e schema SQL (`outbox-schema.sql`), piloto EVM local (`evm-pilot.mjs`) e benchmark (`benchmark.mjs`). |
| [`arkhe/python/`](arkhe/python/reference_vectors.py) | Oráculo independente em Python para ABI, Keccak-256 e 8 raízes MMR. |
| [`arkhe/tests/`](arkhe/package.json) | Suíte Node.js de testes de contrato de instalação, EVM local (Ganache), custódia, recuperação e consistência do Vade Mecum. |
| [`arkhe/docs/`](arkhe/docs/VADE-MECUM-TECNICO.md) | Vade Mecum Técnico, arquitetura v0.2, especificação técnica, revisão de segurança e resultados de execução. |
| [`src/tether-recovery.mjs`](src/TETHER-RECOVERY.md) | Utilitário local auxiliar para montagem de dossiê de recuperação USD₮ (documentado em [`src/TETHER-RECOVERY.md`](src/TETHER-RECOVERY.md)). |
| [`README-RBB.md`](README-RBB.md), [`arquitetura/`](arquitetura/README.md), [`documentos/`](documentos/), [`governanca/`](governanca/) | Documentação institucional, técnica e de governança herdada de `RBBNet/rbb`. |

---

## Modelo de confiança e limites epistêmicos

O verificador offline exige que o **contexto de confiança** (chaves públicas, `Keyset` e lista de testemunhas) chegue por um **canal externo independente** do pacote avaliado. Chaves enviadas dentro do próprio pacote não se tornam confiáveis apenas por terem assinaturas matematicamente válidas.

O modo implementado atualmente na biblioteca é **`TRUSTED_ATTESTATION`**, que exige quórum mínimo de **3 entre 4 testemunhas distintas** configuradas pelo host, todas com assinaturas híbridas válidas. Este repositório não opera um serviço real de testemunhas.

Para reforçar essa conferência de forma *fail-closed*, a política externa de testemunhas (`WitnessPolicy`, aplicada por `verify_attested_checkpoint_with_policy` em [`arkhe/protocol/src/rbb/trust.rs`](arkhe/protocol/src/rbb/trust.rs)) impede que testemunhas já revogadas, pertencentes à mesma instituição (entre si ou ao próprio órgão emissor do checkpoint) ou vinculadas a configurações de épocas antigas (*downgrade* de época) sejam aceitas para validar um checkpoint.

| Propriedade | O que precisa ser conferido | Limite da conclusão |
|---|---|---|
| **Integridade do conteúdo** | Hashes e compromissos definidos pelo perfil | Não determina se o fato declarado realmente ocorreu |
| **Assinatura do checkpoint** | Ed25519 AND ML-DSA-44 e seus contextos | Não atribui sozinha identidade institucional à chave |
| **Vínculo institucional** | Registro/*keyset* e atestação sob raiz confiada | Depende das autoridades e testemunhas escolhidas |
| **Inclusão MMR** | Posição, contador, prova e raiz correspondente | Não prova que todos os atos do sistema de origem foram capturados |
| **Ancoragem** | ID do checkpoint, compromisso, rede e referência autenticada | O modo atual confia na atestação 3/4; não é *light client* QBFT |
| **Continuidade** | Extensão a partir de `Frontier` anterior autenticada | O leitor precisa obter a referência anterior correta |
| **Tempo e frescura** | Primeira ancoragem, vigência, revogação e relógio confiável | Data autodeclarada não prova anterioridade; pacote antigo não prova estado atual |
| **Política** | Regra versionada, fatos e avaliação correspondente | Motor regimental e schemas completos permanecem previstos |

Cada função verifica apenas propriedades delimitadas: `verify_attested_checkpoint` não declara ter verificado um WER nem uma prova de inclusão MMR; cabe ao fluxo consumidor compor todas as checagens exigidas pelo caso de uso.

---

## Estado real da implementação

| Componente | Estado verificado neste *fork* | Referência no repositório |
|---|---|---|
| Codec de cabeçalho/envelope v3 e IDs | Implementado e testado | [`arkhe/protocol/src/rbb/header.rs`](arkhe/protocol/src/rbb/header.rs) |
| Acumulador MMR BLAKE3, inclusão e extensão | Implementado e testado | [`arkhe/protocol/src/rbb/mmr.rs`](arkhe/protocol/src/rbb/mmr.rs) |
| Assinaturas híbridas e confiança offline 3/4 | Implementado e testado como biblioteca | [`arkhe/protocol/src/rbb/trust.rs`](arkhe/protocol/src/rbb/trust.rs) |
| Contrato de ancoragem | Experimental, testado em EVM local (Ganache) | [`arkhe/contracts/ArkheCheckpointAnchor.sol`](arkhe/contracts/ArkheCheckpointAnchor.sol) |
| Registro institucional | Fixture apenas de teste (`chainid == 1337`, `admin` único); versão governada pendente | [`arkhe/contracts/fixtures/RegistryFixture.sol`](arkhe/contracts/fixtures/RegistryFixture.sol) |
| Vetores públicos e oráculo Python | Implementados e testados | [`arkhe/fixtures/protocol-v3.json`](arkhe/fixtures/protocol-v3.json) e [`arkhe/python/reference_vectors.py`](arkhe/python/reference_vectors.py) |
| Piloto de reconciliação de custódia e *outbox* WAL local | Implementado com dados sintéticos e testes locais; operação em PostgreSQL de produção pendente | [`arkhe/custody/README.md`](arkhe/custody/README.md), [`outbox-store.mjs`](arkhe/custody/outbox-store.mjs), [`outbox-schema.sql`](arkhe/custody/outbox-schema.sql) |
| Captura SAPL e ponte Fabric | Arquitetura proposta; integração real pendente | [`ARKHE-RBB-ESPECIFICACAO-TECNICA-v0.2.md`](arkhe/docs/ARKHE-RBB-ESPECIFICACAO-TECNICA-v0.2.md) |
| Políticas regimentais e avaliação de atos | Desenho proposto; validação normativa e implementação pendentes | [`ARKHE-RBB-REVISAO-SEGURANCA-2026-10-28.md`](arkhe/docs/ARKHE-RBB-REVISAO-SEGURANCA-2026-10-28.md) |
| HSM/KMS, testemunhas e raiz operacional | Pendentes (`UnconfiguredProductionCustody` falha fechado) | [`ARKHE-RBB-ARQUITETURA-v0.2.md`](arkhe/docs/ARKHE-RBB-ARQUITETURA-v0.2.md) |
| Deploy e homologação na RBB | Pendentes | [`arkhe/docs/EXECUCAO.md`](arkhe/docs/EXECUCAO.md) |

> **Avisos críticos de segurança:** `RegistryFixture.sol` é estritamente de teste (travado em `FIXTURE_CHAIN_ID = 1337` e restrito ao `admin` de deploy, sem governança ou prova de posse) e **não deve ser implantado em produção**. `ArkheCheckpointAnchor.sol` possui administrador único para `configureStream` e `pauseStream`. Os exemplos de assinatura utilizam seeds públicas de teste e exigem opt-in explícito `ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=1` (em `chainId == 1337`), falhando fechado (`LOCAL_TEST_SEEDS_DISABLED`) sem essa autorização.

---

## Como executar e validar localmente

Este README pode ser lido sem instalar nada. Para reproduzir o ambiente de laboratório e validar o protocolo, a EVM local e o piloto de custódia a partir da raiz do repositório:

### Pré-requisitos verificados

- **Rust:** `1.96.0` com `rustfmt` e `clippy` (fixado em [`arkhe/rust-toolchain.toml`](arkhe/rust-toolchain.toml))
- **Node.js / npm:** Node `22` e `npm 10.9.9` (fixado em [`arkhe/package.json`](arkhe/package.json) e [`.github/workflows/arkhe-tests.yml`](.github/workflows/arkhe-tests.yml))
- **Python:** Python `3.14` (ou Python 3 compatível) com dependências de [`arkhe/python/requirements.txt`](arkhe/python/requirements.txt)
- **EVM local (via `npm ci`):** `solc 0.8.30`, alvo **Shanghai**, `ganache 7.9.2`, **chain ID `1337`** (parâmetros de laboratório local, não da RBB)

### Pipeline canônico (Linux / Unix)

O [`Makefile`](Makefile) na raiz expõe o preparo idempotente e o pipeline *fail-closed* de 6 estágios (`validate`, `compile`, `test`, `package`, `verify`, `install`):

```bash
make bootstrap
make pipeline-local
```

- `make bootstrap`: pré-aquece dependências Rust travadas por `Cargo.lock` (`cargo fetch --locked`), instala dependências Node.js com `npm --prefix arkhe ci --ignore-scripts --no-audit --no-fund` e prepara `arkhe/.venv` quando necessário.
- `make pipeline-local`: executa sequencialmente `validate`, `compile`, `test`, `package`, `verify` e `install` (incluindo `ruff`, guardrails do hub quando `../arkhe` está presente, `cargo clippy --locked -D warnings`, testes Rust, suíte Node/EVM, piloto e verificação offline de custódia, benchmark de 1.000 registros e `bash arkhe/run-tests.sh`).

### Alvos individuais úteis

| Comando | O que executa |
|---|---|
| `make validate` | Checa sintaxe de `arkhe/run-tests.sh`, `cargo metadata`, `ruff`, guardrails do hub (se `../arkhe` existir) e `cargo clippy --locked -D warnings`. |
| `make compile` | Compila biblioteca e exemplos Rust com `--features rbb-pqc --locked`. |
| `make test` | Executa `cargo test --locked` e `npm --prefix arkhe test`. |
| `make package` | Valida empacotamento Rust e gera artefatos locais do piloto EVM (`ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=1 node arkhe/custody/evm-pilot.mjs`). |
| `make verify` | Executa verificação offline (`arkhe/custody/cli.mjs verify`), benchmark (`arkhe/custody/benchmark.mjs 1000`) e `bash arkhe/run-tests.sh`. |
| `make install` | Revalida instalação limpa de `arkhe/` (`npm ci`, venv Python e sintaxe da CLI). |
| `make stage2-cuda-regression` | Executa a suíte CPU-only de regressão Stage 2 CUDA WSL2 (`ops/verification/wsl/test_smoke_cuda.py`). |

### Windows (PowerShell 7)

Sem GNU Make disponível, o caminho equivalente usado no workflow [`.github/workflows/arkhe-tests.yml`](.github/workflows/arkhe-tests.yml) é:

```powershell
pwsh -NoProfile -File arkhe/run-tests.ps1 -InstallNodeDependencies
```

Logs e saídas estruturadas são gravados em `arkhe/test-results/` (ignorado pelo Git). Para execução por etapa, uso de `ARKHE_RBB_FIXTURE_BIN` e comandos individuais da CLI de custódia, consulte [`arkhe/README.md`](arkhe/README.md) e [`arkhe/docs/VADE-MECUM-TECNICO.md`](arkhe/docs/VADE-MECUM-TECNICO.md).

### Evidências de validação registradas

O snapshot versionado em [`arkhe/docs/TEST-RESULTS.json`](arkhe/docs/TEST-RESULTS.json) e o relato em [`arkhe/docs/EXECUCAO.md`](arkhe/docs/EXECUCAO.md) registram a validação inicial do núcleo em ambiente local/CI (15 testes Rust, 9 testes EVM, 1 teste de regressão de lockfile, oráculo Python de ABI/Keccak e 8 raízes MMR, além de Clippy com `-D warnings`), expandida posteriormente pelos testes de custódia, recuperação e Vade Mecum em [`arkhe/package.json`](arkhe/package.json). Esses resultados representam validação de laboratório local — **não** são benchmarks da rede RBB nem certificação criptográfica.

---

## Governança, privacidade e próximos marcos

- **Separação de papéis:** o registro institucional proposto separa órgão, operador EVM, assinador de evidências, administrador e testemunha, exigindo histórico preservado e autorização verificável para rotação, revogação e recuperação de chaves.
- **Privacidade e LGPD:** dados pessoais ou documentos sensíveis não devem ser gravados diretamente na blockchain. Hashes ainda podem permitir correlação ou reidentificação; o uso de hashes **não** garante anonimização automática nem conformidade automática com a LGPD.
- **Disponibilidade dos dados:** um hash ancorado não reconstrói um arquivo perdido. Retenção, backups, reconciliação e tratamento de lacunas (*gaps*) precisam ser operados fora da cadeia.
- **Políticas explícitas:** cada política precisa declarar autoridade, jurisdição, versão, vigência e fatos necessários. Regras ausentes ou pré-condições não verificadas nunca devem aparecer como aprovação.

### Próximos marcos necessários antes de qualquer piloto operacional

| Marco | Entrega necessária | Critério de avanço |
|---|---|---|
| **Congelamento do protocolo** | Schemas setoriais, catálogo de perfis e contratos de dados completos | Vetores e revisão de interoperabilidade aprovados |
| **Captura durável em produção** | Serviço PostgreSQL/*outbox*, ordenação e fechamento por *watermark* | Ensaios de concorrência, reinício e reconciliação |
| **Governança de chaves** | Registro institucional governado, HSM/KMS, autorização e recuperação | Rotação, revogação e resposta a incidentes testados |
| **Confiança operacional** | Raiz distribuída e rede independente de testemunhas | Custódia, atualização e atestação demonstradas |
| **Integração setorial** | Adaptadores reais para SAPL, Fabric ou sistema autorizado | Origem e cobertura comprovadas em ambiente de homologação |
| **Homologação na RBB** | Configuração autorizada na rede, revisão de privacidade e operação | Aceite institucional e testes de capacidade/recuperação |

---

## Mapa da documentação e licenças

### Documentação do módulo Arkhe

| Documento | O que você encontra lá |
|---|---|
| [Vade Mecum Técnico](arkhe/docs/VADE-MECUM-TECNICO.md) | Compêndio único de referência rápida (`arkhe-evidence/3`, custódia, contratos, `Makefile` e governança RBB) |
| [Guia do módulo `arkhe/`](arkhe/README.md) | Estrutura de código, comandos manuais e limites da implementação |
| [Piloto de custódia](arkhe/custody/README.md) | Reconciliação sintética `arkhe-custody/1`, CLI, benchmark e desvios em relação à v0.2 |
| [Arquitetura v0.2](arkhe/docs/ARKHE-RBB-ARQUITETURA-v0.2.md) | Componentes, transações, modelo de confiança, falhas e decisões de implantação |
| [Especificação técnica v0.2](arkhe/docs/ARKHE-RBB-ESPECIFICACAO-TECNICA-v0.2.md) | Formatos, invariantes, requisitos e critérios de aceitação |
| [Revisão de arquitetura e segurança](arkhe/docs/ARKHE-RBB-REVISAO-SEGURANCA-2026-10-28.md) | 17 achados sobre o material inicial, com impactos e tratamentos propostos |
| [Execução e alcance](arkhe/docs/EXECUCAO.md) | Escopo entregue, reprodução e registro da correção de CI |
| [Resumo versionado dos testes](arkhe/docs/TEST-RESULTS.json) | Snapshot estruturado de resultados e limitações |
| [Proveniência da portabilidade](arkhe/PROVENANCE.json) | Arquivos de origem e adaptações realizadas no *fork* |
| [Diretrizes de contribuição e guardrails](AGENTS.md) | Política `pt-BR`, `pre-commit`, workflows e regras de cadeia de suprimentos |

### Referências da RBB preservadas e licenças

- **Documentação herdada da RBB:** consulte [README-RBB.md](README-RBB.md), os diretórios [arquitetura/](arquitetura/), [documentos/](documentos/) e [governanca/](governanca/), e o repositório de origem [RBBNet/rbb](https://github.com/RBBNet/rbb). Listas de participantes, endpoints e roteiros herdados devem ser conferidos com a governança vigente antes de qualquer operação.
- **Licenças:** o repositório herdado da RBB mantém a licença **GNU GPL v3** em [LICENSE](LICENSE). Os artefatos do módulo experimental em `arkhe/` (`arkhe/protocol/Cargo.toml`, contratos Solidity em `arkhe/contracts/` e registros em `arkhe/PROVENANCE.json`) trazem avisos próprios sob **Apache-2.0**.
