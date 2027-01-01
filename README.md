# Farolingo v2.1.0

Plataforma multiplataforma de estudo ativo, repetição espaçada (**FSRS**) e prática acelerada (**Speed Mental** estilo MatSpeed/Zetamac, Estudo Guiado, Múltipla Escolha, Cloze, Mapa Mental, Pares e Labs HTML/3D), funcionando **100% offline** e com sincronização opcional em nuvem (E2EE).

---

## ⬇️ Download Rápido — link direto no GitHub

### Linux — download rápido

[**Baixar Farolingo-Linux.deb**](https://github.com/IsaacMCampos/Farolingo/raw/9b519367d105425e05aff05aac28cf53e6d3bcbb/Farolingo-Linux.deb)<br>
[*Baixar versão portátil (.tar.gz)*](https://github.com/IsaacMCampos/Farolingo/raw/9b519367d105425e05aff05aac28cf53e6d3bcbb/Farolingo-Linux-x86_64.tar.gz)

| Plataforma | Botão de download |
| :--- | :--- |
| **Windows Desktop (x86_64)** | [**Baixar Farolingo-Desktop.exe**](https://github.com/IsaacMCampos/Farolingo/raw/9b519367d105425e05aff05aac28cf53e6d3bcbb/Farolingo-Desktop.exe) |
| **Linux (Debian / Ubuntu)** | [**Baixar Farolingo-Linux.deb**](https://github.com/IsaacMCampos/Farolingo/raw/9b519367d105425e05aff05aac28cf53e6d3bcbb/Farolingo-Linux.deb) |
| **Linux (Portátil x86_64)** | [**Baixar Farolingo-Linux-x86_64.tar.gz**](https://github.com/IsaacMCampos/Farolingo/raw/9b519367d105425e05aff05aac28cf53e6d3bcbb/Farolingo-Linux-x86_64.tar.gz) |
| **Android** | [**Baixar Farolingo-Android.apk**](https://github.com/IsaacMCampos/Farolingo/raw/36dad2570a0b21d5d1287514aaeda8455713b86c/Farolingo-Android.apk) — *versão anterior; APK atualizado pendente* |

Os downloads de Windows e Linux incluem a correção do login Google, a renderização de LaTeX em **Meus Materiais** e as melhorias do **Speed Mental** e da interface. O APK continua na versão anterior, sem essas mudanças.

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

## Atualização automática

A inicialização verifica o canal em `updates/latest.json` na Web/PWA e usa as
pontes nativas no Linux, Windows e Android. O pacote é baixado por HTTPS, tem
tamanho e SHA-256 conferidos antes da instalação. Falhas de rede mantêm o app
atual funcionando offline.

O manifesto versionado começa **vazio**: esta implementação não publica uma
release por conta própria. Para publicar uma nova versão, compile todos os alvos,
atenha-se ao `versionCode` do Android e use uma keystore externa:

```bash
npm run build:fallback
npm run build:exe
npm run build:linux
npm run build:apk
FAROLINGO_UPDATE_BASE_URL="https://raw.githubusercontent.com/IsaacMCampos/Farolingo/main" \
  npm run build:updates
```

Versionar os artefatos na branch `main` e publicar o `updates/latest.json`
gerado. O canal raw evita os redirects de releases que podem ser bloqueados por
CORS nos WebViews. A primeira versão que contém o updater precisa ser instalada uma vez;
as versões seguintes são atualizadas sem reinstalação manual. Linux e Windows
mantêm backup e restauram o executável anterior se o self-test falhar. No
Android, o sistema pode pedir confirmação ou permissão de fontes desconhecidas.

Detalhes e formato do manifesto estão em [`updates/README.md`](updates/README.md).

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
- `tests/run-tests.mjs` — Suíte automatizada completa (**93 testes** cobrindo FSRS, CSS, sincronização, segurança, renderização ReactDOM e binários).

---

## Como preparar uma atualização Android

Use um ambiente de build confiável, com JDK 11, Android SDK (plataforma `android-34` e Build Tools `34.0.0`), `rsvg-convert` e `zip`. Configure `ANDROID_SDK_ROOT` e as variáveis `FAROLINGO_ANDROID_KEYSTORE`, `FAROLINGO_ANDROID_KS_PASS` e, se o alias for diferente de `farolingo`, `FAROLINGO_ANDROID_KEY_ALIAS`. Use a **mesma keystore que assinou o APK público**. Não envie a senha ou a keystore pelo chat nem as inclua no Git.

```bash
npm ci
npm run build:apk
npm run verify
```

O build mantém o APK anterior se a compilação, a assinatura, a comparação de certificados ou a verificação de alinhamento falhar. Depois do build, confirme a atualização em um aparelho com `adb install -r Farolingo-Android.apk` sem desinstalar o app. Só então publique o APK e aponte o **Download Rápido** para o commit que contém o novo binário.

---

## Comandos de desenvolvimento

```bash
# Instalar dependências de build (esbuild)
npm install

# Rodar todos os 93 testes automatizados
npm test

# Recompilar o bundle file:// e verificar integridade
npm run verify

# Recompilar todos os alvos nativos (Web fallback + Windows .exe + Linux .deb/.tar.gz + Android .apk + testes)
npm run build:all
```
