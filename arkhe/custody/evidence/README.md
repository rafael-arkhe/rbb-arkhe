# Evidências de execução — 29 de outubro de 2026

Este diretório contém apenas dados sintéticos de teste. `package.json` é um pacote de evidências exportado, não um manifesto de dependências npm. As chaves públicas de fixture são intencionais.

## Verificado nesta execução

| Verificação | Resultado |
|---|---|
| Diretório isolado inicialmente sem `node_modules` nem `target` Rust | Dependências instaladas com npm 10.9.9; Rust compilado a partir do código-fonte |
| Runner completo final | Windows, Node 24.13.0, npm 10.9.9, Rust 1.96.0; aprovado |
| Suíte Node | 25 aprovados: 10 existentes, 14 cenários unitários/negativos de custódia, 1 integração EVM de custódia |
| Suíte Rust | 15 aprovados |
| Vetores de referência independentes em Python | Aprovado |
| Clippy com avisos negados | Aprovado |
| Execução EVM local | 100 transferências de cunhagem de token de teste; evento de checkpoint e armazenamento verificados |
| Replay offline em processo separado | Ambas as assinaturas híbridas válidas; MMR completo de lote único recalculado |
| Ramo EVM local alternativo real | Hash de substituição detectado; cobertura afetada insuficiente |
| Benchmark sintético em memória | 1000 registros de movimento por fonte, 3000 no total; três medições após aquecimento |

A suíte Node inicial em diretório limpo também foi aprovada no Node 22.23.0 via `npm exec`. O runner final utiliza explicitamente `node.exe` porque um lançador Node sem extensão fornecido pelo `npm exec` poderia ser resolvido incorretamente pelo PowerShell em estágios diretos. Nenhuma saída em branco de estágio foi aceita como evidência para o piloto: os arquivos finais exportados e a saída do replay foram verificados.

Mediana do benchmark local: geração 45,833 ms; empacotamento/assinatura 255,938 ms; serialização 59,128 ms; análise/replay offline 376,767 ms. Tamanho do pacote: 1.639.294 bytes. Amostras detalhadas e hardware estão em `benchmark-1000.json`. Este benchmark exclui assinatura híbrida e publicação EVM; não constitui alegação de vazão nem de SLO de produção. Níveis mais altos de benchmark não foram qualificados.

## Replay do pacote EVM publicado

Após compilar os exemplos em Rust com o toolchain fixado documentado:

```powershell
node arkhe/custody/cli.mjs verify arkhe/custody/evidence/package.json arkhe/custody/evidence/trust.json
```

Compare com `result.json`. `execution.json` registra os digests do código-fonte Solidity e o resultado do cenário separado de reorganização (`reorg`). `source-hashes.json` identifica os arquivos de implementação usados para este relatório. O commit Git correspondente fixa o restante da árvore de código-fonte e os lockfiles de dependências.

## O que isto não estabelece

Trata-se de execução feita pelo autor em um novo diretório no mesmo host, compartilhando toolchains instalados e caches de pacotes. Não é uma reprodução independente por terceiros, sistema operacional isolado, compilação reprodutível bit a bit, implantação real na RBB nem certificação regulatória. As chaves de confiança são públicas e sintéticas; a atestação local não comprova o consenso de forma independente. O token de teste é mínimo e apenas de cunhagem (`mint-only`). Consulte o README do módulo para desvios de escopo em relação à especificação proposta mais ampla.
