/**
 * ============================================================================
 * FAROLINGO — Canal de Sincronização Instantânea Criptografada (Ponta a Ponta)
 * Arquivo: js/services/realtime-relay.js
 * ============================================================================
 *
 * Sincroniza Desktop (.exe / Web) e Mobile (.apk) em tempo real (< 1s) sempre
 * que o usuário estiver conectado na mesma conta, mesmo quando o Cloud Firestore
 * não estiver habilitado no projeto Firebase:
 *
 *   1. Criptografia Ponta a Ponta (AES-256-GCM via WebCrypto):
 *      - O tópico e a chave AES-256 são derivados criptograficamente do `uid`
 *        autenticado + e-mail canônico da conta. Apenas os aparelhos autenticados
 *        do próprio usuário conseguem ler ou validar os pacotes.
 *   2. Transporte MQTT 3.1.1 sobre WebSocket TLS (`wss://`):
 *      - Mantém conexão persistente leve para entrega instantânea ao vivo e
 *        grava blocos criptografados retidos (`RETAIN = 1`, 20 KB por bloco) para
 *        sincronizar mesmo quando um aparelho edita agora e o outro abre depois.
 *   3. Canal Direto P2P WebRTC (`RTCDataChannel`):
 *      - Quando dois aparelhos estão abertos ao mesmo tempo, transfere também
 *        anexos grandes (ex.: PDFs de vários MB em "Meus Materiais") diretamente
 *        entre Desktop e Celular.
 */

import { registerOnAG } from '../env.js';
import { normalizeAccountEmail } from '../api/storage.js';

const RELAY_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
];

const CHUNK_RAW_BYTES = 18_000; // <= 20 KB após IV + tag GCM (dentro do limite retido do broker)
const MAX_RELAY_CHUNKS = 1024; // teto explícito para metadados e orçamento de memória
const RELAY_PROTOCOL_VERSION = 2;
const RELAY_DEVICE_HEADER_FLAG = 0x80;
const RELAY_PACKET_HEADER_FLAG = 0x40;
const RELAY_PACKET_ID_BYTES = 16;
const RELAY_MAX_DEVICE_BYTES = 1024;
const MAX_INLINE_MATERIAL_BASE64_CHARS = 360_000; // ~270 KB inline; maiores vão via P2P/Firestore
const P2P_SLICE_CHARS = 48_000;
const PING_INTERVAL_MS = 25_000;

/* ------------------------- Utilitários Binários & MQTT 3.1.1 ------------------------- */

export function encodeMqttVarLen(len) {
  const bytes = [];
  let n = len >>> 0;
  do {
    let digit = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) digit |= 0x80;
    bytes.push(digit);
  } while (n > 0);
  return new Uint8Array(bytes);
}

function encodeMqttString(str) {
  const utf8 = new TextEncoder().encode(str);
  const out = new Uint8Array(2 + utf8.length);
  out[0] = (utf8.length >>> 8) & 0xff;
  out[1] = utf8.length & 0xff;
  out.set(utf8, 2);
  return out;
}

function concatBytes(...arrays) {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

/** Codifica deviceId sem permitir que `/`, `#` ou `+` mudem a estrutura do tópico. */
function encodeRelayDeviceTopic(deviceId) {
  const bytes = new TextEncoder().encode(String(deviceId || ''));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Tópicos v2 são isolados por aparelho; revisão e packetId ficam autenticados no payload. */
export function getRelayPacketTopics(baseTopic, deviceId) {
  const deviceSegment = encodeRelayDeviceTopic(deviceId);
  return {
    meta: `${baseTopic}/v2/meta/${deviceSegment}`,
    chunkPrefix: `${baseTopic}/v2/c/${deviceSegment}`,
    chunk: (idx) => `${baseTopic}/v2/c/${deviceSegment}/${idx}`,
  };
}

function relayPacketKey(deviceId, rev, packetId = '') {
  return JSON.stringify([String(deviceId || 'legacy'), Number(rev), String(packetId || '')]);
}

function revisionDeviceKey(deviceId) {
  return deviceId ? `device:${deviceId}` : 'legacy:unknown';
}

export function buildMqttConnectPacket(clientId, keepAliveSec = 45) {
  const proto = encodeMqttString('MQTT');
  const flagsAndKeepAlive = new Uint8Array([
    0x04, // MQTT 3.1.1
    0x02, // Clean Session
    (keepAliveSec >>> 8) & 0xff,
    keepAliveSec & 0xff,
  ]);
  const cid = encodeMqttString(clientId);
  const body = concatBytes(proto, flagsAndKeepAlive, cid);
  return concatBytes(new Uint8Array([0x10]), encodeMqttVarLen(body.length), body);
}

let nextPublishPacketId = 1;

export function buildMqttSubscribePacket(packetId, topicFilter, qos = 1) {
  const pid = new Uint8Array([(packetId >>> 8) & 0xff, packetId & 0xff]);
  const topic = encodeMqttString(topicFilter);
  const qosByte = new Uint8Array([qos & 0x01]);
  const body = concatBytes(pid, topic, qosByte);
  return concatBytes(new Uint8Array([0x82]), encodeMqttVarLen(body.length), body);
}

export function buildMqttPublishPacket(topic, payloadBytes, retain = false) {
  const topicBytes = encodeMqttString(topic);
  if (retain) {
    // QoS 1 + RETAIN (`0x33`) garante replicação imediata em todos os nós do cluster MQTT
    const pidVal = (nextPublishPacketId++ & 0x7fff) || 1;
    const pidBytes = new Uint8Array([(pidVal >>> 8) & 0xff, pidVal & 0xff]);
    const body = concatBytes(topicBytes, pidBytes, payloadBytes);
    return concatBytes(new Uint8Array([0x33]), encodeMqttVarLen(body.length), body);
  }
  const body = concatBytes(topicBytes, payloadBytes);
  return concatBytes(new Uint8Array([0x30]), encodeMqttVarLen(body.length), body);
}

export function buildMqttPubackPacket(packetId) {
  return new Uint8Array([0x40, 0x02, (packetId >>> 8) & 0xff, packetId & 0xff]);
}

/**
 * Decodifica pacotes MQTT 3.1.1 acumulados em um buffer de stream binário.
 * Retorna `{ packets, remaining }` para lidar com pacotes únicos ou múltiplos no mesmo frame.
 */
export function parseMqttStream(bufferBytes) {
  const packets = [];
  let offset = 0;

  while (offset + 2 <= bufferBytes.length) {
    const firstByte = bufferBytes[offset];
    const packetType = firstByte >>> 4;
    const flags = firstByte & 0x0f;

    let multiplier = 1;
    let bodyLen = 0;
    let lenPos = offset + 1;
    let completeLenHeader = false;

    while (lenPos < bufferBytes.length) {
      const encodedByte = bufferBytes[lenPos++];
      bodyLen += (encodedByte & 0x7f) * multiplier;
      if ((encodedByte & 0x80) === 0) {
        completeLenHeader = true;
        break;
      }
      multiplier *= 128;
      if (multiplier > 128 * 128 * 128) {
        // Pacote malformado: descarta buffer
        return { packets, remaining: new Uint8Array(0) };
      }
    }

    if (!completeLenHeader || lenPos + bodyLen > bufferBytes.length) {
      break;
    }

    const body = bufferBytes.subarray(lenPos, lenPos + bodyLen);
    offset = lenPos + bodyLen;

    if (packetType === 3) {
      // PUBLISH
      const qos = (flags >>> 1) & 0x03;
      const retain = Boolean(flags & 0x01);
      if (body.length >= 2) {
        const topicLen = (body[0] << 8) | body[1];
        const headerEnd = 2 + topicLen + (qos > 0 ? 2 : 0);
        if (body.length >= headerEnd) {
          const topic = new TextDecoder().decode(body.subarray(2, 2 + topicLen));
          const packetId = qos > 0 ? (body[2 + topicLen] << 8) | body[2 + topicLen + 1] : 0;
          const payload = body.slice(headerEnd);
          packets.push({ type: 'publish', topic, payload, retain, qos, packetId });
        }
      }
    } else if (packetType === 2) {
      packets.push({ type: 'connack', returnCode: body[1] || 0 });
    } else if (packetType === 4) {
      packets.push({ type: 'puback' });
    } else if (packetType === 9) {
      packets.push({ type: 'suback' });
    } else if (packetType === 13) {
      packets.push({ type: 'pingresp' });
    }
  }

  return {
    packets,
    remaining: offset > 0 ? bufferBytes.slice(offset) : bufferBytes,
  };
}

/* ------------------------- Criptografia AES-256-GCM & Compressão ------------------------- */

function toHex(bytes) {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

const RELAY_SECRET_PREFIX = 'farolingo_relay_secret_v1:';
const memoryRelaySecrets = new Map();

/** Remove segredos persistidos pelas versões anteriores sem migrá-los para a nova sessão. */
export function purgeLegacyRelayPairingSecrets() {
  try {
    if (typeof localStorage === 'undefined') return;
    const legacyKeys = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(RELAY_SECRET_PREFIX)) legacyKeys.push(key);
    }
    for (const key of legacyKeys) localStorage.removeItem(key);
  } catch {
    // Armazenamento indisponível não deve impedir o uso do relay em memória.
  }
}

// A chave antiga era legível por qualquer script com acesso ao mesmo storage.
// Não a reutilizamos: o usuário deve fornecer uma chave nova para parear aparelhos.
purgeLegacyRelayPairingSecrets();

export function generateRandomRelaySecret() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

export function getOrCreateRelayPairingSecret(uid) {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid) return '';
  // A chave existe somente nesta sessão. Não há leitura/gravação em storage:
  // um novo aparelho precisa receber a chave por um canal seguro manualmente.
  if (!memoryRelaySecrets.has(cleanUid)) {
    memoryRelaySecrets.set(cleanUid, generateRandomRelaySecret());
  }
  return memoryRelaySecrets.get(cleanUid);
}

export function setRelayPairingSecret(uid, secret) {
  const cleanUid = String(uid || '').trim();
  const cleanSecret = String(secret || '').trim();
  if (!cleanUid || !/^[0-9a-f]{64}$/i.test(cleanSecret)) return false;
  memoryRelaySecrets.set(cleanUid, cleanSecret.toLowerCase());
  // Remove uma eventual chave legada sem persistir a nova.
  purgeLegacyRelayPairingSecrets();
  return true;
}

export function rotateRelayPairingSecret(uid) {
  const fresh = generateRandomRelaySecret();
  setRelayPairingSecret(uid, fresh);
  return fresh;
}

export async function deriveAccountRelayContext(uid, email = '', explicitSecret = '') {
  const cleanUid = String(uid || '').trim();
  const cleanEmail = normalizeAccountEmail(email);
  if (!cleanUid) return null;

  const requestedSecret = String(explicitSecret || '').trim();
  const pairingSecret = requestedSecret
    ? requestedSecret.toLowerCase()
    : getOrCreateRelayPairingSecret(cleanUid);
  if (!/^[0-9a-f]{64}$/.test(pairingSecret)) {
    throw new Error('A chave de pareamento relay deve conter 256 bits (64 caracteres hexadecimais).');
  }
  const baseSecret = `farolingo-e2ee-v4::${cleanUid}::${cleanEmail}::${pairingSecret}`;
  const enc = new TextEncoder();

  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(baseSecret),
    'PBKDF2',
    false,
    ['deriveBits', 'deriveKey'],
  );

  // Deriva `roomId` e `aesKey` a partir de segredo aleatório de 256 bits (não adivinhável por uid+email)
  const roomBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: enc.encode('farolingo-relay-room-salt-v4'),
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256,
  );
  const roomId = toHex(new Uint8Array(roomBits)).slice(0, 40);

  const aesKey = await crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: enc.encode('farolingo-relay-aes256-salt-v4'),
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );

  return {
    roomId,
    pairingSecret,
    baseTopic: `faro4/${roomId}`,
    aesKey,
  };
}

export async function encryptRelayBytes(aesKey, plainBytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, plainBytes);
  return concatBytes(iv, new Uint8Array(cipherBuf));
}

export async function decryptRelayBytes(aesKey, packetBytes) {
  if (!packetBytes || packetBytes.length < 29) return null;
  try {
    const iv = packetBytes.subarray(0, 12);
    const cipher = packetBytes.subarray(12);
    const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, cipher);
    return new Uint8Array(plainBuf);
  } catch {
    return null;
  }
}

async function compressTextGzip(jsonStr) {
  const rawBytes = new TextEncoder().encode(jsonStr);
  if (typeof CompressionStream === 'undefined') {
    return { bytes: rawBytes, gzipped: false };
  }
  try {
    const cs = new CompressionStream('gzip');
    const writer = cs.writable.getWriter();
    writer.write(rawBytes);
    writer.close();
    const compressedBuf = await new Response(cs.readable).arrayBuffer();
    return { bytes: new Uint8Array(compressedBuf), gzipped: true };
  } catch {
    return { bytes: rawBytes, gzipped: false };
  }
}

async function decompressTextGzip(bytes, gzipped) {
  if (!gzipped) return new TextDecoder().decode(bytes);
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const rawBuf = await new Response(ds.readable).arrayBuffer();
  return new TextDecoder().decode(rawBuf);
}

/**
 * Empacota um estado em blocos criptografados prontos para envio/retenção MQTT.
 */
export async function packStateIntoEncryptedChunks(aesKey, state, revNumber, deviceId) {
  if (!state || typeof state !== 'object') throw new Error('Estado inválido para o relay.');
  const cleanDeviceId = String(deviceId ?? '').trim();
  const deviceBytes = new TextEncoder().encode(cleanDeviceId);
  if (deviceBytes.length === 0 || deviceBytes.length > RELAY_MAX_DEVICE_BYTES) {
    throw new Error('deviceId inválido para o relay.');
  }
  const revision = Number(revNumber);
  if (!Number.isInteger(revision) || revision < 0 || revision > 0xffffffff) {
    throw new Error('Revisão inválida para o relay.');
  }
  if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
    throw new Error('Criptografia segura indisponível para o relay.');
  }

  const snapshotClone = {
    ...state,
    materials: (state.materials || []).map((m) => {
      if (m.dataBase64 && m.dataBase64.length > MAX_INLINE_MATERIAL_BASE64_CHARS) {
        return { ...m, dataBase64: '', omittedLargeBinary: true };
      }
      return m;
    }),
  };

  const jsonStr = JSON.stringify(snapshotClone);
  const { bytes: compressedBytes, gzipped } = await compressTextGzip(jsonStr);
  const totalChunks = Math.max(1, Math.ceil(compressedBytes.length / CHUNK_RAW_BYTES));
  if (totalChunks > MAX_RELAY_CHUNKS) {
    const err = new Error('Estado grande demais para o relay; use backup/P2P.');
    err.code = 'RELAY_STATE_TOO_LARGE';
    throw err;
  }

  // O packetId vincula todos os fragmentos e os metadados de uma mesma revisão.
  // Sem ele, dois snapshots com o mesmo deviceId/rev poderiam ser misturados.
  const packetIdBytes = crypto.getRandomValues(new Uint8Array(RELAY_PACKET_ID_BYTES));
  const packetId = toHex(packetIdBytes);
  const encryptedChunks = [];
  for (let idx = 0; idx < totalChunks; idx++) {
    const slice = compressedBytes.subarray(idx * CHUNK_RAW_BYTES, (idx + 1) * CHUNK_RAW_BYTES);
    const headerLength = 11 + deviceBytes.length + RELAY_PACKET_ID_BYTES;
    const hdr = new Uint8Array(headerLength);
    const dv = new DataView(hdr.buffer);
    dv.setUint32(0, revision, false);
    dv.setUint16(4, idx, false);
    dv.setUint16(6, totalChunks, false);
    hdr[8] = (gzipped ? 1 : 0) | RELAY_DEVICE_HEADER_FLAG | RELAY_PACKET_HEADER_FLAG;
    dv.setUint16(9, deviceBytes.length, false);
    hdr.set(deviceBytes, 11);
    hdr.set(packetIdBytes, 11 + deviceBytes.length);

    const encChunk = await encryptRelayBytes(aesKey, concatBytes(hdr, slice));
    encryptedChunks.push(encChunk);
  }

  const metaJson = new TextEncoder().encode(
    JSON.stringify({
      protocol: RELAY_PROTOCOL_VERSION,
      rev: revision,
      updatedAt: Date.now(),
      deviceId: cleanDeviceId,
      totalChunks,
      gzipped,
      packetId,
    }),
  );
  const encryptedMeta = await encryptRelayBytes(aesKey, metaJson);

  return {
    encryptedChunks,
    encryptedMeta,
    totalChunks,
    packetId,
    deviceId: cleanDeviceId,
    rev: revision,
  };
}

export async function unpackEncryptedChunk(aesKey, encryptedBytes) {
  const plain = await decryptRelayBytes(aesKey, encryptedBytes);
  if (!plain || plain.length < 9) return null;
  const dv = new DataView(plain.buffer, plain.byteOffset, plain.byteLength);
  const flags = plain[8];
  // Bit 0: gzip; bit 6: packetId; bit 7: deviceId. Demais bits são inválidos.
  if ((flags & ~0xc1) !== 0) return null;
  if ((flags & RELAY_PACKET_HEADER_FLAG) && !(flags & RELAY_DEVICE_HEADER_FLAG)) return null;

  let dataOffset = 9;
  let deviceId = '';
  let packetId = '';
  if (flags & RELAY_DEVICE_HEADER_FLAG) {
    if (plain.length < 11) return null;
    const deviceLen = dv.getUint16(9, false);
    dataOffset = 11 + deviceLen;
    if (deviceLen === 0 || deviceLen > RELAY_MAX_DEVICE_BYTES || dataOffset > plain.length) {
      return null;
    }
    try {
      deviceId = new TextDecoder('utf-8', { fatal: true }).decode(
        plain.subarray(11, dataOffset),
      ).trim();
    } catch {
      return null;
    }
    if (!deviceId) return null;
  }
  if (flags & RELAY_PACKET_HEADER_FLAG) {
    if (dataOffset + RELAY_PACKET_ID_BYTES > plain.length) return null;
    packetId = toHex(plain.subarray(dataOffset, dataOffset + RELAY_PACKET_ID_BYTES));
    dataOffset += RELAY_PACKET_ID_BYTES;
  }

  return {
    rev: dv.getUint32(0, false),
    idx: dv.getUint16(4, false),
    total: dv.getUint16(6, false),
    gzipped: Boolean(flags & 1),
    deviceId,
    packetId,
    data: plain.subarray(dataOffset),
  };
}

export async function reassembleUnpackedChunks(chunkEntries) {
  if (!Array.isArray(chunkEntries) || chunkEntries.length === 0) {
    throw new Error('Pacote relay vazio.');
  }
  const first = chunkEntries[0];
  const total = Number(first?.total);
  const rev = Number(first?.rev);
  if (
    !Number.isInteger(total) ||
    total < 1 ||
    total > MAX_RELAY_CHUNKS ||
    !Number.isInteger(rev) ||
    rev < 0 ||
    rev > 0xffffffff
  ) {
    throw new Error('Metadados de fragmentos relay inválidos.');
  }
  if (chunkEntries.length !== total) throw new Error('Pacote relay incompleto.');
  const deviceId = String(first?.deviceId || '');
  const packetId = String(first?.packetId || '');
  const gzipped = Boolean(first?.gzipped);
  const seen = new Set();
  for (const part of chunkEntries) {
    const idx = Number(part?.idx);
    if (
      !part ||
      Number(part.rev) !== rev ||
      Number(part.total) !== total ||
      Boolean(part.gzipped) !== gzipped ||
      String(part.deviceId || '') !== deviceId ||
      String(part.packetId || '') !== packetId ||
      !Number.isInteger(idx) ||
      idx < 0 ||
      idx >= total ||
      seen.has(idx) ||
      !part.data ||
      typeof part.data.length !== 'number' ||
      part.data.length === 0
    ) {
      throw new Error('Fragmentos relay inconsistentes.');
    }
    seen.add(idx);
  }
  if (seen.size !== total) throw new Error('Pacote relay com índices ausentes.');
  const sorted = [...chunkEntries].sort((a, b) => Number(a.idx) - Number(b.idx));
  const combined = concatBytes(...sorted.map((c) => c.data));
  const jsonStr = await decompressTextGzip(combined, gzipped);
  return JSON.parse(jsonStr);
}

/* ------------------------- Sessão Viva MQTT-WSS + WebRTC P2P ------------------------- */

export function createRealtimeSyncSession({
  uid,
  email,
  deviceId,
  getLocalState,
  onRemoteState,
  onRemoteMaterialBinary,
  onConnectionChange,
}) {
  deviceId = String(deviceId ?? '').trim();
  if (!deviceId) throw new Error('deviceId é obrigatório para a sessão do relay.');
  const sessionDeviceId = deviceId;
  let destroyed = false;
  let ws = null;
  let brokerIdx = 0;
  let connected = false;
  let pingTimer = null;
  let reconnectTimer = null;
  let rxBuffer = new Uint8Array(0);
  let ctxPromise = deriveAccountRelayContext(uid, email);
  let lastOwnRevCounter = 0;
  let consecutiveFailures = 0;
  let previousPublishedChunkCount = 0;
  const ownPublishedPackets = new Set();
  const appliedPackets = new Set();
  const invalidPackets = new Set();
  const processingPackets = new Set();
  const lastAppliedRevByDevice = new Map();
  const revBuckets = new Map();
  const metadataByDevice = new Map();
  const metadataByPacket = new Map();
  const legacyMetadataByRev = new Map();
  let mqttChain = Promise.resolve();
  let publishChain = Promise.resolve();
  const peerConnections = new Map();
  const incomingBinaryTransfers = new Map();

  function setConnectedState(val) {
    if (connected !== val) {
      connected = val;
      if (typeof onConnectionChange === 'function') {
        try {
          onConnectionChange(val);
        } catch {}
      }
    }
  }

  function sendRawMqtt(packetBytes) {
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(packetBytes);
      return true;
    } catch {
      return false;
    }
  }

  async function sendSignalMessage(payloadObj) {
    const ctx = await ctxPromise;
    if (!ctx || !connected) return;
    const raw = new TextEncoder().encode(JSON.stringify({ ...payloadObj, from: deviceId }));
    const enc = await encryptRelayBytes(ctx.aesKey, raw);
    sendRawMqtt(buildMqttPublishPacket(`${ctx.baseTopic}/sig`, enc, false));
  }

  let lastAutoReplyPushAt = 0;

  async function computeQuickStateDigest(st) {
    if (!st || typeof st !== 'object') return 'empty';
    const raw = `${(st.decks || []).length}:${(st.cards || []).length}:${(st.materials || []).length}:${(st.revlog || []).length}:${Number(st.lastModifiedMs || 0)}`;
    try {
      const hashBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
      return toHex(new Uint8Array(hashBuf)).slice(0, 16);
    } catch {
      return String(Number(st.lastModifiedMs || 0));
    }
  }

  async function readLocalState() {
    if (typeof getLocalState !== 'function') return null;
    try {
      return await getLocalState();
    } catch {
      return null;
    }
  }

  async function announcePresenceAndMaterialNeeds() {
    if (typeof getLocalState !== 'function') return;
    const st = await readLocalState();
    if (!st) return;
    const haveLarge = (st.materials || [])
      .filter((m) => m.uid && m.dataBase64 && m.dataBase64.length > 0)
      .map((m) => m.uid)
      .slice(0, 50);
    const needLarge = (st.materials || [])
      .filter((m) => m.uid && !m.dataBase64 && (m.kind === 'pdf' || m.kind === 'image'))
      .map((m) => m.uid)
      .slice(0, 50);
    await sendSignalMessage({
      type: 'hello',
      stateDigest: await computeQuickStateDigest(st),
      haveLarge,
      needLarge,
    });
  }

  function setupDataChannel(dc, peerId) {
    dc.onmessage = async (ev) => {
      try {
        const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data));
        if (msg.type === 'mat_req' && typeof getLocalState === 'function') {
          const st = await readLocalState();
          const mat = (st?.materials || []).find((m) => m.uid === msg.uid && m.dataBase64);
          if (!mat || dc.readyState !== 'open') return;
          const total = Math.ceil(mat.dataBase64.length / P2P_SLICE_CHARS);
          for (let i = 0; i < total; i++) {
            dc.send(
              JSON.stringify({
                type: 'mat_part',
                uid: mat.uid,
                idx: i,
                total,
                slice: mat.dataBase64.slice(i * P2P_SLICE_CHARS, (i + 1) * P2P_SLICE_CHARS),
              }),
            );
          }
        } else if (msg.type === 'mat_part') {
          let entry = incomingBinaryTransfers.get(msg.uid);
          if (!entry || entry.total !== msg.total) {
            entry = { total: msg.total, parts: new Array(msg.total) };
            incomingBinaryTransfers.set(msg.uid, entry);
          }
          entry.parts[msg.idx] = msg.slice;
          if (entry.parts.every((p) => typeof p === 'string')) {
            incomingBinaryTransfers.delete(msg.uid);
            if (typeof onRemoteMaterialBinary === 'function') {
              await onRemoteMaterialBinary(msg.uid, entry.parts.join(''));
            }
          }
        }
      } catch {}
    };

    dc.onopen = async () => {
      if (typeof getLocalState !== 'function') return;
      const st = await readLocalState();
      for (const m of st?.materials || []) {
        if (m.uid && !m.dataBase64 && (m.kind === 'pdf' || m.kind === 'image')) {
          dc.send(JSON.stringify({ type: 'mat_req', uid: m.uid }));
        }
      }
    };

    dc.onclose = () => {
      peerConnections.delete(peerId);
    };
  }

  async function getOrCreatePeer(peerId, initiator) {
    if (typeof RTCPeerConnection === 'undefined') return null;
    if (peerConnections.has(peerId)) return peerConnections.get(peerId);

    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });
    const entry = { pc, dc: null };
    peerConnections.set(peerId, entry);

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        sendSignalMessage({ type: 'ice', to: peerId, candidate: ev.candidate });
      }
    };

    if (initiator) {
      const dc = pc.createDataChannel('farolingo-p2p');
      entry.dc = dc;
      setupDataChannel(dc, peerId);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await sendSignalMessage({ type: 'offer', to: peerId, sdp: pc.localDescription });
    } else {
      pc.ondatachannel = (ev) => {
        entry.dc = ev.channel;
        setupDataChannel(ev.channel, peerId);
      };
    }

    return entry;
  }

  async function handleSignalPacket(ctx, payloadBytes) {
    const plain = await decryptRelayBytes(ctx.aesKey, payloadBytes);
    if (!plain) return;
    let msg;
    try {
      msg = JSON.parse(new TextDecoder().decode(plain));
    } catch {
      return;
    }
    if (!msg || !msg.from || msg.from === deviceId) return;
    if (msg.to && msg.to !== deviceId) return;

    if (msg.type === 'hello') {
      const st = await readLocalState();
      const localDigest = await computeQuickStateDigest(st);
      const localHasAnyData =
        (st?.decks?.length || 0) > 0 ||
        (st?.cards?.length || 0) > 0 ||
        (st?.materials?.length || 0) > 0 ||
        (st?.revlog?.length || 0) > 0;

      // Se outro aparelho da mesma conta acabou de entrar com estado diferente, envia estado ao vivo imediatamente
      if (
        localHasAnyData &&
        msg.stateDigest &&
        msg.stateDigest !== localDigest &&
        Date.now() - lastAutoReplyPushAt > 1500
      ) {
        lastAutoReplyPushAt = Date.now();
        publishState(st).catch(() => {});
      }

      const localNeedsAny = (st?.materials || []).some(
        (m) => m.uid && !m.dataBase64 && (msg.haveLarge || []).includes(m.uid),
      );
      const remoteNeedsAny = (msg.needLarge || []).some((uidNeeded) =>
        (st?.materials || []).some((m) => m.uid === uidNeeded && m.dataBase64),
      );
      if ((localNeedsAny || remoteNeedsAny) && deviceId > msg.from) {
        await getOrCreatePeer(msg.from, true);
      } else if (localNeedsAny || remoteNeedsAny) {
        await announcePresenceAndMaterialNeeds();
      }
    } else if (msg.type === 'offer') {
      const entry = await getOrCreatePeer(msg.from, false);
      if (!entry) return;
      await entry.pc.setRemoteDescription(msg.sdp);
      const answer = await entry.pc.createAnswer();
      await entry.pc.setLocalDescription(answer);
      await sendSignalMessage({ type: 'answer', to: msg.from, sdp: entry.pc.localDescription });
    } else if (msg.type === 'answer') {
      const entry = peerConnections.get(msg.from);
      if (entry && entry.pc.signalingState !== 'stable') {
        await entry.pc.setRemoteDescription(msg.sdp);
      }
    } else if (msg.type === 'ice' && msg.candidate) {
      const entry = peerConnections.get(msg.from);
      if (entry) {
        try {
          await entry.pc.addIceCandidate(msg.candidate);
        } catch {}
      }
    }
  }

  function boundedAdd(set, value, max = 256) {
    set.add(value);
    if (set.size > max) set.delete(set.values().next().value);
  }

  function trimMap(map, max = 64) {
    while (map.size > max) map.delete(map.keys().next().value);
  }

  function invalidatePacket(key, reason = '') {
    revBuckets.delete(key);
    processingPackets.delete(key);
    boundedAdd(invalidPackets, key);
    if (reason) console.warn('[Farolingo Relay] Pacote descartado:', reason);
  }

  function bytesEqual(a, b) {
    return a.length === b.length && a.every((value, index) => value === b[index]);
  }

  function metadataMatchesBucket(meta, bucket) {
    return Boolean(
      meta &&
        Number(meta.rev) === bucket.rev &&
        Number(meta.totalChunks) === bucket.total &&
        Boolean(meta.gzipped) === bucket.gzipped &&
        (bucket.isLegacy ||
          (String(meta.deviceId || '') === bucket.deviceId &&
            String(meta.packetId || '') === bucket.packetId)),
    );
  }

  async function applyBucketIfReady(ctx, key) {
    if (
      destroyed ||
      processingPackets.has(key) ||
      appliedPackets.has(key) ||
      invalidPackets.has(key)
    ) {
      return;
    }
    const bucket = revBuckets.get(key);
    if (!bucket || bucket.map.size !== bucket.total) return;

    let meta;
    if (bucket.isLegacy) {
      const legacyEntry = legacyMetadataByRev.get(bucket.rev);
      if (!legacyEntry) return; // aguarda os metadados legados
      if (legacyEntry.ambiguous) {
        invalidatePacket(key, 'metadados legados ambíguos');
        return;
      }
      meta = legacyEntry.meta;
      if (
        !metadataMatchesBucket(meta, bucket) ||
        (bucket.deviceId && meta.deviceId && bucket.deviceId !== meta.deviceId)
      ) {
        invalidatePacket(key, 'metadados legados não correspondem aos fragmentos');
        return;
      }
      bucket.deviceId = meta.deviceId || bucket.deviceId || 'legacy';
    } else {
      meta = metadataByPacket.get(key);
      const currentMeta = metadataByDevice.get(bucket.deviceId);
      if (
        !meta &&
        currentMeta &&
        relayPacketKey(currentMeta.deviceId, currentMeta.rev, currentMeta.packetId) === key
      ) {
        meta = currentMeta;
      }
      if (!meta) return; // fragmentos podem chegar antes dos metadados
      if (!metadataMatchesBucket(meta, bucket)) {
        invalidatePacket(key, 'metadados v2 não correspondem aos fragmentos');
        return;
      }
    }

    const deviceKey = revisionDeviceKey(bucket.deviceId);
    const previousRev = Number(lastAppliedRevByDevice.get(deviceKey) ?? -1);
    if (bucket.rev < previousRev) {
      boundedAdd(appliedPackets, key);
      revBuckets.delete(key);
      return;
    }

    processingPackets.add(key);
    let remoteState;
    try {
      remoteState = await reassembleUnpackedChunks(Array.from(bucket.map.values()));
    } catch (err) {
      invalidatePacket(key, err?.message || 'fragmentos inválidos');
      return;
    }

    let applied = false;
    try {
      if (destroyed) return;
      if (typeof onRemoteState === 'function') {
        await onRemoteState(remoteState, {
          rev: bucket.rev,
          deviceId: bucket.deviceId,
          packetId: bucket.packetId || undefined,
        });
      }
      if (destroyed) return;
      boundedAdd(appliedPackets, key);
      lastAppliedRevByDevice.set(deviceKey, Math.max(previousRev, bucket.rev));
      revBuckets.delete(key);
      applied = true;
    } catch (err) {
      // Falha transitória do callback: não marca como aplicado e permite retry.
      revBuckets.delete(key);
      console.warn('[Farolingo Relay] Falha ao aplicar estado remoto:', err?.message || err);
    } finally {
      processingPackets.delete(key);
    }
    if (applied && !destroyed) {
      try {
        await announcePresenceAndMaterialNeeds();
      } catch {}
    }
  }

  async function handleChunkPacket(ctx, payloadBytes, options = {}) {
    if (!payloadBytes || payloadBytes.length === 0) return;
    const part = await unpackEncryptedChunk(ctx.aesKey, payloadBytes);
    if (!part) return;
    const expectedIdx = options.expectedIdx;
    if (expectedIdx !== undefined && Number(part.idx) !== Number(expectedIdx)) return;

    const isV2 = options.protocol === 2;
    if (isV2) {
      if (!part.deviceId || !part.packetId || part.deviceId === sessionDeviceId) return;
      if (options.deviceSegment !== encodeRelayDeviceTopic(part.deviceId)) return;
    } else if (part.deviceId || part.packetId) {
      // Fragmentos legados não carregam dispositivo; não os misturamos com v2.
      return;
    }

    const rev = Number(part.rev);
    const total = Number(part.total);
    const idx = Number(part.idx);
    if (
      !Number.isInteger(rev) ||
      rev < 0 ||
      rev > 0xffffffff ||
      !Number.isInteger(total) ||
      total < 1 ||
      total > MAX_RELAY_CHUNKS ||
      !Number.isInteger(idx) ||
      idx < 0 ||
      idx >= total
    ) {
      return;
    }

    const key = relayPacketKey(part.deviceId || 'legacy', rev, part.packetId || '');
    if (
      ownPublishedPackets.has(key) ||
      appliedPackets.has(key) ||
      invalidPackets.has(key) ||
      processingPackets.has(key)
    ) {
      return;
    }
    const deviceKey = revisionDeviceKey(part.deviceId);
    const previousRev = Number(lastAppliedRevByDevice.get(deviceKey) ?? -1);
    if (rev < previousRev) {
      boundedAdd(appliedPackets, key);
      return;
    }

    let bucket = revBuckets.get(key);
    if (
      bucket &&
      (bucket.total !== total ||
        bucket.gzipped !== Boolean(part.gzipped) ||
        bucket.deviceId !== (part.deviceId || '') ||
        bucket.packetId !== (part.packetId || ''))
    ) {
      invalidatePacket(key, 'fragmentos conflitantes');
      return;
    }
    if (!bucket) {
      bucket = {
        key,
        rev,
        total,
        gzipped: Boolean(part.gzipped),
        deviceId: part.deviceId || '',
        packetId: part.packetId || '',
        isLegacy: !isV2,
        map: new Map(),
      };
      revBuckets.set(key, bucket);
      if (revBuckets.size > 32) {
        const oldestKey = Array.from(revBuckets.keys()).find((candidate) => !processingPackets.has(candidate));
        if (oldestKey) revBuckets.delete(oldestKey);
      }
    }

    const previousPart = bucket.map.get(idx);
    if (previousPart) {
      if (!bytesEqual(previousPart.data, part.data)) {
        invalidatePacket(key, 'fragmentos duplicados com conteúdo diferente');
      }
      return;
    }
    bucket.map.set(idx, part);
    if (bucket.map.size === bucket.total) await applyBucketIfReady(ctx, key);
  }

  async function handleMetaPacket(ctx, payloadBytes, kind, topic = '') {
    if (!payloadBytes || payloadBytes.length === 0) return;
    const plain = await decryptRelayBytes(ctx.aesKey, payloadBytes);
    if (!plain) return;
    let meta;
    try {
      meta = JSON.parse(new TextDecoder().decode(plain));
    } catch {
      return;
    }
    if (!meta || typeof meta !== 'object') return;
    const protocol = Number(meta.protocol || 1);
    const rev = Number(meta.rev);
    const total = Number(meta.totalChunks);
    const deviceId = String(meta.deviceId ?? '').trim();
    if (
      !Number.isInteger(rev) ||
      rev < 0 ||
      rev > 0xffffffff ||
      !Number.isInteger(total) ||
      total < 1 ||
      total > MAX_RELAY_CHUNKS ||
      typeof meta.gzipped !== 'boolean' ||
      (protocol !== 1 && protocol !== RELAY_PROTOCOL_VERSION)
    ) {
      return;
    }
    const updatedAt = Number(meta.updatedAt || 0);

    if (protocol === RELAY_PROTOCOL_VERSION) {
      if (deviceId === sessionDeviceId) return;
      if (kind !== 'v2-meta' || !deviceId || !/^[0-9a-f]{32}$/i.test(String(meta.packetId || ''))) {
        return;
      }
      if (topic !== getRelayPacketTopics(ctx.baseTopic, deviceId).meta) return;
      const packetId = String(meta.packetId).toLowerCase();
      const normalized = {
        ...meta,
        protocol: RELAY_PROTOCOL_VERSION,
        rev,
        totalChunks: total,
        deviceId,
        packetId,
        updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
      };
      const key = relayPacketKey(deviceId, rev, packetId);
      const current = metadataByDevice.get(deviceId);
      if (current?.protocol === RELAY_PROTOCOL_VERSION && current.rev === rev && current.packetId !== packetId) {
        return;
      }
      if (
        current &&
        (current.rev > rev ||
          (current.rev === rev && Number(current.updatedAt || 0) > normalized.updatedAt))
      ) {
        return;
      }
      const previous = metadataByPacket.get(key);
      if (
        previous &&
        (previous.totalChunks !== total ||
          previous.gzipped !== meta.gzipped ||
          previous.updatedAt !== normalized.updatedAt)
      ) {
        invalidatePacket(key, 'metadados conflitantes');
        return;
      }
      metadataByPacket.set(key, normalized);
      metadataByDevice.set(deviceId, normalized);
      trimMap(metadataByPacket);
      await applyBucketIfReady(ctx, key);
      return;
    }

    // Metadados legados são aceitos somente no tópico antigo `/meta`.
    if (kind !== 'legacy-meta' || protocol !== 1) return;
    const legacyDevice = deviceId || 'legacy';
    const normalized = {
      ...meta,
      protocol: 1,
      rev,
      totalChunks: total,
      deviceId: legacyDevice,
      packetId: '',
      updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
    };
    const previous = legacyMetadataByRev.get(rev);
    if (previous?.ambiguous) return;
    if (
      previous &&
      (previous.meta.deviceId !== legacyDevice ||
        previous.meta.totalChunks !== total ||
        previous.meta.gzipped !== meta.gzipped)
    ) {
      legacyMetadataByRev.set(rev, { ambiguous: true });
      for (const [key, bucket] of revBuckets) {
        if (bucket.isLegacy && bucket.rev === rev) invalidatePacket(key, 'revisão legada ambígua');
      }
      return;
    }
    if (previous && Number(previous.meta.updatedAt || 0) > normalized.updatedAt) return;
    legacyMetadataByRev.set(rev, { meta: normalized });
    for (const [key, bucket] of revBuckets) {
      if (bucket.isLegacy && bucket.rev === rev) await applyBucketIfReady(ctx, key);
    }
  }

  async function handleMqttPacket(pkt) {
    const ctx = await ctxPromise;
    if (!ctx || destroyed) return;

    if (pkt.type === 'connack' && pkt.returnCode === 0) {
      consecutiveFailures = 0;
      setConnectedState(true);
      // MQTT wildcards são parte do protocolo e permitem receber metadados e
      // fragmentos retidos mesmo quando chegam em ordem diferente.
      const subscriptions = [
        [1, `${ctx.baseTopic}/meta`],
        [2, `${ctx.baseTopic}/c/#`],
        [3, `${ctx.baseTopic}/v2/meta/#`],
        [4, `${ctx.baseTopic}/v2/c/#`],
        [5, `${ctx.baseTopic}/sig`],
      ];
      for (const [packetId, topic] of subscriptions) {
        sendRawMqtt(buildMqttSubscribePacket(packetId, topic));
      }
      announcePresenceAndMaterialNeeds();
    } else if (pkt.type === 'publish') {
      if (pkt.qos === 1 && pkt.packetId) sendRawMqtt(buildMqttPubackPacket(pkt.packetId));
      if (!pkt.topic.startsWith(`${ctx.baseTopic}/`)) return;
      const suffix = pkt.topic.slice(ctx.baseTopic.length + 1);
      if (suffix === 'sig') {
        await handleSignalPacket(ctx, pkt.payload);
      } else if (suffix === 'meta') {
        await handleMetaPacket(ctx, pkt.payload, 'legacy-meta', pkt.topic);
      } else if (suffix.startsWith('v2/meta/')) {
        await handleMetaPacket(ctx, pkt.payload, 'v2-meta', pkt.topic);
      } else {
        const legacyMatch = suffix.match(/^c\/(0|[1-9]\d*)$/);
        const v2Match = suffix.match(/^v2\/c\/([0-9a-f]+)\/(0|[1-9]\d*)$/);
        if (legacyMatch) {
          const idx = Number(legacyMatch[1]);
          if (idx < MAX_RELAY_CHUNKS) {
            await handleChunkPacket(ctx, pkt.payload, { protocol: 1, expectedIdx: idx });
          }
        } else if (v2Match) {
          const idx = Number(v2Match[2]);
          if (idx < MAX_RELAY_CHUNKS) {
            await handleChunkPacket(ctx, pkt.payload, {
              protocol: 2,
              deviceSegment: v2Match[1],
              expectedIdx: idx,
            });
          }
        }
      }
    }
  }

  function scheduleReconnect(delayMs = 2500) {
    if (destroyed || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectSocket();
    }, delayMs);
    if (typeof reconnectTimer?.unref === 'function') reconnectTimer.unref();
  }

  async function connectSocket() {
    if (destroyed || typeof WebSocket === 'undefined') return;
    const ctx = await ctxPromise;
    if (!ctx || destroyed) return;

    try {
      if (ws) {
        try {
          ws.close();
        } catch {}
      }
    } catch {}

    const brokerUrl = RELAY_BROKERS[brokerIdx % RELAY_BROKERS.length];
    rxBuffer = new Uint8Array(0);

    let sock;
    try {
      sock = new WebSocket(brokerUrl, 'mqtt');
      sock.binaryType = 'arraybuffer';
      ws = sock;
    } catch {
      brokerIdx++;
      scheduleReconnect(3500);
      return;
    }

    sock.onopen = () => {
      if (destroyed || ws !== sock) return;
      const clientId = `fl-${deviceId.slice(-8)}-${Math.random().toString(36).slice(2, 7)}`;
      sendRawMqtt(buildMqttConnectPacket(clientId, 45));
      clearInterval(pingTimer);
      pingTimer = setInterval(() => {
        sendRawMqtt(new Uint8Array([0xc0, 0x00])); // MQTT PINGREQ
      }, PING_INTERVAL_MS);
      if (typeof pingTimer?.unref === 'function') pingTimer.unref();
    };

    sock.onmessage = (ev) => {
      if (destroyed || ws !== sock || !ev.data) return;
      const incoming = new Uint8Array(ev.data);
      rxBuffer = concatBytes(rxBuffer, incoming);
      const parsed = parseMqttStream(rxBuffer);
      rxBuffer = parsed.remaining;
      for (const pkt of parsed.packets) {
        // MQTT pode entregar vários pacotes no mesmo frame. Serializar evita
        // que meta/chunks e estados remotos sejam aplicados fora de ordem.
        mqttChain = mqttChain
          .then(() => handleMqttPacket(pkt))
          .catch((err) => {
            console.warn('[Farolingo Relay] Pacote MQTT inválido:', err?.message || err);
          });
      }
    };

    sock.onerror = () => {};

    sock.onclose = () => {
      if (ws !== sock) return;
      clearInterval(pingTimer);
      setConnectedState(false);
      if (!destroyed) {
        brokerIdx++;
        consecutiveFailures++;
        const backoffMs = Math.min(60_000, Math.round(2500 * Math.pow(1.6, Math.min(8, consecutiveFailures))));
        scheduleReconnect(backoffMs);
      }
    };
  }

  function publishState(state) {
    const run = async () => {
      const ctx = await ctxPromise;
      if (!ctx || !connected || !ws || ws.readyState !== 1 || destroyed) return false;

      const baseRev = Date.now() % 0x100000000;
      const revNumber = baseRev > lastOwnRevCounter ? baseRev : (lastOwnRevCounter + 1) >>> 0;
      lastOwnRevCounter = revNumber;
      const packed = await packStateIntoEncryptedChunks(
        ctx.aesKey,
        state,
        revNumber,
        deviceId,
      );
      const { encryptedChunks, encryptedMeta, totalChunks, packetId } = packed;
      const key = relayPacketKey(deviceId, revNumber, packetId);
      boundedAdd(ownPublishedPackets, key, 64);
      const topics = getRelayPacketTopics(ctx.baseTopic, deviceId);

      // Metadados primeiro: fragmentos que cheguem antes são buffered até que
      // a associação autenticada esteja disponível.
      if (!sendRawMqtt(buildMqttPublishPacket(topics.meta, encryptedMeta, true))) {
        ownPublishedPackets.delete(key);
        return false;
      }
      for (let i = 0; i < encryptedChunks.length; i++) {
        const ok = sendRawMqtt(
          buildMqttPublishPacket(topics.chunk(i), encryptedChunks[i], true),
        );
        if (!ok) return false;
      }

      // Remove apenas os índices excedentes do mesmo aparelho. Pacotes de outras
      // revisões têm packetId diferente e nunca são combinados com os novos.
      for (let extra = totalChunks; extra < previousPublishedChunkCount; extra++) {
        sendRawMqtt(buildMqttPublishPacket(topics.chunk(extra), new Uint8Array(0), true));
      }
      previousPublishedChunkCount = totalChunks;
      try {
        await announcePresenceAndMaterialNeeds();
      } catch {}
      return true;
    };
    const result = publishChain.then(run, run);
    publishChain = result.catch(() => {});
    return result;
  }

  function reconnectNow() {
    if (destroyed) return;
    if (!connected) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
      connectSocket();
    } else {
      announcePresenceAndMaterialNeeds();
    }
  }

  function destroy() {
    destroyed = true;
    clearInterval(pingTimer);
    clearTimeout(reconnectTimer);
    pingTimer = null;
    reconnectTimer = null;
    for (const { pc } of peerConnections.values()) {
      try {
        pc.close();
      } catch {}
    }
    peerConnections.clear();
    const socket = ws;
    ws = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        socket.close();
      } catch {}
    }
    revBuckets.clear();
    metadataByDevice.clear();
    metadataByPacket.clear();
    legacyMetadataByRev.clear();
    processingPackets.clear();
    setConnectedState(false);
  }

  connectSocket();

  return {
    publishState,
    reconnectNow,
    destroy,
    isConnected: () => connected,
  };
}

registerOnAG({
  generateRandomRelaySecret,
  getOrCreateRelayPairingSecret,
  setRelayPairingSecret,
  rotateRelayPairingSecret,
  deriveAccountRelayContext,
  encryptRelayBytes,
  decryptRelayBytes,
  packStateIntoEncryptedChunks,
  unpackEncryptedChunk,
  reassembleUnpackedChunks,
  createRealtimeSyncSession,
});
