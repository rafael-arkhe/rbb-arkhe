# Piloto experimental de reconciliação de custódia

Este módulo implementa uma primeira aplicação com dados sintéticos do núcleo de evidências Arkhe. Ele reconcilia snapshots de fontes, emite exceções determinísticas, autentica declarações de fontes de fixture e recalcula de forma independente, offline, um relatório fornecido. Não é um custodiante, atestação de reservas, certificação ou implantação em produção.

## Execução a partir da raiz do repositório

### Linux / Unix (`make pipeline-local` e execução direta)

O pipeline canônico local (estágios `1–6` fail-closed) pode ser executado diretamente a partir da raiz do repositório via:

```bash
make pipeline-local
```

Para executar o piloto local EVM, a verificação offline e o benchmark individualmente, habilite explicitamente o opt-in fail-closed de seeds de teste (`ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=1`; sem essa variável, o runtime rejeita a execução com `LOCAL_TEST_SEEDS_DISABLED`):

```bash
bash arkhe/run-tests.sh --install-node-dependencies
ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=1 node arkhe/custody/evm-pilot.mjs
ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS=1 node arkhe/custody/cli.mjs verify arkhe/test-results/custody/package.json arkhe/test-results/custody/trust.json
node arkhe/custody/benchmark.mjs 1000
```

### Windows (PowerShell)

```powershell
pwsh -NoProfile -File arkhe/run-tests.ps1 -InstallNodeDependencies
$env:ARKHE_RBB_ALLOW_LOCAL_TEST_SEEDS = "1"
node arkhe/custody/evm-pilot.mjs
node arkhe/custody/cli.mjs verify arkhe/test-results/custody/package.json arkhe/test-results/custody/trust.json
node arkhe/custody/benchmark.mjs 1000
```

Os pré-requisitos são a versão fixada de Rust 1.96.0, os requisitos de Python e o ambiente Node/npm já documentados em `../README.md`. O runner compila ambos os exemplos em Rust antes dos testes Node. Nenhuma dependência nova foi adicionada. A verificação utiliza binários Rust locais e não realiza chamadas de rede. Execute `verify` como um processo separado sobre os arquivos exportados para distinguir o replay da geração. O comando completo de testes também executa os testes preexistentes do núcleo, de EVM e de dependências.

## Escopo e evidências

- Três papéis: observador de cadeia, snapshots sintéticos de custódia e razão (ledger) sintético de clientes. Cada um inclui proveniência, dependências, cobertura declarada e lacunas explícitas.
- As quantidades usam `BigInt`, nunca ponto flutuante; não há precificação nem conversão cambial.
- As regras comparam movimentos e saldos, deduplicam identificadores, identificam conflitos de classificação, validam vínculos de autorização e validade semiaberta, e preservam divergências comprovadas junto às lacunas de cobertura.
- As declarações de fonte usam Ed25519 com confiança de fixture externa. Os compromissos de manifesto usam Keccak256. O núcleo em Rust recalcula o MMR v3 completo sobre três entradas de arquivo e verifica assinaturas Ed25519 + ML-DSA-44.
- O cenário EVM local cunha 100 créditos de token de teste, observa recibos e blocos reais, publica o contrato real de âncora experimental, compara campos de evento e armazenamento e exporta uma observação atestada.
- Um teste de snapshot/revert cria dois ramos reais na mesma altura; uma referência de bloco alterada torna a reconciliação afetada não avaliável.
- Adulteração do relatório, relatório falso autenticado e conjunto de regras substituído possuem códigos de falha distintos.

O transporte compacto em pacote único está especificado em `SCHEMA.md`. Nenhuma regra executável arbitrária nem caminho de arquivo compactado são aceitos. Um novo formato exige uma nova versão. O digest do conjunto de regras identifica a semântica declarada; use uma revisão Git fixada para identificar também a implementação.

## Limites e desvios em relação ao desenho mais amplo da v0.2

O domínio consiste em créditos sintéticos de clientes provenientes de um token de teste mínimo apenas de cunhagem (`mint-only`). Isto não é um livro-razão contábil completo de partidas dobradas, nem um ativo ERC-20 de produção, nem um adaptador para custodiantes reais. Os saldos de token são medidos em unidades do token; o gás nativo pertence ao operador e fica excluído do escopo declarado do token. Os geradores de dados são determinísticos, com identificador de cenário `20261029`; não há amostragem aleatória envolvida.

O pacote de custódia utiliza recálculo completo da fronteira em lote único em vez de transportar provas compactas de inclusão/extensão. Os testes de provas do núcleo permanecem separados. Lotes contínuos e semântica de protocolo para organizações privadas não estão implementados. O valor institucional `power` existe apenas na fixture e não classifica um banco como um poder de Estado.

Todas as seeds de assinatura são públicas. `LOCAL_OPERATOR_ATTESTED` exercita a validação de assinatura de uma declaração de operador de teste; não estabelece autenticidade adversarial nem comprova de forma independente o consenso da cadeia. Uma assinatura de fixture verdadeira não deve ser apresentada como ancoragem independente. A observação exportada não é uma prova de estado Ethereum. Carteiras omitidas ou operações ausentes em todas as fontes permanecem indetectáveis.

Reprodutibilidade de compilação, execução em ambiente limpo e reprodução independente são conceitos distintos. Lockfiles e scripts são fornecidos; não há alegação de compilação bit a bit nem de reprodução independente por terceiros. Os resultados devem identificar o ambiente e a revisão.

O benchmark em memória de 1000 registros por fonte possui um aquecimento e três medições. Os níveis opcionais de 100000 e 1000000 não possuem alegação de qualificação. Seus tempos excluem publicação em cadeia e assinatura híbrida, exercitadas separadamente pela integração EVM; não se trata de um benchmark de vazão da cadeia. Um supervisor de processo deve impor um tempo limite de 300 segundos para níveis opcionais. Os resultados dos testes são gravados no diretório ignorado `../test-results/custody/`.

## Fixtures não ancoradas

```powershell
node arkhe/custody/cli.mjs generate arkhe/test-results/custody/scenario.json 1000
node arkhe/custody/cli.mjs trust-fixture arkhe/test-results/custody/trust.json
node arkhe/custody/cli.mjs verify arkhe/test-results/custody/scenario.json arkhe/test-results/custody/trust.json
```

Fixtures não ancoradas reportam explicitamente `NOT_PROVIDED`; uma reconciliação aprovada nunca implica a existência de uma âncora.
