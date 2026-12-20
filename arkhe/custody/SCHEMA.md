# Schema do piloto de custódia, versão 1

O schema executável é `validateInput` em `core.mjs`; campos desconhecidos são rejeitados. Este documento descreve exatamente o formato de seus registros. Todos os inteiros de domínio são strings decimais canônicas. O analisador canônico rejeita números JSON, propriedades duplicadas, espaços em branco ou escapes alternativos, strings não ASCII, propriedades de entrada desconhecidas, aninhamento excessivo e contagens excessivas de registros. Objetos possuem chaves ordenadas lexicograficamente. Arrays preservam a ordem declarada; a ordem dos registros é autenticada, enquanto a reconciliação deduplica e ordena por ID estável.

`Input = {format, scope, sources, policy}`. `format` é `arkhe-custody/1`.

`Scope = {network, genesis, asset, decimals, start, end, accounts}`. `accounts` contém objetos únicos `{id, classification}`; `classification` é `own` ou `clients`. O intervalo de tempo é `[start,end)`.

`Sources = {chain, custody, ledger}`. Cada fonte é `{id, owner, origin, dependencies, available, gaps, start, end, accounts, opening, closing, records, blocks}`. `id` deve corresponder ao seu papel. `dependencies`, `gaps` e `accounts` são arrays de strings. `opening` e `closing` mapeiam exatamente as contas declaradas no escopo para quantidades sem sinal. `available` é booleano.

`Record = {id, movement, account, delta, time, block_number, block_hash, tx, log_index, classification, authorization}`. `delta` tem sinal; todos os demais inteiros são sem sinal. Na fixture EVM existe um crédito de cliente por evento de cunhagem (`mint`). Adaptadores reais de partidas dobradas e de custódia omnibus não são implementados por este perfil.

`Block = {number, initial_hash, final_hash, head}`. São observações autenticadas de fonte, não provas de consenso. Um registro de cadeia deve referenciar um bloco/hash observado. A profundidade de confirmação é `head` menos `block_number`; o limiar é 3.

`Policy = {id, valid_from, valid_until, max_amount, approvals}`. `Approval = {id, movement, approver, issued_at, valid_from, valid_until, max_amount, destination, asset, policy_id}`. As autorizações são declarações sintéticas comprometidas no checkpoint, não assinaturas independentes de aprovadores reais.

`Package = {format,input,report,rules,sources,manifest,anchor}`. `sources` contém documentos assinados `{body,signature}` para todas as três fontes. Cada `body` é `{scope_digest,source}`. As assinaturas são Ed25519 sobre um prefixo de domínio de fonte e o corpo canônico. `manifest = {format,files,policy_digest,scope_digest}`. Os arquivos seguem a ordem `input.json`, `report.json`, `rules.json`, cada um com `{path,digest}`. São entradas lógicas incorporadas ao pacote; não ocorre extração de arquivos compactados.

`anchor` é `null` para cenários não ancorados, ou um documento assinado `{body,signature}` no domínio de âncora. O corpo da execução EVM contém `{manifest_digest,checkpoint,observation}`. `checkpoint` contém `{header,ed,ml}`: os inteiros de `header` são strings decimais, os campos de bytes são hexadecimais em minúsculas com prefixo `0x`, booleanos permanecem booleanos, `ed` é a assinatura em hexadecimal sem prefixo e `ml` é a assinatura em hexadecimal em blocos de até 2048 caracteres. A ponte em Rust converte esse transporte para o envelope ABI v3 existente e verifica ambas as assinaturas e o recálculo completo do MMR. O piloto suporta um lote de três entradas de manifesto; provas de extensão e de inclusão compacta permanecem na suíte existente do núcleo, não no transporte de custódia.

A confiança externa contém `{format,rulesets,sources,anchor,test_keys_public}` e deve ser fornecida separadamente. Suas chaves públicas de fonte e a chave pública de âncora estão em formato SPKI DER hexadecimal. A geração de fixture é explícita (comando `trust-fixture`). As seeds de fonte e âncora são material público de teste; o verificador não possui alegação de autenticação em produção.

A saída offline separa `integrity`, `report` e `anchor`. A verificação híbrida aparece separadamente como `checkpoint` quando há um checkpoint presente. `chain_observation_independently_verified` permanece `false`. A consistência é restrita aos dados e às regras, nunca à solvência.
