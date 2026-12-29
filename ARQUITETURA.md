# Arquitetura do Farolingo

Este documento descreve a organização do código-fonte do **Farolingo** para facilitar a leitura, manutenção e evolução por qualquer pessoa desenvolvedora.

---

## 1. Visão Geral

O Farolingo funciona simultaneamente em **4 formatos**, mantendo **uma única base de código limpa e organizada** em ES Modules nativos (`js/`):

1. **Web / GitHub Pages (`http://` ou `https://`)**: carrega diretamente `<script type="module" src="js/main.js">`.
2. **Abertura direta sem servidor (`file:///.../index.html`)**: ao clicar duas vezes no `index.html` pelo Explorador de Arquivos do Windows/macOS/Linux, detecta automaticamente o protocolo `file:` e carrega `js/file-fallback.bundle.js` (evitando o bloqueio de CORS de `type="module"` dos navegadores).
3. **Aplicativo Desktop Nativo para Windows (`Farolingo-Desktop.exe`)**: executável portátil de arquivo único (`desktop/windows/farolingo_desktop.c`), sem janela de terminal, com ícone oficial na bandeja do sistema (System Tray), servidor local dual-stack (`localhost:45731` em IPv4 e IPv6) e abertura automática no **navegador padrão do Windows** (Firefox, Chrome, Brave, Opera ou Edge, sem nunca forçar ou alterar o navegador padrão). Encerra sozinho alguns segundos após fechar a última aba do Farolingo. Se estiver na mesma pasta dos arquivos `js/` e `css/`, reflete alterações no código-fonte na hora; se for copiado sozinho para a Área de Trabalho, roda a partir dos arquivos embutidos nele mesmo.
4. **Aplicativo Mobile para Android (`Farolingo-Android.apk`)**: pacote Android assinado (`v2` + `v3`, Android 7.0 a 15, código em `mobile/android/`) com servidor local `127.0.0.1`, banco offline IndexedDB, seletor nativo de arquivos (`.apkg`, `.pdf`, `.docx`, `.pptx`, fotos), exportação nativa, voz TTS do Android e suporte a microfone para pronúncia.

---

## 2. Mapa de Pastas e Módulos

```text
farolingo/
├── index.html                        # Carrega CSS, bibliotecas locais e <script type="module" src="js/main.js">
├── manifest.json                     # Manifesto PWA para instalação em Android, iOS e Desktop
├── sw.js                             # Service Worker para funcionamento 100% offline
├── icons/
│   └── icon.svg                      # Ícone vetorial oficial do aplicativo
├── package.json                      # Configura ES Modules ("type": "module") e `npm test`
├── tests/
│   └── run-tests.mjs                 # Suíte automatizada (<1s) cobrindo FSRS, carga, prova, férias, .apkg, Onigiri, etc.
├── css/
│   ├── tailwind.css                  # Utilitários base de layout
│   ├── base.css                      # Tipografia e estilos estruturais
│   ├── buttons.css                   # Botões táteis (.btn-duo-*)
│   ├── animations.css                # Microanimações discretas
│   ├── math.css                      # Ajustes para fórmulas KaTeX
│   ├── rich-content.css              # Tabelas, listas e mídia dentro dos cartões
│   └── theme.css                     # Modo escuro + variáveis dinâmicas de temas Anki/Onigiri
└── js/
    ├── env.js                        # Ponte explícita para bibliotecas locais (React, htm/jsx, Icons, JSZip)
    ├── main.js                       # Ponto de entrada que inicializa temas, PWA, rotas e interface
    ├── app.js                        # Casca principal: barra lateral, topo, Hoje, Sessão Rápida e modais globais
    │
    ├── core/                         # Regras puras de estudo (independentes da interface)
    │   ├── fsrs.js                   # Algoritmo de repetição espaçada (estabilidade, dificuldade, intervalos)
    │   ├── workload-balancer.js      # Priorização por fragilidade de memória e redistribuição de carga em N dias
    │   ├── exam-planner.js           # Modo "Data de Prova": plano regressivo garantindo ≥2 revisões até o exame
    │   ├── vacation-mode.js          # Modo Férias / Pausa: congela ofensiva e empurra fila sem avalanche
    │   ├── study-analytics.js        # Caderno de Pontos Fracos, evolução pessoal anual e quebra de cartão difícil
    │   ├── document-extractor.js     # Extração local no navegador de .pdf, .docx, .pptx, .txt e .md por capítulos
    │   ├── anki-compat.js            # Compatibilidade com temas/extensões do Anki e Onigiri (.ankiaddon, JSON, CSS, pycmd)
    │   ├── session-builder.js        # Montador das etapas da sessão (revisão, lacunas, pares contextuais, etc.)
    │   ├── autogenerate.js           # Conversor de resumos, pares e JSON de IA em cartões estruturados
    │   └── card-fields.js            # Limpeza, normalização e desduplicação de campos de cartão
    │
    ├── api/                          # Camada de persistência e rotas internas (/api/*)
    │   ├── storage.js                # Leitura/gravação assíncrona no IndexedDB
    │   ├── router.js                 # Roteador interno para `fetch('/api/...')`
    │   └── routes/
    │       ├── index.js              # Importa todas as rotas na ordem correta
    │       ├── 01-profile.js         # /api/bootstrap (mentor, carga, férias, provas, evolução) e /api/profile
    │       ├── 02-session.js         # /api/session (inclui quickMinutes=5|10|20 e weakOnly=1) e /api/session/answer
    │       ├── 03-autogenerate.js    # /api/autogenerate (criação rápida em lote)
    │       ├── 04-html-cards.js      # /api/html-cards (cartões HTML interativos)
    │       ├── 05-apkg.js            # /api/import-apkg e /api/decks/:id/export-apkg
    │       ├── 06-decks.js           # CRUD de baralhos e modo prova
    │       ├── 07-folders.js         # Criar, renomear, mover e excluir pastas hierárquicas (::)
    │       ├── 08-cards.js           # CRUD de cartões + /api/cards/search com filtros avançados
    │       ├── 09-sync.js            # Exportação e mesclagem de backups (.farolingo.json)
    │       ├── 12-media.js           # Armazenamento de imagens recortadas/oclusão
    │       ├── 13-workload.js        # /api/workload/settings, /redistribute e /undo
    │       └── 14-study-tools.js     # Rotas de Data de Prova, Modo Férias, Quebra de Cartão, Dica Rápida e Lote
    │
    ├── apkg/                         # Compatibilidade com pacotes Anki (.apkg via SQLite WebAssembly + JSZip)
    │   ├── apkg-import.js            # Importa notas, mídia (comprimindo imagens para WebP) e Note Types customizados
    │   └── apkg-export.js            # Exporta baralhos do Farolingo para .apkg
    │
    ├── services/
    │   ├── theme.js                  # Claro/Escuro + aplicação das paletas/larguras/fontes Anki & Onigiri
    │   ├── firebase-auth.js          # Login com Google, e-mail/senha e modo convidado local
    │   └── cloud-sync.js             # Sincronização em nuvem (Firestore) incluindo férias, planos de prova e mídia WebP
    │
    ├── utils/
    │   ├── image.js                  # Compressão automática para WebP (70–80% menor) e recorte (`cropImageDataUri`)
    │   ├── speech.js                 # Detecção automática de idioma por face + gravador de voz para pronúncia
    │   ├── pwa.js                    # Registro do Service Worker, estado offline e botão de instalação
    │   └── deck-tree.js              # Árvore de pastas (`Matéria::Assunto`) e formatação humana de datas
    │
    ├── components/                   # Modais e blocos reutilizáveis
    │   ├── workload-panel.js         # Painel de ritmo diário e redistribuição de sobrecarga
    │   ├── exam-date-modal.js        # Configuração de Data de Prova por pasta ou baralho
    │   ├── global-search-modal.js    # Busca Global (Ctrl+K) com filtros inteligentes e ações em lote
    │   ├── progress-overview.js      # Painel simples de Evolução Pessoal (constância anual + solidez por pasta)
    │   ├── image-cropper-modal.js    # Recorte rápido de imagem ao colar print (Ctrl+V) ou enviar foto
    │   ├── card-editor-modal.js      # Editor individual com colar+recortar imagem e quebra em 2 cartões
    │   ├── image-occlusion-builder.js# Construtor de Oclusão de Imagem com recorte integrado
    │   ├── html-sandbox-runner.js    # Executor seguro de HTML interativo + bridge Anki (`pycmd`, `Persistence`, CSS/JS)
    │   └── onboarding-modal.js       # Preferências em 3 abas: Estudo & Férias, Temas & Anki (Onigiri) e App Offline
    │
    └── views/                        # Telas principais da aplicação
        ├── guided-session-player.js  # Sessão de estudo (cronômetro rápido, gestos mobile, voz/idioma, ajuda em 3 erros)
        ├── decks-view.js             # Meus Baralhos (pastas, Data de Prova, importação .apkg e busca filtrada)
        ├── auto-generator-view.js    # Criar Cartões (resumo, IA, arquivo PDF/DOCX/PPTX/TXT e oclusão de imagem)
        ├── arena-view.js             # Praticar (exercícios por formato, pontos fracos e filtros)
        └── html-studio-view.js       # Estúdio Visual (cartões HTML interativos)
```

---

## 3. Como Rodar, Testar e Recompilar

1. **Abrir direto ou servir localmente**:
   - Você pode abrir `index.html` direto com duplo clique (`file://`), iniciar `Farolingo-Desktop.exe` no Windows, instalar `Farolingo-Android.apk` no celular ou rodar um servidor estático:
     ```bash
     python3 -m http.server 3002
     ```

2. **Executar a suíte de testes automatizados (<1s)**:
   ```bash
   npm test
   ```

3. **Atualizar os pacotes após editar arquivos em `js/` ou `css/`**:
   ```bash
   npm run build:fallback   # Atualiza js/file-fallback.bundle.js (abertura via file://)
   npm run build:exe        # Recompila Farolingo-Desktop.exe (Windows 64 bits)
   npm run build:apk        # Recompila e assina Farolingo-Android.apk (Android)
   npm run build:all        # Executa os três comandos acima em sequência
   ```
