/**
 * ============================================================================
 * FAROLINGO DESKTOP — Compilador do Aplicativo Nativo Linux (`.deb` + `.tar.gz`)
 * Arquivo: desktop/linux/build-linux.mjs
 * Como rodar: `npm run build:linux`
 * ============================================================================
 *
 * Gera:
 *   1) `Farolingo-Linux.deb` — Instalador oficial para Ubuntu, Linux Mint,
 *      Debian, Pop!_OS, Zorin OS e derivados (menu de aplicativos + ícone).
 *   2) `Farolingo-Linux-x86_64.tar.gz` — Versão portátil universal (sem root)
 *      para Fedora, Arch, Manjaro, openSUSE, NixOS ou qualquer distro x86_64.
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const HEADER_ASSETS = path.join(__dirname, 'embedded_assets.h');
const OUT_DEB = path.join(ROOT, 'Farolingo-Linux.deb');
const OUT_TAR = path.join(ROOT, 'Farolingo-Linux-x86_64.tar.gz');

const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkgJson.version || '2.0.5';

function formatByteArray(buf, symbolName) {
  const chunks = [];
  for (let i = 0; i < buf.length; i += 24) {
    const slice = buf.subarray(i, Math.min(i + 24, buf.length));
    chunks.push('  ' + Array.from(slice, (b) => b.toString()).join(','));
  }
  return [
    `static const unsigned char ${symbolName}[] = {`,
    chunks.join(',\n') || '  0',
    '};',
    `static const size_t ${symbolName}_SIZE = ${buf.length}u;`,
  ].join('\n');
}

function collectWebFiles() {
  const files = [];

  function addFile(relPosix) {
    const full = path.join(ROOT, relPosix);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      files.push({ urlPath: '/' + relPosix, fullPath: full });
    }
  }

  function walkDir(relDir) {
    const absDir = path.join(ROOT, relDir);
    if (!fs.existsSync(absDir)) return;
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const nextRel = path.posix.join(relDir, entry.name);
      if (entry.isDirectory()) {
        walkDir(nextRel);
      } else if (entry.isFile()) {
        if (entry.name === 'file-fallback.bundle.js') continue;
        addFile(nextRel);
      }
    }
  }

  addFile('index.html');
  addFile('google-auth-bridge.html');
  addFile('manifest.json');
  addFile('sw.js');
  walkDir('icons');
  walkDir('css');
  walkDir('js');

  return files;
}

const assets = collectWebFiles();
const buildHash = crypto.createHash('sha256');
assets.forEach((asset) => {
  buildHash.update(asset.urlPath);
  buildHash.update(fs.readFileSync(asset.fullPath));
});
const BUILD_STAMP = buildHash.digest('hex').slice(0, 16);

const assetHeaderLines = [
  '/* Arquivo gerado automaticamente por desktop/linux/build-linux.mjs */',
  '#ifndef FAROLINGO_LINUX_EMBEDDED_ASSETS_H',
  '#define FAROLINGO_LINUX_EMBEDDED_ASSETS_H',
  '#include <stddef.h>',
  `#define FAROLINGO_BUILD_STAMP ${JSON.stringify(BUILD_STAMP)}`,
  '',
  'typedef struct {',
  '  const char *path;',
  '  const unsigned char *data;',
  '  size_t size;',
  '} EmbeddedAsset;',
  '',
];

assets.forEach((asset, idx) => {
  const buf = fs.readFileSync(asset.fullPath);
  assetHeaderLines.push(formatByteArray(buf, `ASSET_DATA_${idx}`));
});

assetHeaderLines.push('');
assetHeaderLines.push('static const EmbeddedAsset EMBEDDED_ASSETS[] = {');
assets.forEach((asset, idx) => {
  const size = fs.statSync(asset.fullPath).size;
  assetHeaderLines.push(`  { ${JSON.stringify(asset.urlPath)}, ASSET_DATA_${idx}, ${size}u },`);
});
assetHeaderLines.push('};');
assetHeaderLines.push(`static const size_t EMBEDDED_ASSETS_COUNT = ${assets.length}u;`);
assetHeaderLines.push('#endif');

fs.writeFileSync(HEADER_ASSETS, assetHeaderLines.join('\n'), 'utf8');

const tmpWork = fs.mkdtempSync(path.join(os.tmpdir(), 'farolingo-linux-build-'));
const binOut = path.join(tmpWork, 'farolingo');
let requiredGlibc = 'desconhecida';

function detectRequiredGlibc(binary) {
  const versionInfo = execFileSync('readelf', ['--version-info', binary], { encoding: 'utf8' });
  const versions = new Map();
  for (const match of versionInfo.matchAll(/GLIBC_(\d+)\.(\d+)(?:\.(\d+))?/g)) {
    const parts = [Number(match[1]), Number(match[2]), Number(match[3] || 0)];
    const key = parts.join('.');
    versions.set(key, parts);
  }
  if (versions.size === 0) throw new Error('Não foi possível determinar a versão mínima de GLIBC.');
  const sorted = [...versions.values()].sort((a, b) => {
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
    return 0;
  });
  return sorted.at(-1).join('.');
}

try {
  execFileSync(
    'gcc',
    ['-O2', '-Wall', '-Wextra', '-pthread', 'farolingo_linux.c', '-ldl', '-o', binOut],
    { cwd: __dirname, stdio: 'inherit' },
  );
  execFileSync('strip', ['-s', binOut], { stdio: 'inherit' });
  fs.chmodSync(binOut, 0o755);

  // Valida o binário ELF compilado em tempo real
  const selfTestOut = execFileSync(binOut, ['--self-test'], { encoding: 'utf8' });
  if (!selfTestOut.includes('FAROLINGO_LINUX_SELF_TEST_OK')) {
    throw new Error(`Self-test do binário Linux falhou: ${selfTestOut}`);
  }
  requiredGlibc = detectRequiredGlibc(binOut);

  // 1) Monta pacote .deb (Ubuntu / Mint / Debian / Pop!_OS / Zorin)
  const debRoot = path.join(tmpWork, 'deb-pkg');
  const debBinDir = path.join(debRoot, 'usr/bin');
  const debAppsDir = path.join(debRoot, 'usr/share/applications');
  const debIcon192Dir = path.join(debRoot, 'usr/share/icons/hicolor/192x192/apps');
  const debIcon512Dir = path.join(debRoot, 'usr/share/icons/hicolor/512x512/apps');
  const debIconSvgDir = path.join(debRoot, 'usr/share/icons/hicolor/scalable/apps');
  const debMetaDir = path.join(debRoot, 'DEBIAN');

  [debBinDir, debAppsDir, debIcon192Dir, debIcon512Dir, debIconSvgDir, debMetaDir].forEach((d) =>
    fs.mkdirSync(d, { recursive: true, mode: 0o755 }),
  );

  fs.copyFileSync(binOut, path.join(debBinDir, 'farolingo'));
  fs.chmodSync(path.join(debBinDir, 'farolingo'), 0o755);

  fs.copyFileSync(path.join(ROOT, 'icons/icon-192.png'), path.join(debIcon192Dir, 'farolingo.png'));
  fs.copyFileSync(path.join(ROOT, 'icons/icon-512.png'), path.join(debIcon512Dir, 'farolingo.png'));
  fs.copyFileSync(path.join(ROOT, 'icons/icon.svg'), path.join(debIconSvgDir, 'farolingo.svg'));

  const desktopEntry = [
    '[Desktop Entry]',
    'Version=1.0',
    'Type=Application',
    'Name=Farolingo',
    'GenericName=Repetição Espaçada e Flashcards',
    'Comment=Plataforma de estudo ativo, FSRS e pacotes Anki (.apkg)',
    'Exec=/usr/bin/farolingo %U',
    'Icon=farolingo',
    'Terminal=false',
    'Categories=Education;Science;',
    'StartupWMClass=Farolingo',
    'Keywords=anki;flashcards;fsrs;estudo;memorizacao;',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(debAppsDir, 'farolingo.desktop'), desktopEntry, { mode: 0o644 });

  const installedKb = Math.ceil(fs.statSync(binOut).size / 1024) + 64;
  const controlContent = [
    'Package: farolingo',
    `Version: ${VERSION}`,
    'Section: education',
    'Priority: optional',
    'Architecture: amd64',
    `Installed-Size: ${installedKb}`,
    'Maintainer: Farolingo <suporte@farolingo.app>',
    `Depends: libc6 (>= ${requiredGlibc})`,
    'Recommends: libwebkit2gtk-4.1-0 | libwebkit2gtk-4.0-37, libgtk-3-0',
    'Description: Farolingo - Estudo ativo e repeticao espacada (FSRS + Anki)',
    ' Aplicativo nativo de flashcards, repeticao espacada FSRS, oclusao de imagem,',
    ' pacotes .apkg e sincronizacao em tempo real entre PC e celular.',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(debMetaDir, 'control'), controlContent, { mode: 0o644 });

  execFileSync('dpkg-deb', ['--build', '--root-owner-group', '-Zxz', debRoot, OUT_DEB], {
    stdio: 'pipe',
  });

  // 2) Monta pacote portátil universal .tar.gz (qualquer distribuição Linux x86_64)
  const portParent = path.join(tmpWork, 'portable');
  const portDir = path.join(portParent, 'Farolingo-Linux');
  fs.mkdirSync(portDir, { recursive: true });

  fs.copyFileSync(binOut, path.join(portDir, 'farolingo'));
  fs.chmodSync(path.join(portDir, 'farolingo'), 0o755);
  fs.copyFileSync(path.join(ROOT, 'icons/icon-512.png'), path.join(portDir, 'farolingo.png'));

  const shortcutScript = [
    '#!/usr/bin/env bash',
    'set -e',
    'DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"',
    'pkill -x farolingo 2>/dev/null || true',
    'pkill -f "[F]arolingo/ChromiumProfile" 2>/dev/null || true',
    'sleep 0.25',
    'rm -rf "$HOME/.local/share/Farolingo/ChromiumProfile/Default/Cache" \\',
    '       "$HOME/.local/share/Farolingo/ChromiumProfile/Default/Code Cache" \\',
    '       "$HOME/.local/share/Farolingo/ChromiumProfile/Default/GPUCache" \\',
    '       "$HOME/.local/share/Farolingo/ChromiumProfile/Default/Service Worker" \\',
    '       "$HOME/.local/share/Farolingo/WebKitCache" 2>/dev/null || true',
    'mkdir -p "$HOME/.local/bin" "$HOME/.local/share/applications" "$HOME/.local/share/icons/hicolor/512x512/apps"',
    'rm -f "$HOME/.local/bin/farolingo"',
    'cp -f "$DIR/farolingo" "$HOME/.local/bin/farolingo"',
    'chmod +x "$HOME/.local/bin/farolingo"',
    'cp -f "$DIR/farolingo.png" "$HOME/.local/share/icons/hicolor/512x512/apps/farolingo.png"',
    'cat > "$HOME/.local/share/applications/farolingo.desktop" <<EOF',
    '[Desktop Entry]',
    'Version=1.0',
    'Type=Application',
    'Name=Farolingo',
    'Comment=Plataforma de estudo ativo e repetição espaçada (FSRS + Anki)',
    'Exec=$HOME/.local/bin/farolingo',
    'Icon=$HOME/.local/share/icons/hicolor/512x512/apps/farolingo.png',
    'Terminal=false',
    'Categories=Education;Science;',
    'StartupWMClass=Farolingo',
    'EOF',
    'chmod +x "$HOME/.local/share/applications/farolingo.desktop"',
    'echo "✓ Atalho do Farolingo instalado no menu de aplicativos do seu Linux!"',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(portDir, 'instalar-atalho.sh'), shortcutScript, { mode: 0o755 });

  const readmeTxt = [
    'FAROLINGO DESKTOP PARA LINUX (x86_64)',
    '=====================================',
    '',
    'Como abrir imediatamente (sem precisar de sudo):',
    '  ./farolingo',
    '',
    'Como adicionar ao menu de aplicativos do sistema (opcional, sem sudo):',
    '  ./instalar-atalho.sh',
    '',
    'Observacao para janela nativa GTK/WebKit:',
    '  - Ubuntu/Debian/Mint: sudo apt install libwebkit2gtk-4.1-0 (ou libwebkit2gtk-4.0-37)',
    '  - Fedora:             sudo dnf install webkit2gtk4.1',
    '  - Arch/Manjaro:       sudo pacman -S webkit2gtk-4.1',
    '  (Caso nao tenha WebKit2GTK instalado, o Farolingo abre automaticamente',
    '   em janela dedicada sem abas usando Chrome/Chromium/Brave/Edge).',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(portDir, 'LEIA-ME.txt'), readmeTxt, 'utf8');

  execFileSync('tar', ['-czf', OUT_TAR, '-C', portParent, 'Farolingo-Linux'], { stdio: 'inherit' });

  // Espelha automaticamente na raiz do workspace (/home/user) caso exista!
  const parentWorkspace = path.resolve(ROOT, '..');
  if (fs.existsSync(parentWorkspace) && parentWorkspace !== ROOT) {
    try {
      fs.copyFileSync(OUT_DEB, path.join(parentWorkspace, 'Farolingo-Linux.deb'));
      fs.copyFileSync(OUT_TAR, path.join(parentWorkspace, 'Farolingo-Linux-x86_64.tar.gz'));
    } catch {}
  }
} finally {
  if (fs.existsSync(HEADER_ASSETS)) fs.unlinkSync(HEADER_ASSETS);
  fs.rmSync(tmpWork, { recursive: true, force: true });
}

const debMb = (fs.statSync(OUT_DEB).size / (1024 * 1024)).toFixed(2);
const tarMb = (fs.statSync(OUT_TAR).size / (1024 * 1024)).toFixed(2);
console.log(
  `✓ Aplicativos Linux gerados: Farolingo-Linux.deb (${debMb} MB) e Farolingo-Linux-x86_64.tar.gz (${tarMb} MB, ${assets.length} arquivos; GLIBC >= ${requiredGlibc})!`,
);
