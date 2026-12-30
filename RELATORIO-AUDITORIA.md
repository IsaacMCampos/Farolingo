# RELATÓRIO DE AUDITORIA — Farolingo

**Data:** 29/12/2026 (UTC)  
**Repositório:** `/home/user/Farolingo`  
**Branch:** `arena/a5b1e055-farolingo`  
**Base:** `0f5a152c066433b1b4e374b3dc28c445bb73358c`  
**Versão:** `2.1.0`  
**Natureza:** auditoria F-01–F-20 com correções na árvore de trabalho; nenhum commit novo foi criado.

---

## 1. Resumo executivo

A auditoria foi concluída com correções nos fluxos de identidade, importação/exportação, integridade referencial, backup, sandbox, CSP, relay e compilações. A suíte atual contém **89 casos** e o `npm run verify` validou **132 recursos offline**, a versão `2.1.0` e os sandboxes isoladas.

Principais resultados:

- A mesclagem deixa de usar título, slug ou `legacyUid` como identidade canônica quando existem UIDs diferentes. Caminhos exatos são usados somente como alternativa legada não ambígua.
- `Foo` e `foo` permanecem separados. Dois baralhos com o mesmo caminho e UIDs diferentes também são preservados; reimportação pelo mesmo UID é idempotente.
- Importações rejeitam referências de baralho inexistente ou conflitante, UIDs duplicados e caminhos ambíguos antes de mutar o estado. O modal ZIP não descarta mais UIDs nem ignora arquivos JSON inválidos.
- Cartões órfãos e revisões conflitantes são preservados em quarentena, sem duplicar registros em mesclagens repetidas. O backup completo rejeita referências inválidas sem mutar o estado.
- Cloze múltipla gera UIDs estáveis e distintos para os cartões-irmãos, mantendo o mesmo `note_id`.
- Sandbox, CSP, E2EE dos novos backups, pareamento manual do relay e proteções de origem nos servidores nativos receberam mitigações no código. Os testes reais de navegador, WebView, Firebase, broker e dispositivos ainda são limitados pelos recursos do ambiente.

**Resultado dos builds:** o Linux foi recompilado e seu autoteste passou com `assets=132`; o Windows também foi recompilado com `132` arquivos e validado estaticamente como PE x86-64/Windows GUI. O APK **não foi recompilado**: o SDK Android 34 completo e a keystore externa não estão disponíveis, e os downloads oficiais foram bloqueados pelo ambiente. O APK anterior foi preservado. A compilação Windows usou uma toolchain temporária Zig 0.13 para suprir o MinGW ausente; isso não substitui testes em Windows/WebView2 nem em Android.

---

## 2. Verificações executadas

| Comando/resultado | Situação |
|---|---|
| `npm test` | **89/89 testes passaram** |
| `npm run verify` | **Aprovado**: build do fallback, **132 recursos offline**, versão `2.1.0` alinhada, sandboxes isoladas e suíte completa |
| `node --check` nos módulos alterados | **Aprovado** |
| `git diff --check` | **Aprovado** |
| `npm run build:linux` | **Aprovado**: DEB e tarball recompilados com **132 arquivos** |
| Linux `--self-test` no tarball e no binário extraído do DEB | `FAROLINGO_LINUX_SELF_TEST_OK ... assets=132` |
| `Farolingo-Linux.deb` | `Version: 2.1.0`; `Depends: libc6 (>= 2.34.0)` |
| `readelf` no binário Linux extraído | maior símbolo de requisito observado: `GLIBC_2.34` |
| `npm run build:exe` | **Aprovado com toolchain temporária**: EXE de 6,34 MB, **132 arquivos**, PE x86-64 e subsistema Windows GUI; SHA-256 `8ad0df246f2f9d7d0607f4638e0c18c310f4f9237ce14dbfc7b364577ffdb65c` |
| `npm run build:apk` | **Bloqueado (exit 1)**: SDK completo ausente; nenhum APK novo gerado |

Os resultados de navegador/DOM real, Firebase/Firestore, OAuth remoto, broker MQTT/WebSocket real, Android e Windows não foram confundidos com os testes Node e locais.

---

## 3. Quadro F-01–F-20

| ID | Estado atual | Evidência e limitação |
|---|---|---|
| **F-01** | **Corrigido no núcleo e testado localmente** | `state-merge.js` usa UID canônico; título, slug e `legacyUid` não são alternativa de fusão. Testes 83 e 89 cobrem UIDs distintos com aliases comuns. |
| **F-02** | **Corrigido para os invariantes testados** | IDs e slugs únicos, pastas vazias preservadas e órfãos de cartões/revisões em quarentena. Testes 80, 83 e 89. Estados corrompidos com duplicidade já existente continuam exigindo migração explícita. |
| **F-03** | **Mitigado no roteador local** | Token efêmero obrigatório, perfil com lista de permissões e desfazer/consolidação protegidos. Testes 71, 78 e 84. Firebase/autorização remota não foi testada. |
| **F-04** | **Corrigido** | Rotas validam o baralho de destino e o roteador valida integridade e reversão. Testes 84 e 88, inclusive rejeição sem mutação. |
| **F-05** | **Corrigido** | FSRS, datas civis e Férias rejeitam valores inválidos sem mutação. Teste 82. |
| **F-06** | **Corrigido para JSON hierárquico e backup completo** | Caminhos exatos, UIDs preservados, mesmo caminho com UIDs distintos, ZIP sem perda silenciosa e backup `farolingo-backup-v1`. Testes 85, 88 e 89. O JSON hierárquico continua sendo um formato de baralhos, não substituto do backup completo. |
| **F-07** | **Parcial; DOM/mXSS aberto** | Sanitização estrutural e lista de permissões passaram no teste 67. Não há Chromium/Firefox/WebView para provar ausência de mXSS ou execução em DOM real. |
| **F-08** | **Parcial; cobertura de recursos/DOM aberta** | URLs, CSS e HTML recebem lista de permissões e CSP. `srcset`, `image-set`, rede e reanálise de DOM ainda precisam de testes em navegador real. |
| **F-09** | **Mitigado e testado localmente** | O executor exige iframe exato, origem opaca `null`, canal e envelope válidos; revisões automáticas não confiam no conteúdo da mensagem. Teste 86. Escape em navegador/WebView real continua aberto. |
| **F-10** | **Mitigado; pareamento manual** | O segredo fica em memória, chaves legadas são removidas, a sessão inclui segredo/dispositivo e a rotação reinicia o canal. A interface não promete sincronização automática. Dois aparelhos/relay real ainda não foram testados. |
| **F-11** | **Mitigado em testes determinísticos; broker real aberto** | Fragmentos têm identidade de dispositivo/pacote, remontação valida metadados e replay/colisão é rejeitado. Teste 79. Não há teste contra broker MQTT/WebSocket real. |
| **F-12** | **Parcialmente corrigido** | O limite de linhas é rejeitado antes da importação parcial e os tamanhos declarados de ZIP/mídia são verificados. Teste 81. Streaming, bombas ZIP e pico de memória em dispositivos continuam abertos. |
| **F-13** | **Linux recompilado e paridade de recursos resolvida** | A causa era um artefato desatualizado: o probe do binário antigo da árvore não encontrou `js/utils/sandbox-message.js`, novo na correção da auditoria, embora os demais módulos novos já estivessem presentes. O collector atual inclui a path; o build novo e os self-tests do tarball/DEB confirmam **132 assets**. DEB declara GLIBC 2.34. |
| **F-14** | **Remediação iniciada; histórico/rotação abertos** | Os dois JKS estão marcados como removidos na árvore de trabalho e o build exige armazenamento de chaves externo por variável de ambiente. O histórico Git ainda contém as chaves. A keystore de release não foi fornecida e `apksigner`/SDK estão ausentes, então assinatura e rotação continuam sem validação. |
| **F-15** | **Proteção estática aplicada; APK bloqueado** | `build-apk.mjs` falha sem SDK completo e proíbe reutilizar APK/DEX antigo. O SDK Android 34, `javac`, `zipalign` e `apksigner` estão ausentes; os downloads oficiais estão bloqueados e as variáveis de keystore não estão configuradas. O APK antigo foi preservado. |
| **F-16** | **Mitigado estaticamente + builds Linux/Windows** | Cabeçalhos `Origin`/`Fetch Metadata`, `Host` e caminhos codificados recebem proteções nos servidores. Teste 59, autoteste Linux e inspeção PE do EXE passaram. Testes em navegador/WebView real nos dois alvos ainda estão pendentes. |
| **F-17** | **Mitigado estaticamente; dispositivo aberto** | `MainActivity` verifica a origem local antes de liberar microfone. Não há teste em Android real/WebView. |
| **F-18** | **Mitigado no código; regras Firestore abertas** | Novos backups na nuvem exigem senha-mestra E2EE e a senha fica apenas em memória; legados somente leem. Teste 70. Regras Firestore/emulador e recuperação de senha não foram validados. |
| **F-19** | **Corrigido estaticamente** | A CSP elimina `unsafe-inline`/`blob:` de script e restringe `frame-src`/`object-src`; a sandbox tem CSP própria. Teste 87. Injeção em navegador real não foi executada. |
| **F-20** | **Mitigado estaticamente; atualização offline real aberta** | A instalação usa `Promise.all`, cache pendente, promoção de cache e `cache.put` aguardado. Testes estáticos 57/58; atualização em navegador real ainda pendente. |

---

## 4. Correções funcionais detalhadas

### 4.1 Identidade e mesclagem

- `js/core/state-merge.js`: UID é a chave canônica de baralhos, cartões, materiais, lixeira e revisões. Aliases legados são metadados, não chaves de fusão.
- `js/core/state-integrity.js`: valida IDs, UIDs e referências, quarentena órfãos e unifica quarentenas sem duplicar na mesma identidade.
- `js/core/backup.js`: exporta/importa envelope completo versionado e recusa referências inválidas.
- Testes 83 e 89 verificam aliases compartilhados, `Foo`/`foo`, órfãos, conflitos de `card_id`/`card_uid` e idempotência da segunda mesclagem.

### 4.2 Importação e exportação

- `js/core/json-deck-importer.js`: agrupamento por UID/caminho exato; preservação de `uid`, `cardUid`, `card_uid` e metadados de baralho; validação opcional de referências usada pelas rotas.
- Mesmos caminhos com UIDs diferentes geram nós distintos; `Foo`/`foo` não são normalizados para a mesma chave.
- `js/components/json-deck-import-modal.js`: pré-visualização usa chaves exatas e o ZIP preserva UID/ID legado; arquivo inválido aborta a importação em vez de ser ignorado.
- `js/api/routes/17-json-decks.js`: rejeita UIDs duplicados/ambíguos e referências inválidas antes da escrita; reimportação pelo UID atualiza sem duplicar.
- `js/core/anki-power-features.js`: irmãos de Cloze recebem `uid::cloze-N`, preservando o `note_id` compartilhado.
- Teste 88 executa exportação/leitura, Cloze, colisão de UID, rota real, reimportação, capitalização exata e caminho ambíguo.

### 4.3 Rotas e integridade

- Rotas `04`, `07`, `08`, `10`, `17` e `18` validam o baralho de destino, usam caminho exato e evitam escolher arbitrariamente o primeiro baralho quando há duplicidade.
- `js/api/router.js` mantém ponto de restauração/reversão e valida o estado depois da rota; respostas de erro não deixem alterações persistidas.
- Testes 84, 88 e 89 cobrem referências inexistentes, tokens inválidos, backup inválido e ausência de mutação.

---

## 5. Limites que permanecem abertos

1. **Navegador/DOM:** não há teste real de `innerHTML`, `DOMParser`, mXSS, CSP, iframes ou requisições de rede.
2. **Relay/Firebase:** não há teste de ponta a ponta com dois dispositivos, broker real, emulador do Firestore, OAuth remoto ou regras de autorização.
3. **APKG/memória:** limites funcionais foram testados, mas não há medição de pico de memória com bombas ZIP/SQLite/zstd em PWA/Android.
4. **Nativos:** Linux e Windows foram recompilados e validados localmente/estaticamente; Android continua bloqueado por SDK completo e keystore externa. O EXE não foi executado em Windows/WebView2 e o APK não foi instalado em dispositivo.
5. **Artefatos:** Linux DEB/tar e Windows EXE são novos e contêm 132 recursos; `Farolingo-Android.apk` permanece histórico porque a compilação não foi concluída.
6. **Chaves:** remoção dos JKS da árvore de trabalho não apaga o histórico Git nem rotaciona as chaves de lançamento.

Esses itens não devem ser interpretados como vulnerabilidades exploradas; são limites explícitos de evidência e validação.

---

## 6. Conclusão

Os defeitos centrais de identidade, perda de dados em JSON, referências órfãs e mutação em importações inválidas receberam correções com regressões funcionais. A base atual passa na suíte local e na verificação de integridade. Linux e Windows foram recompilados; a publicação Android ainda exige SDK 34, keystore externa e validação de assinatura/instalação. Testes em navegador/dispositivos/broker e tratamento do histórico de chaves continuam pendentes.
