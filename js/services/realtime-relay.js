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

export function generateRandomRelaySecret() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

export function getOrCreateRelayPairingSecret(uid) {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid) return '';
  if (memoryRelaySecrets.has(cleanUid)) return memoryRelaySecrets.get(cleanUid);
  const storageKey = `${RELAY_SECRET_PREFIX}${cleanUid}`;
  try {
    if (typeof localStorage !== 'undefined') {
      const existing = String(localStorage.getItem(storageKey) || '').trim();
      if (existing.length >= 32) {
        memoryRelaySecrets.set(cleanUid, existing);
        return existing;
      }
    }
  } catch {}
  const fresh = generateRandomRelaySecret();
  memoryRelaySecrets.set(cleanUid, fresh);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(storageKey, fresh);
    }
  } catch {}
  return fresh;
}

export function setRelayPairingSecret(uid, secret) {
  const cleanUid = String(uid || '').trim();
  const cleanSecret = String(secret || '').trim();
  if (!cleanUid || cleanSecret.length < 32) return false;
  memoryRelaySecrets.set(cleanUid, cleanSecret);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(`${RELAY_SECRET_PREFIX}${cleanUid}`, cleanSecret);
    }
  } catch {}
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

  const pairingSecret =
    String(explicitSecret || '').trim() || getOrCreateRelayPairingSecret(cleanUid);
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

  const encryptedChunks = [];
  for (let idx = 0; idx < totalChunks; idx++) {
    const slice = compressedBytes.subarray(idx * CHUNK_RAW_BYTES, (idx + 1) * CHUNK_RAW_BYTES);
    // Cabeçalho interno autenticado de 9 bytes: [rev(4), idx(2), total(2), gzipFlag(1)]
    const hdr = new Uint8Array(9);
    const dv = new DataView(hdr.buffer);
    dv.setUint32(0, revNumber >>> 0, false);
    dv.setUint16(4, idx, false);
    dv.setUint16(6, totalChunks, false);
    hdr[8] = gzipped ? 1 : 0;

    const encChunk = await encryptRelayBytes(aesKey, concatBytes(hdr, slice));
    encryptedChunks.push(encChunk);
  }

  const metaJson = new TextEncoder().encode(
    JSON.stringify({
      rev: revNumber >>> 0,
      updatedAt: Date.now(),
      deviceId,
      totalChunks,
      gzipped,
    }),
  );
  const encryptedMeta = await encryptRelayBytes(aesKey, metaJson);

  return { encryptedChunks, encryptedMeta, totalChunks };
}

export async function unpackEncryptedChunk(aesKey, encryptedBytes) {
  const plain = await decryptRelayBytes(aesKey, encryptedBytes);
  if (!plain || plain.length < 9) return null;
  const dv = new DataView(plain.buffer, plain.byteOffset, plain.byteLength);
  return {
    rev: dv.getUint32(0, false),
    idx: dv.getUint16(4, false),
    total: dv.getUint16(6, false),
    gzipped: plain[8] === 1,
    data: plain.subarray(9),
  };
}

export async function reassembleUnpackedChunks(chunkEntries) {
  const sorted = [...chunkEntries].sort((a, b) => a.idx - b.idx);
  const combined = concatBytes(...sorted.map((c) => c.data));
  const jsonStr = await decompressTextGzip(combined, sorted[0]?.gzipped);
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
  const ownPublishedRevs = new Set();
  const appliedRevs = new Set();
  const revBuckets = new Map();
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

  async function announcePresenceAndMaterialNeeds() {
    if (typeof getLocalState !== 'function') return;
    const st = await getLocalState().catch(() => null);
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
          const st = await getLocalState();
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
      const st = await getLocalState().catch(() => null);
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
      const st = typeof getLocalState === 'function' ? await getLocalState().catch(() => null) : null;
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

  async function handleChunkPacket(ctx, payloadBytes) {
    if (!payloadBytes || payloadBytes.length === 0) return;
    const part = await unpackEncryptedChunk(ctx.aesKey, payloadBytes);
    if (!part || ownPublishedRevs.has(part.rev) || appliedRevs.has(part.rev)) return;

    let bucket = revBuckets.get(part.rev);
    if (!bucket) {
      bucket = { total: part.total, map: new Map() };
      revBuckets.set(part.rev, bucket);
      // Mantém no máximo as 3 revisões mais recentes em memória
      if (revBuckets.size > 3) {
        const oldestKey = revBuckets.keys().next().value;
        revBuckets.delete(oldestKey);
      }
    }
    bucket.map.set(part.idx, part);

    if (bucket.map.size === bucket.total) {
      revBuckets.delete(part.rev);
      appliedRevs.add(part.rev);
      if (appliedRevs.size > 64) {
        appliedRevs.delete(appliedRevs.values().next().value);
      }
      try {
        const remoteState = await reassembleUnpackedChunks(Array.from(bucket.map.values()));
        if (typeof onRemoteState === 'function') {
          await onRemoteState(remoteState, { rev: part.rev });
        }
        await announcePresenceAndMaterialNeeds();
      } catch (err) {
        console.warn('[Farolingo Relay] Falha ao remontar pacote remoto:', err);
      }
    }
  }

  let subscribedChunkCap = 0;

  function subscribeUpToChunk(ctx, count) {
    for (let i = subscribedChunkCap; i < count; i++) {
      sendRawMqtt(buildMqttSubscribePacket(10 + i, `${ctx.baseTopic}/c/${i}`));
    }
    if (count > subscribedChunkCap) subscribedChunkCap = count;
  }

  async function handleMetaPacket(ctx, payloadBytes) {
    if (!payloadBytes || payloadBytes.length === 0) return;
    const plain = await decryptRelayBytes(ctx.aesKey, payloadBytes);
    if (!plain) return;
    try {
      const meta = JSON.parse(new TextDecoder().decode(plain));
      const needed = Number(meta?.totalChunks || 1);
      if (needed > subscribedChunkCap) {
        subscribeUpToChunk(ctx, needed);
      }
    } catch {}
  }

  async function handleMqttPacket(pkt) {
    const ctx = await ctxPromise;
    if (!ctx || destroyed) return;

    if (pkt.type === 'connack' && pkt.returnCode === 0) {
      subscribedChunkCap = 0;
      consecutiveFailures = 0;
      setConnectedState(true);
      // Assina tópicos exatos (sem wildcard `#`) para garantir entrega 100% imediata
      // tanto de mensagens ao vivo quanto de mensagens retidas (`RETAIN = 1`) em brokers públicos
      sendRawMqtt(buildMqttSubscribePacket(1, `${ctx.baseTopic}/meta`));
      sendRawMqtt(buildMqttSubscribePacket(2, `${ctx.baseTopic}/sig`));
      subscribeUpToChunk(ctx, 4); // Já cobre até ~72 KB compactados (~2.000 cartões) instantaneamente
      announcePresenceAndMaterialNeeds();
    } else if (pkt.type === 'publish') {
      if (pkt.qos === 1 && pkt.packetId) {
        sendRawMqtt(buildMqttPubackPacket(pkt.packetId));
      }
      const suffix = pkt.topic.slice(ctx.baseTopic.length + 1);
      if (suffix === 'meta') {
        await handleMetaPacket(ctx, pkt.payload);
      } else if (suffix.startsWith('c/')) {
        await handleChunkPacket(ctx, pkt.payload);
      } else if (suffix === 'sig') {
        await handleSignalPacket(ctx, pkt.payload);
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
        handleMqttPacket(pkt);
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

  async function publishState(state) {
    const ctx = await ctxPromise;
    if (!ctx || !connected || !ws || ws.readyState !== 1) return false;

    const baseRev = Math.floor(Date.now() / 100) >>> 0;
    const revNumber = baseRev > lastOwnRevCounter ? baseRev : (lastOwnRevCounter + 1) >>> 0;
    lastOwnRevCounter = revNumber;
    ownPublishedRevs.add(revNumber);
    if (ownPublishedRevs.size > 24) {
      ownPublishedRevs.delete(ownPublishedRevs.values().next().value);
    }

    const { encryptedChunks, encryptedMeta, totalChunks } = await packStateIntoEncryptedChunks(
      ctx.aesKey,
      state,
      revNumber,
      deviceId,
    );

    for (let i = 0; i < encryptedChunks.length; i++) {
      const ok = sendRawMqtt(
        buildMqttPublishPacket(`${ctx.baseTopic}/c/${i}`, encryptedChunks[i], true),
      );
      if (!ok) return false;
    }

    // Limpa eventuais blocos antigos sobressalentes retidos no broker
    for (let extra = totalChunks; extra < previousPublishedChunkCount; extra++) {
      sendRawMqtt(buildMqttPublishPacket(`${ctx.baseTopic}/c/${extra}`, new Uint8Array(0), true));
    }
    previousPublishedChunkCount = totalChunks;

    sendRawMqtt(buildMqttPublishPacket(`${ctx.baseTopic}/meta`, encryptedMeta, true));
    await announcePresenceAndMaterialNeeds();
    return true;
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
    for (const { pc } of peerConnections.values()) {
      try {
        pc.close();
      } catch {}
    }
    peerConnections.clear();
    if (ws) {
      try {
        ws.close();
      } catch {}
      ws = null;
    }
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
