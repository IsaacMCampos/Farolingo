/**
 * ============================================================================
 * FAROLINGO MOBILE — Compilador do Pacote Android (`.apk`)
 * Arquivo: mobile/android/build-apk.mjs
 * Como rodar: `npm run build:apk`
 * ============================================================================
 *
 * Gera os ícones multi-densidade do Android, empacota todos os arquivos web do
 * Farolingo em `assets/www/`, compila o código Java (`MainActivity` +
 * `LocalAssetServer`), converte para DEX (`d8`), alinha (`zipalign`) e assina
 * (`apksigner` v1+v2+v3) gerando `Farolingo-Android.apk` pronto para instalar.
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const OUT_APK = path.join(ROOT, 'Farolingo-Android.apk');

const JDK11_HOME = fs.existsSync('/usr/lib/jvm/jdk-11/bin/javac') ? '/usr/lib/jvm/jdk-11' : null;
const JAVAC_BIN = JDK11_HOME ? path.join(JDK11_HOME, 'bin/javac') : 'javac';
const TOOL_ENV = JDK11_HOME
  ? { ...process.env, JAVA_HOME: JDK11_HOME, PATH: `${JDK11_HOME}/bin:${process.env.PATH}` }
  : process.env;
const SDK_ROOT = process.env.ANDROID_SDK_ROOT || '/opt/android-sdk';
const ANDROID_JAR = path.join(SDK_ROOT, 'platforms/android-34/android.jar');
const BUILD_TOOLS = path.join(SDK_ROOT, 'build-tools/34.0.0');
const AAPT2 = path.join(BUILD_TOOLS, 'aapt2');
const D8 = path.join(BUILD_TOOLS, 'd8');
const ZIPALIGN = path.join(BUILD_TOOLS, 'zipalign');
const APKSIGNER = path.join(BUILD_TOOLS, 'apksigner');
const CORE_LAMBDA = path.join(BUILD_TOOLS, 'core-lambda-stubs.jar');
const keystorePath = process.env.FAROLINGO_ANDROID_KEYSTORE;
const keystorePass = process.env.FAROLINGO_ANDROID_KS_PASS;
const keyAlias = process.env.FAROLINGO_ANDROID_KEY_ALIAS || 'farolingo';

// Interrompe antes de compilar, sem alterar o APK publicado ou os arquivos de build.
const missing = [];
const requiredSdkFiles = [AAPT2, D8, ANDROID_JAR, ZIPALIGN, APKSIGNER, CORE_LAMBDA];
const missingSdkFiles = requiredSdkFiles.filter((file) => !fs.existsSync(file));
if (missingSdkFiles.length > 0) {
  missing.push(`Android SDK completo (plataforma 34 e Build Tools 34.0.0): ${missingSdkFiles.map((file) => path.basename(file)).join(', ')}`);
}
if (!keystorePath || !keystorePass) {
  missing.push('FAROLINGO_ANDROID_KEYSTORE e FAROLINGO_ANDROID_KS_PASS com a assinatura da distribuição anterior');
} else if (!fs.existsSync(keystorePath)) {
  missing.push('arquivo de keystore externa não encontrado');
}
if (!fs.existsSync(OUT_APK)) {
  missing.push('Farolingo-Android.apk anterior para verificar a continuidade da assinatura');
}
if (missing.length > 0) {
  throw new Error(`Pré-requisitos para atualizar o APK:\n- ${missing.join('\n- ')}`);
}

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'farolingo-apk-build-'));
process.on('exit', () => fs.rmSync(WORK, { recursive: true, force: true }));

function verifyApk(apk) {
  const output = execFileSync(APKSIGNER, ['verify', '--verbose', '--print-certs', apk], {
    encoding: 'utf8',
    env: TOOL_ENV,
  });
  const signers = Array.from(
    output.matchAll(/^Signer #\d+ certificate SHA-256 digest:\s*([0-9a-f]{64})\s*$/gim),
    ([, digest]) => digest.toLowerCase(),
  ).sort();
  if (signers.length === 0) {
    throw new Error('O apksigner não identificou o certificado do APK. O APK publicado não foi alterado.');
  }
  return { output, signers };
}

const previousApk = verifyApk(OUT_APK);

const nativeProvenanceHash = crypto.createHash('sha256');
for (const nativeFile of [
  path.join(__dirname, 'AndroidManifest.xml'),
  path.join(__dirname, 'src/app/farolingo/mobile/LocalAssetServer.java'),
  path.join(__dirname, 'src/app/farolingo/mobile/MainActivity.java'),
]) {
  nativeProvenanceHash.update(path.relative(ROOT, nativeFile));
  nativeProvenanceHash.update(fs.readFileSync(nativeFile));
}

// 1) Gera ícones mipmap nas densidades oficiais do Android
const resDir = path.join(WORK, 'res');
function generateResources() {
  const mipmaps = [
    ['mipmap-mdpi', 48],
    ['mipmap-hdpi', 72],
    ['mipmap-xhdpi', 96],
    ['mipmap-xxhdpi', 144],
    ['mipmap-xxxhdpi', 192],
  ];
  for (const [folder, px] of mipmaps) {
    const dir = path.join(resDir, folder);
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('rsvg-convert', [
      '-w',
      String(px),
      '-h',
      String(px),
      path.join(ROOT, 'icons/icon.svg'),
      '-o',
      path.join(dir, 'ic_launcher.png'),
    ]);
  }
  const xmlSrc = path.join(__dirname, 'res/xml/network_security_config.xml');
  if (fs.existsSync(xmlSrc)) {
    fs.mkdirSync(path.join(resDir, 'xml'), { recursive: true });
    fs.copyFileSync(xmlSrc, path.join(resDir, 'xml/network_security_config.xml'));
  }
}
generateResources();

// 2) Copia os arquivos web do Farolingo para assets/www/
const assetsRoot = path.join(WORK, 'assets');
const wwwDir = path.join(assetsRoot, 'www');
fs.mkdirSync(wwwDir, { recursive: true });

function copyIntoWww(relPosix) {
  const src = path.join(ROOT, relPosix);
  const dst = path.join(wwwDir, relPosix);
  if (!fs.existsSync(src)) return;
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      if (entry === 'file-fallback.bundle.js') continue;
      copyIntoWww(path.posix.join(relPosix, entry));
    }
  } else if (stat.isFile()) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

copyIntoWww('index.html');
copyIntoWww('google-auth-bridge.html');
copyIntoWww('manifest.json');
copyIntoWww('sw.js');
copyIntoWww('icons');
copyIntoWww('css');
copyIntoWww('js');

// 3) Compila recursos e DEX do código atual com o SDK completo
const unsignedUnalignedApk = path.join(WORK, 'unsigned-unaligned.apk');

function buildUnsignedApk() {
  const compiledResZip = path.join(WORK, 'compiled_res.zip');
  const genJavaDir = path.join(WORK, 'gen');
  fs.mkdirSync(genJavaDir, { recursive: true });

  execFileSync(AAPT2, ['compile', '--dir', resDir, '-o', compiledResZip], { stdio: 'inherit' });
  execFileSync(
    AAPT2,
    [
      'link',
      '-I',
      ANDROID_JAR,
      '--manifest',
      path.join(__dirname, 'AndroidManifest.xml'),
      '-A',
      assetsRoot,
      '--java',
      genJavaDir,
      '-0',
      '.wasm',
      '-0',
      '.png',
      '-0',
      '.webp',
      '-o',
      unsignedUnalignedApk,
      compiledResZip,
    ],
    { stdio: 'inherit' },
  );

  // 4) Compila o código Java e gera classes.dex
  const classesDir = path.join(WORK, 'classes');
  const dexDir = path.join(WORK, 'dex');
  fs.mkdirSync(classesDir, { recursive: true });
  fs.mkdirSync(dexDir, { recursive: true });

  const rJava = path.join(genJavaDir, 'app/farolingo/mobile/R.java');
  const javaSources = [
    rJava,
    path.join(__dirname, 'src/app/farolingo/mobile/LocalAssetServer.java'),
    path.join(__dirname, 'src/app/farolingo/mobile/MainActivity.java'),
  ];

  execFileSync(
    JAVAC_BIN,
    [
      '-Xlint:-options',
      '-source',
      '1.8',
      '-target',
      '1.8',
      '-bootclasspath',
      `${ANDROID_JAR}:${CORE_LAMBDA}`,
      '-encoding',
      'UTF-8',
      '-d',
      classesDir,
      ...javaSources,
    ],
    { stdio: 'inherit', env: TOOL_ENV },
  );

  function collectClassFiles(dir) {
    let out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) out.push(...collectClassFiles(p));
      else if (e.isFile() && p.endsWith('.class')) out.push(p);
    }
    return out;
  }

  execFileSync(
    D8,
    ['--lib', ANDROID_JAR, '--min-api', '24', '--output', dexDir, ...collectClassFiles(classesDir)],
    { stdio: 'inherit', env: TOOL_ENV },
  );

  // Adiciona classes.dex na raiz do APK
  execFileSync('zip', ['-q', '-j', unsignedUnalignedApk, path.join(dexDir, 'classes.dex')], {
    stdio: 'inherit',
  });
}
buildUnsignedApk();

// 5) Alinha em 4 bytes (zipalign) e assina (v1 + v2 + v3) com keystore persistente
//    (garante atualizações in-place `adb install -r` sem perder dados locais do Android!)
const alignedApk = path.join(WORK, 'aligned.apk');
execFileSync(ZIPALIGN, ['-p', '-f', '4', unsignedUnalignedApk, alignedApk], { stdio: 'inherit' });

const signedApk = path.join(WORK, 'signed.apk');

// Senha transmitida exclusivamente via variável de ambiente (nunca exposta em argv / ps)
execFileSync(
  APKSIGNER,
  [
    'sign',
    '--ks',
    keystorePath,
    '--ks-key-alias',
    keyAlias,
    '--ks-pass',
    'env:FAROLINGO_APKSIGNER_PASS',
    '--key-pass',
    'env:FAROLINGO_APKSIGNER_PASS',
    '--v1-signing-enabled',
    'true',
    '--v2-signing-enabled',
    'true',
    '--v3-signing-enabled',
    'true',
    '--out',
    signedApk,
    alignedApk,
  ],
  {
    stdio: 'inherit',
    env: { ...TOOL_ENV, FAROLINGO_APKSIGNER_PASS: keystorePass },
  },
);

const candidate = verifyApk(signedApk);
if (candidate.signers.join(',') !== previousApk.signers.join(',')) {
  throw new Error(
    'A assinatura não corresponde à do APK anterior. Use a keystore de distribuição original. ' +
      'O APK publicado não foi alterado.',
  );
}
execFileSync(ZIPALIGN, ['-c', '-p', '4', signedApk], { stdio: 'inherit' });

// Cria o arquivo temporário no mesmo filesystem do destino para trocar o APK
// atomicamente, e só depois de conferir assinatura e alinhamento.
const publishDir = fs.mkdtempSync(path.join(ROOT, '.farolingo-apk-'));
try {
  const stagedApk = path.join(publishDir, path.basename(OUT_APK));
  fs.copyFileSync(signedApk, stagedApk);
  fs.renameSync(stagedApk, OUT_APK);
} finally {
  fs.rmSync(publishDir, { recursive: true, force: true });
}

const parentWorkspace = path.resolve(ROOT, '..');
if (fs.existsSync(parentWorkspace) && parentWorkspace !== ROOT) {
  try {
    fs.copyFileSync(OUT_APK, path.join(parentWorkspace, 'Farolingo-Android.apk'));
  } catch {}
}

const sizeMb = (fs.statSync(OUT_APK).size / (1024 * 1024)).toFixed(2);
console.log(candidate.output.trim());
console.log(`✓ APK Android gerado e assinado com sucesso: Farolingo-Android.apk (${sizeMb} MB)!`);
console.log(`Proveniência nativa SHA-256: ${nativeProvenanceHash.digest('hex')}`);
