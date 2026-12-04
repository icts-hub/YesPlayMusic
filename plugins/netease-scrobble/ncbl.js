// Pure-JS NCBL v3 crypto, RFC 8878 Zstandard (Raw_Block), PLV/PLD builders, and multipart uploader.
// Runs inside the YesPlayMusic QuickJS-ng sandbox using standard ES2023 typed arrays only.

const encoder = new TextEncoder();

export function utf8Encode(str) {
  return encoder.encode(String(str ?? ""));
}

export function concatBytes(arrays) {
  let total = 0;
  for (let i = 0; i < arrays.length; i++) total += arrays[i].length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (let i = 0; i < arrays.length; i++) {
    out.set(arrays[i], offset);
    offset += arrays[i].length;
  }
  return out;
}

let rngState = ((Date.now() ^ 0x9e3779b9) >>> 0) || 0x12345678;

export function randomBytes(len) {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    rngState ^= rngState << 13;
    rngState ^= rngState >>> 17;
    rngState ^= rngState << 5;
    const mixed = (rngState ^ Math.floor(Math.random() * 0x100000000)) >>> 0;
    out[i] = (mixed >>> ((i & 3) * 8)) & 0xff;
  }
  return out;
}

export function randomHex(byteLen) {
  const bytes = randomBytes(byteLen);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

export function randomUUIDCompact() {
  const u = randomBytes(16);
  u[6] = (u[6] & 0x0f) | 0x40;
  u[8] = (u[8] & 0x3f) | 0x80;
  let hex = "";
  for (let i = 0; i < u.length; i++) {
    hex += u[i].toString(16).padStart(2, "0");
  }
  return hex;
}

export function readU16LE(u8, off = 0) {
  return new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getUint16(off, true);
}

export function readU32LE(u8, off = 0) {
  return new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getUint32(off, true);
}

export function writeU16LE(u8, val, off = 0) {
  new DataView(u8.buffer, u8.byteOffset, u8.byteLength).setUint16(off, val & 0xffff, true);
}

export function writeU32LE(u8, val, off = 0) {
  new DataView(u8.buffer, u8.byteOffset, u8.byteLength).setUint32(off, val >>> 0, true);
}

function u16le(val) {
  const b = new Uint8Array(2);
  writeU16LE(b, val, 0);
  return b;
}

function u32le(val) {
  const b = new Uint8Array(4);
  writeU32LE(b, val, 0);
  return b;
}

// ---- RFC 8878 Zstandard (Raw_Block) ----
/**
 * Pure-JS RFC 8878 Zstandard compressor emitting valid Raw_Block frames.
 */
export function zstdCompress(input) {
  const u8 = input instanceof Uint8Array ? input : utf8Encode(input);
  const len = u8.length >>> 0;
  // Magic: 0xFD2FB528 LE; FHD: Frame_Content_Size_Flag=2 (4-byte FCS), Single_Segment_Flag=1 -> 0xa0
  const header = new Uint8Array(9);
  header[0] = 0x28;
  header[1] = 0xb5;
  header[2] = 0x2f;
  header[3] = 0xfd;
  header[4] = 0xa0;
  writeU32LE(header, len, 5);

  const chunks = [header];
  const maxBlock = 131072; // 128 KiB max ZSTD block size
  if (len === 0) {
    chunks.push(new Uint8Array([0x01, 0x00, 0x00]));
  } else {
    for (let off = 0; off < len; off += maxBlock) {
      const end = Math.min(off + maxBlock, len);
      const bSize = end - off;
      const last = end >= len ? 1 : 0;
      const bh = last | (0 << 1) | (bSize << 3);
      chunks.push(
        new Uint8Array([bh & 0xff, (bh >>> 8) & 0xff, (bh >>> 16) & 0xff]),
        u8.subarray(off, end)
      );
    }
  }
  return concatBytes(chunks);
}

// ---- ChaCha20 (RFC 7539) ----
const SIGMA = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574];

const rotl = (x, n) => ((x << n) | (x >>> (32 - n))) >>> 0;

function quarterRound(s, a, b, c, d) {
  s[a] = (s[a] + s[b]) >>> 0;
  s[d] ^= s[a];
  s[d] = rotl(s[d], 16);
  s[c] = (s[c] + s[d]) >>> 0;
  s[b] ^= s[c];
  s[b] = rotl(s[b], 12);
  s[a] = (s[a] + s[b]) >>> 0;
  s[d] ^= s[a];
  s[d] = rotl(s[d], 8);
  s[c] = (s[c] + s[d]) >>> 0;
  s[b] ^= s[c];
  s[b] = rotl(s[b], 7);
}

function chachaBlock(key, counter, nonce) {
  const state = new Uint32Array(16);
  state[0] = SIGMA[0];
  state[1] = SIGMA[1];
  state[2] = SIGMA[2];
  state[3] = SIGMA[3];
  const keyView = new DataView(key.buffer, key.byteOffset, key.byteLength);
  for (let i = 0; i < 8; i++) state[4 + i] = keyView.getUint32(i * 4, true);
  state[12] = counter >>> 0;
  const nonceView = new DataView(nonce.buffer, nonce.byteOffset, nonce.byteLength);
  state[13] = nonceView.getUint32(0, true);
  state[14] = nonceView.getUint32(4, true);
  state[15] = nonceView.getUint32(8, true);

  const work = state.slice();
  for (let i = 0; i < 10; i++) {
    quarterRound(work, 0, 4, 8, 12);
    quarterRound(work, 1, 5, 9, 13);
    quarterRound(work, 2, 6, 10, 14);
    quarterRound(work, 3, 7, 11, 15);
    quarterRound(work, 0, 5, 10, 15);
    quarterRound(work, 1, 6, 11, 12);
    quarterRound(work, 2, 7, 8, 13);
    quarterRound(work, 3, 4, 9, 14);
  }

  const out = new Uint8Array(64);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 16; i++) {
    outView.setUint32(i * 4, (work[i] + state[i]) >>> 0, true);
  }
  return out;
}

export function chacha20(key, counter, nonce, data) {
  const out = new Uint8Array(data.length);
  for (let off = 0; off < data.length; off += 64) {
    const ks = chachaBlock(key, (counter + (off >>> 6)) >>> 0, nonce);
    const end = Math.min(off + 64, data.length);
    for (let i = off; i < end; i++) {
      out[i] = data[i] ^ ks[i - off];
    }
  }
  return out;
}

// ---- RSA-256 Key Wrap ----
const RSA_N = 0xfd90bd466ff9bc8a3fec2fbcf263b90d5c564879fa5d7aab89b31c1d5cb4139dn;
const RSA_E = 65537n;

function beToBig(buf) {
  let n = 0n;
  for (let i = 0; i < buf.length; i++) n = (n << 8n) | BigInt(buf[i]);
  return n;
}

function bigToBe(n, len) {
  const out = new Uint8Array(len);
  for (let i = len - 1; i >= 0; i--) {
    out[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return out;
}

function modPow(base, exp, mod) {
  let result = 1n;
  base %= mod;
  while (exp > 0n) {
    if (exp & 1n) result = (result * base) % mod;
    base = (base * base) % mod;
    exp >>= 1n;
  }
  return result;
}

export function rsaWrap(keyA) {
  return bigToBe(modPow(beToBig(keyA), RSA_E, RSA_N), 32);
}

// ---- NCBL v3 Container Encryption ----
export const MAGIC = utf8Encode("NCBL");
export const NCBL_VERSION = 3;
export const HEADER_FIXED_LEN = 70;
export const META_BLOCK_TYPE = 0x4343;
export const DEFAULT_MAX_FRAME = 0x8000;

export function encryptNCBL(meta, body, opts = {}) {
  const metaBuf = meta instanceof Uint8Array ? meta : utf8Encode(meta);
  const bodyBuf = body instanceof Uint8Array ? body : utf8Encode(body);
  const maxFrame = opts.maxFrame || DEFAULT_MAX_FRAME;

  const keyA = opts.keyA ? new Uint8Array(opts.keyA) : randomBytes(32);
  if (keyA[0] >= 0xa3) keyA[0] = 0xa2;

  const keyB = rsaWrap(keyA);

  const uuid = opts.uuid ? new Uint8Array(opts.uuid) : randomBytes(16);
  if (!opts.uuid) {
    uuid[6] = (uuid[6] & 0x0f) | 0x40;
    uuid[8] = (uuid[8] & 0x3f) | 0x80;
  }
  const nonce = uuid.subarray(0, 12);
  const counter = readU32LE(uuid, 12) >>> 2;
  const baseSeq = opts.baseSeq ?? readU16LE(randomBytes(2), 0);

  const metaCipher = chacha20(keyB, counter, nonce, metaBuf);
  const metaBlock = concatBytes([
    u16le(META_BLOCK_TYPE),
    u16le(metaCipher.length),
    metaCipher,
  ]);
  const headerLen = HEADER_FIXED_LEN + metaBlock.length;

  const compressed = zstdCompress(bodyBuf);

  const frames = [];
  let seq = baseSeq;
  for (let off = 0; off < compressed.length || off === 0; off += maxFrame) {
    const slice = compressed.subarray(off, Math.min(off + maxFrame, compressed.length));
    const cipher = chacha20(keyA, counter, nonce, slice);
    frames.push(u16le(cipher.length), u32le(seq >>> 0), cipher);
    seq++;
    if (compressed.length === 0) break;
  }

  const trailing = concatBytes(frames);
  const frameCount = seq - baseSeq;

  const header = new Uint8Array(HEADER_FIXED_LEN);
  header.set(MAGIC, 0);
  writeU32LE(header, NCBL_VERSION, 4);
  writeU16LE(header, headerLen, 8);
  header.set(uuid, 10);
  header.set(keyB, 26);
  writeU32LE(header, baseSeq >>> 0, 58);
  writeU32LE(header, (baseSeq + frameCount - 1) >>> 0, 62);
  writeU32LE(header, trailing.length, 66);

  return concatBytes([header, metaBlock, trailing]);
}

// ---- Record Formatting & PLV/PLD Builders ----
export const FIELD_SEP = "\x01";

export function buildRecord({ time, action, data }) {
  const json = typeof data === "string" ? data : JSON.stringify(data);
  return [time, action, json].join(FIELD_SEP);
}

export function buildRecords(records) {
  return records.map(buildRecord).join("");
}

export function buildPlv(ctx, song, source) {
  const now = Date.now();
  const addRefer = `[F:63][${now}#933#${ctx.app.version}#${ctx.app.versionCode}#c9156c3][e][2][23][cell_pc_songlist_song:2|page_pc_songlist_songflow|page_mine_like_music][${song.id}:song:x:x|:::|${source.id}:list::]`;
  const multiRefers = [
    "[F:26][s][18][_ai]",
    "[F:26][s][12][_ai]",
    `[F:63][${now}#933#${ctx.app.version}#${ctx.app.versionCode}#c9156c3][e][2][8][cell_pc_main_tab_entrance:6|page_pc_main_tab][我喜欢的音乐:spm::|:::]`,
    "[F:26][s][5][_ai]",
    "[F:26][s][0][_ai]",
  ];

  return {
    mode: "circulation",
    download: 0,
    alg: "",
    status: "front",
    id: String(song.id),
    bitrate: song.bitrate,
    type: "song",
    is_listentogether: 0,
    source: source.name,
    is_heart: 0,
    resource_ratio: "",
    resource_time: song.time,
    musiceffect_id: "",
    app_mode: 2,
    bitrate_level: song.level,
    _addrefer: addRefer,
    _multirefers: multiRefers,
    vipType: ctx.auth.vipType,
    fee: 1,
    file: 4,
    rightSource: 0,
    sourceId: source.id,
    sourcetype: source.type,
    libra_abt: "",
    channel: ctx.app.channel,
    curStartChannel: "",
  };
}

export function buildPld(ctx, song, source, played, endReason) {
  const now = Date.now();
  const addRefer = `[F:63][${now}#616#${ctx.app.version}#${ctx.app.versionCode}#c9156c3][e][2][92][btn_pc_cover_play|cell_pc_songlist_song:6|page_pc_songlist_songflow|page_mine_like_music][:::|${song.id}:song:x:x|:::|${source.id}:list::]`;
  const multiRefers = [
    "[F:26][s][87][_ai]",
    "[F:26][s][81][_ai]",
    "[F:26][s][75][_ai]",
    "[F:26][s][69][_ai]",
    "[F:26][s][63][_ai]",
  ];
  const resolvedEnd = endReason || (played >= song.time - 5 ? "playend" : "interrupt");

  return {
    mode: "circulation",
    download: 0,
    alg: "",
    status: "front",
    id: String(song.id),
    time: played,
    type: "song",
    is_listentogether: 0,
    source: source.name,
    is_heart: 0,
    realtime: played,
    resource_ratio: "",
    resource_time: song.time,
    musiceffect_id: "1001",
    app_mode: 1,
    lyriceffect: "default",
    displayMode: "classic",
    bitrate: song.bitrate,
    bitrate_level: song.level,
    _addrefer: addRefer,
    _multirefers: multiRefers,
    vipType: ctx.auth.vipType,
    fee: 8,
    file: 4,
    rightSource: 0,
    sourceId: source.id,
    sourcetype: source.type,
    end: resolvedEnd,
    libra_abt: "",
    channel: ctx.app.channel,
    curStartChannel: "",
  };
}

// ---- Cookie & Device Context ----

/**
 * Parses cookie string or raw MUSIC_U token without URL-decoding (+ in MUSIC_U must remain +).
 */
export function parseCookie(raw) {
  if (raw && typeof raw === "object") return { ...raw };
  const s = String(raw || "").trim().replace(/;+\s*$/, "");
  if (!s) return {};
  if (!s.includes(";")) {
    const idx = s.indexOf("=");
    const key = idx > 0 ? s.slice(0, idx).trim() : "";
    const val = idx > 0 ? s.slice(idx + 1).trim() : "";
    const looksLikePair =
      idx > 0 &&
      /^[A-Za-z0-9_.-]+$/.test(key) &&
      val.length > 0 &&
      !/^=+$/.test(val);
    if (!looksLikePair) return { MUSIC_U: s };
  }
  const obj = {};
  for (const part of s.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      const key = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      if (key) obj[key] = val;
    }
  }
  return obj;
}

export function generateDeviceProfile() {
  const macBytes = [];
  for (let i = 0; i < 6; i++) {
    macBytes.push(randomHex(1).toUpperCase());
  }
  const suffix = randomHex(32);
  const middle = randomHex(20).toUpperCase();
  return {
    deviceId: randomHex(16),
    cid: `${randomHex(3)}.${Date.now()}.01.0`,
    nuid: randomHex(16),
    ti: randomHex(16),
    clientSign: `${macBytes.join(":")}@@@${middle}@@@@@@${suffix}`,
    model: "YesPlayMusic-PC",
  };
}

export function buildContext(cookies, persistentDevice = {}) {
  const cookieObj = parseCookie(cookies);
  return {
    app: {
      id: cookieObj.appid || "",
      urs: "",
      pid: "",
      nsm: cookieObj.WEVNSM || "1.0.0",
      cid: cookieObj.WNMCID || persistentDevice.cid || `${randomHex(3)}.${Date.now()}.01.0`,
      channel: cookieObj.channel || "netease",
      version: cookieObj.appver || "3.1.35",
      versionCode: cookieObj.versioncode || "205293",
      buildCode: cookieObj.buildver || "",
      buildType: "release",
      packageId: "",
    },
    device: {
      id: cookieObj.deviceId || cookieObj.sDeviceId || persistentDevice.deviceId || "",
      ti: cookieObj.NMTID || persistentDevice.ti || "",
      sign: cookieObj.clientSign || persistentDevice.clientSign || "",
      model: cookieObj.mode || cookieObj.mobilename || persistentDevice.model || "",
      nnid: cookieObj._ntes_nnid || ",",
      nuid: cookieObj._ntes_nuid || persistentDevice.nuid || "",
      csrf: cookieObj.__csrf || "",
      systemType: "pc",
      systemVersion: cookieObj.osver || "Microsoft-Windows-10-Professional-build-19045-64bit",
    },
    auth: {
      id: String(cookieObj.uid || ""),
      token: cookieObj.MUSIC_U || "",
      sessionId: cookieObj["JSESSIONID-WYYY"] || "",
      vipType: String(cookieObj.vipType ?? ""),
    },
    startTime: Date.now(),
    processId: Math.floor(Math.random() * 90000) + 10000,
  };
}

export function buildCookieStr(ctx) {
  return [
    `JSESSIONID-WYYY=${ctx.auth.sessionId}`,
    `MUSIC_U=${ctx.auth.token}`,
    `NMTID=${ctx.device.ti}`,
    `WEVNSM=${ctx.app.nsm}`,
    `WNMCID=${ctx.app.cid}`,
    `__csrf=${ctx.device.csrf}`,
    "__remember_me=true",
    "_iuqxldmzr_=33",
    `_ntes_nnid=${ctx.device.nnid}`,
    `_ntes_nuid=${ctx.device.nuid}`,
    `appver=${ctx.app.version}.${ctx.app.versionCode}`,
    `channel=${ctx.app.channel}`,
    `clientSign=${ctx.device.sign}`,
    `deviceId=${ctx.device.id}`,
    `mode=${ctx.device.model}`,
    "ntes_kaola_ad=1",
    `os=${ctx.device.systemType}`,
    `osver=${ctx.device.systemVersion}`,
  ].join("; ");
}

export function buildMetaJson(ctx) {
  return JSON.stringify({
    "JSESSIONID-WYYY": ctx.auth.sessionId,
    MUSIC_U: ctx.auth.token,
    NMTID: ctx.device.ti,
    WEVNSM: ctx.app.nsm,
    WNMCID: ctx.app.cid,
    __csrf: ctx.device.csrf,
    _iuqxldmzr_: "33",
    _ntes_nnid: ctx.device.nnid,
    _ntes_nuid: ctx.device.nuid,
    appver: `${ctx.app.version}.${ctx.app.versionCode}`,
    channel: ctx.app.channel,
    clientSign: ctx.device.sign,
    deviceId: ctx.device.id,
    mode: ctx.device.model,
    ntes_kaola_ad: "1",
    os: ctx.device.systemType,
    osver: ctx.device.systemVersion,
  });
}

// ---- Multipart Construction & Upload ----
export function buildMultipart(payload) {
  const boundary = randomUUIDCompact();
  const fileName = `op_${Math.floor(Math.random() * 90000) + 10000}_0_${Math.floor(Math.random() * 4294967295) + 1}`;
  const CRLF = "\r\n";
  const headerLines = [
    `--${boundary}`,
    `Content-Disposition: form-data; name="file"; filename="${fileName}"`,
    "Content-Type: multipart/form-data",
    "",
    "",
  ].join(CRLF);
  const footer = `${CRLF}--${boundary}--${CRLF}`;

  return {
    boundary,
    fileName,
    multipartBody: concatBytes([
      utf8Encode(headerLines),
      payload instanceof Uint8Array ? payload : new Uint8Array(payload),
      utf8Encode(footer),
    ]),
  };
}

const UPLOAD_ENDPOINTS = [
  "https://clientlog3.music.163.com/api/clientlog/encrypt/upload?multiupload=true",
  "https://clientlog.music.163.com/api/clientlog/encrypt/upload?multiupload=true",
];

export async function uploadNcbl(ctx, records, fetchImpl = fetch) {
  const metaJson = buildMetaJson(ctx);
  const cookieStr = buildCookieStr(ctx);
  const bodyStr = buildRecords(records);
  const payload = encryptNCBL(metaJson, bodyStr);
  const { boundary, fileName, multipartBody } = buildMultipart(payload);

  let lastErr = null;
  for (let i = 0; i < UPLOAD_ENDPOINTS.length; i++) {
    const url = UPLOAD_ENDPOINTS[i];
    try {
      const resp = await fetchImpl(url, {
        method: "POST",
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          Referer: "https://music.163.com/di",
          "User-Agent": `Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/${ctx.app.version}`,
          "Accept-Encoding": "gzip,deflate",
          "Accept-Language": "zh-CN,zh;q=0.8",
          Cookie: cookieStr,
        },
        body: multipartBody,
        signal: AbortSignal.timeout(15000),
      });
      let respBody = null;
      try {
        respBody = await resp.json();
      } catch (_) {
        respBody = { code: resp.status };
      }
      const success =
        respBody?.code === 200 &&
        Array.isArray(respBody?.data?.successfiles) &&
        respBody.data.successfiles.includes(fileName);
      return { success, fileName, payload, respBody, endpoint: url };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("NCBL upload failed");
}

export async function reportPlv(ctx, song, source, ts = Math.floor(Date.now() / 1000), fetchImpl = fetch) {
  const records = [{ time: ts, action: "_plv", data: buildPlv(ctx, song, source) }];
  return uploadNcbl(ctx, records, fetchImpl);
}

export async function reportPld(ctx, song, source, playedSec, endReason, ts = Math.floor(Date.now() / 1000), fetchImpl = fetch) {
  const clamped = Math.max(1, Math.min(Math.round(playedSec), Math.max(1, Math.round(song.time))));
  const records = [{ time: ts, action: "_pld", data: buildPld(ctx, song, source, clamped, endReason) }];
  return uploadNcbl(ctx, records, fetchImpl);
}
