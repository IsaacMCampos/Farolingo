# Farolingo v2.1.0

Plataforma multiplataforma de estudo ativo, repetição espaçada (**FSRS**) e prática acelerada (**Speed Mental** estilo MatSpeed/Zetamac, Estudo Guiado, Múltipla Escolha, Cloze, Mapa Mental, Pares e Labs HTML/3D), funcionando **100% offline** e com sincronização opcional em nuvem (E2EE).

---

## ⬇️ Download direto no GitHub

### Linux — download rápido

[**Baixar Farolingo-Linux.deb**](https://github.com/IsaacMCampos/Farolingo/raw/36dad2570a0b21d5d1287514aaeda8455713b86c/Farolingo-Linux.deb)<br>
[*Baixar versão portátil (.tar.gz)*](https://github.com/IsaacMCampos/Farolingo/raw/36dad2570a0b21d5d1287514aaeda8455713b86c/Farolingo-Linux-x86_64.tar.gz)

| Plataforma | Botão de download |
| :--- | :--- |
| **Windows Desktop** | [**Baixar Farolingo-Desktop.exe**](Farolingo-Desktop.exe?raw=true) |
| **Linux (Debian / Ubuntu)** | [**Baixar Farolingo-Linux.deb**](https://github.com/IsaacMCampos/Farolingo/raw/36dad2570a0b21d5d1287514aaeda8455713b86c/Farolingo-Linux.deb) |
| **Linux (Portátil x86_64)** | [**Baixar Farolingo-Linux-x86_64.tar.gz**](https://github.com/IsaacMCampos/Farolingo/raw/36dad2570a0b21d5d1287514aaeda8455713b86c/Farolingo-Linux-x86_64.tar.gz) |
| **Android** | [**Baixar Farolingo-Android.apk**](Farolingo-Android.apk?raw=true) — *artefato anterior; recompilação pendente* |

Os links do Linux baixam diretamente os arquivos versionados no commit com a correção.

---

## Plataformas incluídas neste repositório

| Plataforma | Arquivo / Caminho | Como usar |
| :--- | :--- | :--- |
| **Web / PWA / GitHub Pages** | `index.html` + `sw.js` | Basta servir a raiz do repositório (ou abrir `index.html` direto via `file://`). |
| **Linux (Portátil x86_64)** | `Farolingo-Linux-x86_64.tar.gz` | Extraia e rode `./Farolingo-Linux/instalar-atalho.sh`. |
| **Linux (Debian / Ubuntu)** | `Farolingo-Linux.deb` | Instale com `sudo dpkg -i Farolingo-Linux.deb`. |
| **Windows Desktop** | `Farolingo-Desktop.exe` | Executável nativo Win32 + WebView2 embutido (sem instalador externo). |
| **Android** | `Farolingo-Android.apk` | APK assinado (v2/v3) com servidor local e backup nativo. |

---

## Estrutura do projeto

- `index.html`, `manifest.json`, `sw.js`, `google-auth-bridge.html`, `firestore.rules` — Entrada Web/PWA, Service Worker offline e regras Firebase.
- `css/` — Estilos estáticos (`tailwind.css`, `theme.css`, `math.css`, `rich-content.css`, etc.) e KaTeX local (`css/vendor/`).
- `js/` — Módulos ES nativos sem necessidade de bundler em desenvolvimento:
  - `js/core/` — Motores FSRS, Speed Mental (`mental-speed-engine.js`), dicas inteligentes, extrator de documentos, Anki/Onigiri compat e Master Prompt.
  - `js/api/` — Roteador local offline (`/api/*`), armazenamento resiliente IndexedDB + Snapshots de segurança.
  - `js/views/` & `js/components/` — Interface completa em React + `htm` (`Hoje`, `Meus Baralhos`, `Praticar`, `Speed Mental`, `Criar Cartões`, `Estúdio HTML`, `Meus Materiais`, `Estatísticas`, `Onigiri Bento`).
  - `js/services/` — Autenticação, Cloud Sync E2EE (AES-256-GCM) e Relay em tempo real.
- `desktop/linux/` — Código C/GTK + WebKit2GTK e script `build-linux.mjs`.
- `desktop/windows/` — Código C/Win32 + WebView2 e script `build-exe.mjs`.
- `mobile/android/` — Código Java Android (`MainActivity`, `LocalAssetServer`) e script `build-apk.mjs`.
- `scripts/` — Gerador do bundle `file://` e verificador de integridade.
- `tests/run-tests.mjs` — Suíte automatizada completa (**77 testes** cobrindo FSRS, CSS, sincronização, segurança, renderização ReactDOM e binários).

---

## Comandos de desenvolvimento

```bash
# Instalar dependências de build (esbuild)
npm install

# Rodar todos os 77 testes automatizados
npm test

# Recompilar o bundle file:// e verificar integridade
npm run verify

# Recompilar todos os alvos nativos (Web fallback + Windows .exe + Linux .deb/.tar.gz + Android .apk + testes)
npm run build:all
```
