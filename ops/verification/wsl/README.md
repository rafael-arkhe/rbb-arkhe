# Verificação Arkhe em Linux/WSL2 e Windows

## Verificação standalone neste repositório (`rbb-arkhe`)

Para validar os gates locais do módulo `arkhe/` neste repositório (oráculo Python, testes Rust `arkhe-rbb-core`, suíte EVM/Node, piloto de custódia, replay offline, benchmark e `clippy`), execute a partir da raiz do checkout:

- **Linux / WSL2:**

```bash
bash arkhe/run-tests.sh --install-node-dependencies
```

- **Windows (PowerShell 7):**

```powershell
pwsh -NoProfile -File arkhe/run-tests.ps1 -InstallNodeDependencies
```

Ambos os scripts gravam os logs por estágio e o resumo consolidado em `arkhe/test-results/results.json`.

## Verificação de um checkout externo do repositório `rafael-arkhe/arkhe-chain` em contêiner WSL2

O script `scripts/verify-afir-wsl.ps1` usa o Podman rootless do WSL2 em um host Windows x64 para validar um checkout **externo** do monorepo canônico `rafael-arkhe/arkhe-chain` (onde residem `rust-toolchain.toml`, as crates `arkhe-afir`, `arkhe-verify-core`, `arkhe-verify-cli` e `arkhe-verify-wasm` e os vetores canônicos `tests/vectors/afir_mldsa65_v1.json` e `tests/vectors/akg_unified_v1.json`). Use um checkout confiável, com arquivos rastreados limpos e sem arquivos adicionais que possam influenciar o build. A execução monta o checkout e o cache do Cargo em modo somente leitura. O contêiner roda sem rede, com uma imagem local fixada pelo ID e um volume descartável para o build.

No PowerShell, apontando `-Source` para o checkout externo de `rafael-arkhe/arkhe-chain`:

```powershell
wsl --list --verbose
podman machine list
# Se a máquina estiver parada:
podman machine start arkhe-runtime
./scripts/verify-afir-wsl.ps1 -Source D:/arkhe-afir-recheck
```

`-Source` aponta para o checkout que será testado. Use `-Connection` para outra máquina Podman local e `-CargoRegistry` para outro cache Windows com os diretórios `cache` e `index` já preenchidos. O perfil usa o Rust fixado em `rust-toolchain.toml` do checkout alvo. Uma imagem alternativa deve conter essa versão e ser passada por ID completo em `-ImageId`.

A suíte executa os testes das crates `arkhe-afir`, `arkhe-verify-core`, `arkhe-verify-cli` e `arkhe-verify-wasm` no alvo nativo Linux, além de `cargo test --locked --offline -p arkhe-verify-core --features rbb-pqc --test unified_golden_vectors`. Em seguida, compila `arkhe-verify`, confere a inicialização do CLI e regenera o vetor determinístico de recuperação via `cargo run --locked --offline --quiet -p arkhe-afir --example afir_retrieval_vectors` (validando `status == PASS` e `signed_wire_bytes == 3449`). O resultado deve coincidir byte a byte (`cmp`) com o vetor dourado canônico `tests/vectors/afir_retrieval_v1.json` do checkout, e o script também calcula o `sha256sum` do vetor gerado e dos vetores canônicos `tests/vectors/afir_mldsa65_v1.json` e `tests/vectors/akg_unified_v1.json`. A implementação AFiR desse perfil vive na crate `arkhe-afir` (`p2p/crates/l2-provenance/arkhe-afir`, derivando a chave de teste ML-DSA-65 a partir de uma semente fixa de 32 bytes) e publica os campos JSON `status`, `profile`, `seed_hex`, `public_key_hex`, `receipt`, `verified_payload_hex`, `source_base_url` e `signed_wire_bytes`. O formato binário de recuperação AFiR v1 tem 3.449 bytes, com 140 bytes de payload e 3.309 bytes de assinatura ML-DSA-65. Esses tamanhos constam no perfil Rust.

## Compilar o módulo WASM

Prepare a imagem uma vez, com acesso à rede para obter o alvo Rust:

```powershell
podman --connection arkhe-runtime build --pull=never -t localhost/arkhe-verifier-wasm:rust-1.96.0 ops/verification/wsl
$id = podman --connection arkhe-runtime image inspect localhost/arkhe-verifier-wasm:rust-1.96.0 --format '{{.Id}}'
./scripts/verify-afir-wsl.ps1 -Source D:/arkhe-afir-recheck -ImageId $id -BuildWasm
```

O segundo comando de verificação também compila para `wasm32-unknown-unknown` e imprime o SHA-256 do módulo bruto. Para guardar o módulo, passe `-WasmOutput` com o caminho de um diretório novo.

## Verificar um bundle no Windows

Exporte o módulo do WSL2 e gere os bindings com a versão do `wasm-bindgen` fixada no `Cargo.lock` do checkout. Use o executável Windows oficial dessa versão. No checkout do ensaio, a versão é 0.2.129.

```powershell
./scripts/verify-afir-wsl.ps1 -Source D:/arkhe-afir-recheck -ImageId $id -BuildWasm -WasmOutput D:/arkhe-wasm-windows
wasm-bindgen --target nodejs --out-dir D:/arkhe-wasm-windows/node --out-name arkhe_verify D:/arkhe-wasm-windows/arkhe_verify_wasm.wasm
node ops/verification/wsl/verify-wasm-windows.cjs test D:/arkhe-wasm-windows/node/arkhe_verify.js D:/arkhe-afir-recheck/verification/vectors/afir/afir-bundle-v1.json
```

O teste usa os vetores AFiR de inferência e checkpoints. Para verificar evidência real, troque `test` por `verify` e passe o caminho do bundle e o arquivo separado de chaves confiáveis. Obtenha as chaves por um canal confiável. O consumidor Node lê os arquivos locais e retorna o parecer ou um código de erro do verificador.

## Verificar o caminho CUDA

Em um host Windows com GPU NVIDIA e driver compatível com WSL2, rode o probe em uma distribuição Linux com Python 3.10 ou superior. Exemplo para este checkout e a distribuição Ubuntu:

```powershell
wsl -d Ubuntu -- /usr/bin/python3 /mnt/d/arkhe-self-build-afir/ops/verification/wsl/smoke-cuda.py
```

O probe carrega o driver CUDA exposto no WSL, compila o kernel PTX no driver e executa uma camada densa ReLU de três saídas. Ele lê o resultado da GPU, compara com a referência CPU e retorna erro se a execução ou a comparação falhar. O teste usa pesos sintéticos e dispensa CUDA Toolkit, download de modelos e serviços externos.

`tpmtool getdeviceinformation` no Windows informa se o TPM está disponível. A prova de boot e a vinculação da computação WSL exigem um protocolo de atestação próprio. A integração P2P também permanece uma etapa separada.

## Selar transcrições de inferência local (checkout externo `arkhe`)

O ensaio de inferência CUDA com TinyStories 260K em GGUF e `llama.cpp` pertence ao repositório `arkhe` (não distribuído neste fork standalone `rbb-arkhe`). Quando executado a partir de um checkout completo do repositório `arkhe` com o diretório de execução `$run` e o modelo `$model` preparados, a selagem e a verificação AFiR utilizam o exemplo `afir_local_inference` da crate `arkhe-verify-core`:

```bash
cargo run --locked --offline -q -p arkhe-verify-core --example afir_local_inference -- seal "$run" "$model" > "$run/receipt.json"
```

O recibo AFiR de inferência liga o GGUF inteiro, tratado como um chunk, aos bytes de `input.json` e `output.json`. O fingerprint aponta para um descritor local do modelo. A chave ML-DSA-65 é efêmera e de laboratório, e o recibo registra a atestação de hardware como `NOT_VERIFIED`.

No Windows, usando os mesmos arquivos e uma chave pública do ensaio fixada por um canal confiável, rode:

```powershell
cargo run --locked --offline -q -p arkhe-verify-core --example afir_local_inference -- verify $run $model $trustedKey
```

O arquivo `$trustedKey` contém a chave pública em hexadecimal. O verificador usa essa chave para autenticar o recibo e recalcula os compromissos do modelo, da entrada e da saída.

### Fechar o primeiro ciclo de autoconstrução

1. **Validar a candidata N+1 em outro nó.** Reconstruir a partir do commit fixado, comparar os artefatos e emitir um parecer independente. Windows, WSL2 e Podman já foram usados no mesmo host físico.
2. **Autorizar a promoção de N+1.** Registrar a decisão `Allow` ancorada e obter as assinaturas do limiar de delegados, conforme a política vigente.

### Fazer a Arkhe conduzir o próximo ciclo

3. **Conectar um modelo real ao planejador.** O TinyStories já rodou em CUDA com recibo AFiR. A seleção de tarefas do core foi validada com um modelo simulado. Falta ligar um modelo capaz de propor alterações ao loop do AGI Coder.
4. **Testar uma alteração inédita proposta pela Arkhe.** Fixar os critérios antes da execução, aplicar o patch em um contêiner descartável e testar a falha, a correção e os controles de adulteração. O executor atual já repetiu uma correção conhecida.
5. **Produzir N+2 a partir de N+1.** A versão promovida deve conduzir a mudança e entregar a candidata, os artefatos e a trilha de decisões para nova validação independente.

### Completar o nó WSL2 no protocolo

6. **Vincular a execução à atestação do host.** Definir como o Windows gera uma prova TPM com desafio fresco e como o verificador a vincula à sessão e ao checkpoint AFiR. Hoje o resultado é `NOT_VERIFIED`.
7. **Testar a troca P2P entre dois nós.** Distribuir um chunk GGUF e seu manifesto, verificar o CID no receptor e trocar recibos e checkpoints auditáveis offline.
