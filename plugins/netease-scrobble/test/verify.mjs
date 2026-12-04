import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

// ---- 1. Mock YesPlayMusic QuickJS `host` and `fetch` before importing plugin modules ----
const storageMap = new Map();
storageMap.set("cookies", {
  MUSIC_U: "abc+def/ghi==+123",
  __csrf: "csrf_token_001",
  uid: "10086",
  vipType: "11",
});
storageMap.set("account", { id: "10086", name: "Tester", imageUrl: "" });

const settingsMap = new Map([
  ["enabled", "true"],
  ["matchOtherSources", ""],
  ["cookie", ""],
]);

const capturedFetches = [];

globalThis.host = {
  platform: "windows",
  arch: "amd64",
  dir: rootDir,
  dataDir: path.join(rootDir, ".mock-data"),
  storage: {
    get: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    set: (k, v) => {
      if (v === null || v === undefined) storageMap.delete(k);
      else storageMap.set(k, v);
    },
    remove: (k) => storageMap.delete(k),
  },
  setting: (k) => settingsMap.get(k) ?? "",
  language: () => "zh-CN",
  t: (text) => text,
  openURL: () => {},
  crypto: {
    md5: (text) => crypto.createHash("md5").update(String(text), "utf8").digest("hex"),
    aesEcbEncrypt: (key, text) => {
      const cipher = crypto.createCipheriv("aes-128-ecb", Buffer.from(key, "utf8"), null);
      cipher.setAutoPadding(true);
      return Buffer.concat([cipher.update(String(text), "utf8"), cipher.final()]).toString("hex");
    },
  },
  signInPrompt: () => {},
  spawn: () => {
    throw new Error("spawn disabled in test");
  },
};

globalThis.fetch = async (url, init = {}) => {
  let parsedFileName = "";
  if (init.body instanceof Uint8Array) {
    const headText = Buffer.from(init.body.subarray(0, 256)).toString("utf8");
    const m = headText.match(/filename="([^"]+)"/);
    if (m) parsedFileName = m[1];
  }
  capturedFetches.push({ url, init });
  return {
    ok: true,
    status: 200,
    headers: { getSetCookie: () => [] },
    async json() {
      return { code: 200, data: { successfiles: parsedFileName ? [parsedFileName] : [] } };
    },
    async text() {
      return "{}";
    },
  };
};

// Import plugin modules after globals are mounted
const ncbl = await import("../ncbl.js");
const trackerMod = await import("../tracker.js");
const pluginMod = await import("../index.js");

const {
  zstdCompress,
  chacha20,
  rsaWrap,
  encryptNCBL,
  buildPlv,
  buildPld,
  buildRecords,
  parseCookie,
  buildContext,
  buildMetaJson,
  readU16LE,
  readU32LE,
  FIELD_SEP,
} = ncbl;
const { PlaybackTracker, parseQueueFrom } = trackerMod;

function extractMultipartPayload(contentType, bodyU8) {
  const m = String(contentType || "").match(/boundary=([^\s;]+)/);
  assert.ok(m, "Content-Type should contain multipart boundary");
  const boundary = m[1];
  const buf = Buffer.from(bodyU8);
  const headerMarker = Buffer.from("\r\n\r\n", "utf8");
  const footerMarker = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");

  const headerStart = buf.indexOf(`--${boundary}\r\n`);
  assert.equal(headerStart, 0, "Multipart should start with boundary");
  const headerEnd = buf.indexOf(headerMarker, headerStart);
  assert.ok(headerEnd > 0, "Multipart headers should terminate with CRLFCRLF");
  const footerStart = buf.lastIndexOf(footerMarker);
  assert.equal(footerStart + footerMarker.length, buf.length, "Multipart should end with closing boundary");

  const headersText = buf.subarray(0, headerEnd).toString("utf8");
  const fileMatch = headersText.match(/filename="([^"]+)"/);
  assert.ok(fileMatch, "Multipart header should include filename");

  return {
    fileName: fileMatch[1],
    payload: new Uint8Array(buf.subarray(headerEnd + headerMarker.length, footerStart)),
  };
}

function decryptNcblMeta(payload) {
  assert.ok(payload.length >= 74, "NCBL payload shorter than header");
  const magic = Buffer.from(payload.subarray(0, 4)).toString("ascii");
  assert.equal(magic, "NCBL");
  assert.equal(readU32LE(payload, 4), 3, "NCBL version must be 3");

  const headerLen = readU16LE(payload, 8);
  const uuid = payload.subarray(10, 26);
  const keyB = payload.subarray(26, 58);
  const baseSeq = readU32LE(payload, 58);
  const endSeq = readU32LE(payload, 62);
  const trailingLen = readU32LE(payload, 66);

  assert.equal(headerLen + trailingLen, payload.length, "NCBL headerLen + trailingLen must equal total length");
  assert.equal(readU16LE(payload, 70), 0x4343, "Meta block type must be 0x4343");
  const metaCipherLen = readU16LE(payload, 72);
  assert.equal(70 + 4 + metaCipherLen, headerLen, "Meta block length must match headerLen");

  const nonce = uuid.subarray(0, 12);
  const counter = readU32LE(uuid, 12) >>> 2;
  const metaPlain = chacha20(keyB, counter, nonce, payload.subarray(74, 74 + metaCipherLen));
  return {
    headerLen,
    uuid,
    keyB,
    baseSeq,
    endSeq,
    trailingLen,
    nonce,
    counter,
    meta: JSON.parse(Buffer.from(metaPlain).toString("utf8")),
  };
}

function decryptNcblFrames(payload, keyA) {
  const info = decryptNcblMeta(payload);
  assert.deepEqual(Array.from(info.keyB), Array.from(rsaWrap(keyA)), "keyB must equal rsaWrap(keyA)");
  let off = info.headerLen;
  let seq = info.baseSeq;
  const zstdChunks = [];

  while (off < payload.length) {
    const frameLen = readU16LE(payload, off);
    const frameSeq = readU32LE(payload, off + 2);
    assert.equal(frameSeq, seq, "Frame sequence must increment sequentially");
    const cipher = payload.subarray(off + 6, off + 6 + frameLen);
    zstdChunks.push(Buffer.from(chacha20(keyA, info.counter, info.nonce, cipher)));
    off += 6 + frameLen;
    seq++;
  }
  assert.equal(seq - 1, info.endSeq, "Last frame sequence must equal endSeq");

  const compressed = Buffer.concat(zstdChunks);
  assert.deepEqual(Array.from(compressed.subarray(0, 4)), [0x28, 0xb5, 0x2f, 0xfd], "ZSTD magic mismatch");
  return {
    meta: info.meta,
    body: zlib.zstdDecompressSync(compressed).toString("utf8"),
  };
}

function decryptEapiParams(hexParams) {
  const decipher = crypto.createDecipheriv("aes-128-ecb", Buffer.from("e82ckenh8dichen8", "utf8"), null);
  decipher.setAutoPadding(true);
  const plain = Buffer.concat([
    decipher.update(Buffer.from(hexParams, "hex")),
    decipher.final(),
  ]).toString("utf8");
  const parts = plain.split("-36cd479b6b5-");
  return { path: parts[0], payload: JSON.parse(parts[1]), digest: parts[2] };
}

// ---- Test 1: Pure-JS Zstandard (RFC 8878 Raw_Block) Compression ----
{
  const emptyZstd = zstdCompress(new Uint8Array(0));
  assert.equal(zlib.zstdDecompressSync(Buffer.from(emptyZstd)).length, 0, "Empty buffer zstd round-trip");

  const shortText = "网易云听歌时长测试_hello_ncbl_zstd_123";
  const shortZstd = zstdCompress(new TextEncoder().encode(shortText));
  assert.equal(
    zlib.zstdDecompressSync(Buffer.from(shortZstd)).toString("utf8"),
    shortText,
    "Short UTF-8 zstd round-trip"
  );

  // Multi-block > 131072 bytes (200,000 bytes)
  const bigInput = new Uint8Array(200000);
  for (let i = 0; i < bigInput.length; i++) {
    bigInput[i] = (i * 131 + (i >> 8)) & 0xff;
  }
  const bigZstd = zstdCompress(bigInput);
  const bigOut = zlib.zstdDecompressSync(Buffer.from(bigZstd));
  assert.equal(bigOut.length, bigInput.length, "Multi-block zstd output length");
  assert.ok(Buffer.from(bigInput).equals(bigOut), "Multi-block zstd content equality");
  console.log("[PASS] Test 1: Pure-JS RFC 8878 Zstandard (empty, short UTF-8, 200KB multi-block)");
}

// ---- Test 2: Cookie Parsing, NCBL v3 ZSTD Layout, and Live index.js Recent-Play + NCBL Uploads ----
{
  const parsedFull = parseCookie("MUSIC_U=abc+def==; __csrf=tok123");
  assert.equal(parsedFull.MUSIC_U, "abc+def==", "parseCookie must preserve '+' in MUSIC_U");
  assert.equal(parsedFull.__csrf, "tok123");

  const parsedTokenOnly = parseCookie("raw+token+only==");
  assert.equal(parsedTokenOnly.MUSIC_U, "raw+token+only==", "parseCookie should accept bare MUSIC_U");

  // Deterministic NCBL container test (decrypt both metaBlock and ZSTD payload frames)
  const fixedKeyA = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  const fixedUuid = Uint8Array.from({ length: 16 }, (_, i) => (i * 17 + 3) & 0xff);
  fixedUuid[6] = (fixedUuid[6] & 0x0f) | 0x40;
  fixedUuid[8] = (fixedUuid[8] & 0x3f) | 0x80;

  const ctx = buildContext({ MUSIC_U: "abc+def/ghi==+123", uid: "10086", vipType: "11" }, {
    deviceId: "dev001",
    cid: "cid001",
    nuid: "nuid001",
    ti: "ti001",
    clientSign: "sign001",
    model: "YesPlayMusic-PC",
  });
  const song = { id: 518066366, name: "测试歌曲", artist: "测试歌手", bitrate: 320, level: "exhigh", time: 240 };
  const source = { id: "36780169", type: "track", name: "list" };

  const plvPayload = encryptNCBL(
    buildMetaJson(ctx),
    buildRecords([{ time: 1700000000, action: "_plv", data: buildPlv(ctx, song, source) }]),
    { keyA: fixedKeyA, uuid: fixedUuid, baseSeq: 12 }
  );
  const pldPayload = encryptNCBL(
    buildMetaJson(ctx),
    buildRecords([{ time: 1700000185, action: "_pld", data: buildPld(ctx, song, source, 185) }]),
    { keyA: fixedKeyA, uuid: fixedUuid, baseSeq: 13 }
  );

  const plvDec = decryptNcblFrames(plvPayload, fixedKeyA);
  assert.equal(plvDec.meta.MUSIC_U, "abc+def/ghi==+123");
  assert.equal(plvDec.meta.os, "pc");
  const plvParts = plvDec.body.split(FIELD_SEP);
  assert.equal(plvParts[1], "_plv");
  const plvJson = JSON.parse(plvParts[2]);
  assert.equal(plvJson.id, "518066366");
  assert.equal(plvJson.sourceId, "36780169");
  assert.equal(plvJson.resource_time, 240);

  const pldDec = decryptNcblFrames(pldPayload, fixedKeyA);
  const pldParts = pldDec.body.split(FIELD_SEP);
  assert.equal(pldParts[1], "_pld");
  const pldJson = JSON.parse(pldParts[2]);
  assert.equal(pldJson.id, "518066366");
  assert.equal(pldJson.time, 185);
  assert.equal(pldJson.realtime, 185);
  assert.equal(pldJson.resource_time, 240);
  assert.equal(pldJson.end, "interrupt");

  // Live end-to-end upload via index.js tracker -> startplay + _plv + _pld
  capturedFetches.length = 0;
  let now = 1000000;
  pluginMod.tracker.nowFn = () => now;
  const track = {
    id: "518066366",
    source: "netease",
    name: "测试歌曲",
    artists: [{ name: "测试歌手" }],
    album: { id: "999", name: "测试专辑" },
    duration: 240000,
  };
  const snap = (position) => ({
    tracks: [track],
    index: 0,
    position,
    from: "playlist:netease/36780169",
  });

  pluginMod.tracker.onPlayerSnapshot(snap(0), now);
  now += 5000;
  pluginMod.tracker.onPlayerSnapshot(snap(5), now); // triggers startplay + _plv
  now += 40000;
  pluginMod.tracker.onPlayerSnapshot(snap(45), now);
  now += 35000;
  pluginMod.tracker.onIdle(now); // settles _pld (+45s)

  await new Promise((r) => setTimeout(r, 80));

  assert.equal(
    capturedFetches.length,
    3,
    `Expected 3 uploads (startplay, _plv, _pld), got ${capturedFetches.length}: ${capturedFetches.map((c) => c.url).join(", ")}`
  );

  // 1) startplay request
  const startplayCall = capturedFetches[0];
  assert.equal(startplayCall.url, "https://clientlog.music.163.com/eapi/feedback/weblog");
  const bodyParams = new URLSearchParams(startplayCall.init.body);
  const decStartplay = decryptEapiParams(bodyParams.get("params"));
  assert.equal(decStartplay.path, "/api/feedback/weblog");
  assert.equal(decStartplay.payload.header.os, "osx");
  assert.equal(decStartplay.payload.header.MUSIC_U, "abc+def/ghi==+123");
  const logsArr = JSON.parse(decStartplay.payload.logs);
  assert.equal(logsArr[0].action, "startplay");
  assert.equal(logsArr[0].json.id, 518066366);
  assert.equal(logsArr[0].json.content, "id=36780169");

  // 2 & 3) NCBL _plv and _pld uploads
  for (const call of capturedFetches.slice(1)) {
    assert.equal(call.url, "https://clientlog3.music.163.com/api/clientlog/encrypt/upload?multiupload=true");
    assert.ok(call.init.body instanceof Uint8Array, "fetch body must be raw Uint8Array");
    const { payload } = extractMultipartPayload(call.init.headers["Content-Type"], call.init.body);
    const metaInfo = decryptNcblMeta(payload);
    assert.equal(metaInfo.meta.MUSIC_U, "abc+def/ghi==+123", "Live NCBL meta preserves '+' in MUSIC_U");
    assert.equal(metaInfo.meta.os, "pc");
  }
  console.log("[PASS] Test 2: NCBL v3 ZSTD layout, ChaCha20/RSA-256, startplay recent sync, and multipart upload");
}

// ---- Test 3: Real Windows PowerShell (-EncodedCommand) Watcher Spawn Test ----
if (process.platform === "win32") {
  const tmpBase = path.join(os.tmpdir(), `ypm-test-${process.pid}-${Date.now()}`);
  const fakeDataDir = path.join(tmpBase, "plugin-data", "netease.scrobble");
  const fakePlayerJson = path.join(tmpBase, "player.json");
  fs.mkdirSync(fakeDataDir, { recursive: true });
  const samplePlayer = {
    tracks: [
      {
        id: "2651562175",
        source: "netease",
        name: "Fearless 无所畏惧",
        artists: [{ name: "HOYO-MiX" }],
        duration: 202000,
      },
    ],
    index: 0,
    position: 12,
    from: "playlist:netease/2995977532",
  };
  fs.writeFileSync(fakePlayerJson, JSON.stringify(samplePlayer), "utf8");

  const origDataDir = globalThis.host.dataDir;
  globalThis.host.dataDir = fakeDataDir;
  try {
    const { command, args } = pluginMod.buildWatcherInvocation();
    assert.equal(command, "powershell.exe");
    assert.ok(args.includes("-EncodedCommand"), "Windows watcher must use -EncodedCommand");

    const decodedLine = await new Promise((resolve, reject) => {
      const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
      let buf = "";
      let errBuf = "";
      const timer = setTimeout(() => {
        try { child.kill(); } catch (_) {}
        reject(new Error(`Watcher timed out. stderr=${errBuf}`));
      }, 10000);

      child.stderr.on("data", (d) => {
        errBuf += d.toString("utf8");
      });
      child.stdout.on("data", (d) => {
        buf += d.toString("utf8");
        const nl = buf.indexOf("\n");
        if (nl >= 0) {
          const line = buf.slice(0, nl).trim();
          clearTimeout(timer);
          try { child.kill(); } catch (_) {}
          resolve(line);
        }
      });
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on("exit", (code) => {
        if (!buf.includes("\n")) {
          clearTimeout(timer);
          reject(new Error(`Watcher exited early (${code}): ${errBuf}`));
        }
      });
    });

    assert.ok(decodedLine.startsWith("DATA:"), `Expected DATA: line, got: ${decodedLine}`);
    const parsed = JSON.parse(Buffer.from(decodedLine.slice(5), "base64").toString("utf8"));
    assert.deepEqual(parsed, samplePlayer, "Watcher decoded player.json must match UTF-8 JSON");

    // Verify self-termination when the spawning parent process exits abruptly
    const spawnedChildPid = await new Promise((resolve, reject) => {
      const helperScript = `
        const { spawn } = require("child_process");
        const c = spawn(${JSON.stringify(command)}, ${JSON.stringify(args)}, {
          detached: true,
          stdio: "ignore",
          windowsHide: true
        });
        c.unref();
        process.stdout.write(String(c.pid) + "\\n");
        setTimeout(() => process.exit(0), 2200);
      `;
      const launcher = spawn(process.execPath, ["-e", helperScript], { stdio: ["ignore", "pipe", "pipe"] });
      let pidOut = "";
      let pidResolved = false;
      launcher.stdout.on("data", (d) => {
        pidOut += d.toString("utf8");
        const n = Number.parseInt(pidOut.trim(), 10);
        if (Number.isFinite(n) && n > 0) pidResolved = true;
      });
      launcher.on("error", reject);
      launcher.on("exit", (code) => {
        const n = Number.parseInt(pidOut.trim(), 10);
        if (pidResolved && code === 0) resolve(n);
        else reject(new Error(`Launcher failed code=${code} out=${pidOut}`));
      });
    });

    const isPidAlive = (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        return e && e.code !== "ESRCH";
      }
    };

    const deadline = Date.now() + 5000;
    let exitedOnParentDeath = false;
    while (Date.now() < deadline) {
      if (!isPidAlive(spawnedChildPid)) {
        exitedOnParentDeath = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!exitedOnParentDeath) {
      try { process.kill(spawnedChildPid); } catch (_) {}
    }
    assert.ok(exitedOnParentDeath, `Watcher pid ${spawnedChildPid} should exit within ~4s after parent death`);

    console.log("[PASS] Test 3: Real Windows PowerShell -EncodedCommand watcher spawn, UTF-8 read, & parent-exit auto-cleanup");
  } finally {
    globalThis.host.dataDir = origDataDir;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
} else {
  console.log("[SKIP] Test 3: Non-Windows platform watcher spawn test skipped");
}

// ---- Test 4: PlaybackTracker Anti-Wind-Control & QuickJS Purity ----
{
  const events = [];
  let clock = 10_000_000;
  const t = new PlaybackTracker({
    nowFn: () => clock,
    onPlv: (s) => events.push({ type: "PLV", id: s.track.id }),
    onPld: (s, played, total) => events.push({ type: "PLD", id: s.track.id, played, total, src: s.sourceInfo }),
  });

  const trackA = { id: "1001", source: "netease", name: "Song A", duration: 240000 };
  const trackB = { id: "1002", source: "netease", name: "Song B", duration: 180000 };
  const trackC = { id: "1003", source: "netease", name: "Song C", duration: 200000 };

  t.onPlayerSnapshot({ tracks: [trackA], index: 0, position: 50, from: "album:@netease/777" }, clock);
  assert.equal(events.length, 0);

  clock += 4000;
  t.onPlayerSnapshot({ tracks: [trackA], index: 0, position: 54, from: "album:@netease/777" }, clock);
  assert.deepEqual(events.map((e) => e.type), ["PLV"]);

  clock += 6000;
  t.onPlayerSnapshot({ tracks: [trackA], index: 0, position: 60, from: "album:@netease/777" }, clock);

  clock += 2000;
  t.onPlayerSnapshot({ tracks: [trackA], index: 0, position: 200, from: "album:@netease/777" }, clock);

  clock += 35000;
  t.onPlayerSnapshot({ tracks: [trackA], index: 0, position: 235, from: "album:@netease/777" }, clock);

  clock += 32000;
  t.onIdle(clock);
  assert.equal(events.length, 2);
  assert.equal(events[1].type, "PLD");
  assert.equal(events[1].played, 45);
  assert.equal(events[1].src.id, "777");
  assert.equal(events[1].src.name, "album");

  clock += 2000;
  t.onPlayerSnapshot({ tracks: [trackA], index: 0, position: 237, from: "album:@netease/777" }, clock);
  clock += 18000;
  t.onPlayerSnapshot({ tracks: [trackA], index: 0, position: 255, from: "album:@netease/777" }, clock);
  clock += 2000;
  t.onPlayerSnapshot({ tracks: [trackB], index: 0, position: 0, from: "playlist:netease/888" }, clock);
  assert.equal(events.filter((e) => e.type === "PLD").length, 1, "Short <30s listen must not settle");

  clock += 5000;
  t.onPlayerSnapshot({ tracks: [trackB], index: 0, position: 5, from: "playlist:netease/888" }, clock);
  clock += 45000;
  t.onPlayerSnapshot({ tracks: [trackB], index: 0, position: 50, from: "playlist:netease/888" }, clock);
  clock += 2000;
  t.onPlayerSnapshot({ tracks: [trackB], index: 0, position: 2, from: "playlist:netease/888" }, clock);
  const bSettlements = events.filter((e) => e.type === "PLD" && e.id === "1002");
  assert.equal(bSettlements.length, 1);
  assert.equal(bSettlements[0].played, 50);

  events.length = 0;
  t.onNativeNowPlaying(trackC, clock);
  clock += 60000;
  t.onNativePlayback({ track: trackC, playing: false, position: 60000 }, clock);
  clock += 10000;
  t.onNativePlayback({ track: null, playing: false, position: 0 }, clock);
  const cSettlements = events.filter((e) => e.type === "PLD" && e.id === "1003");
  assert.equal(cSettlements.length, 1);
  assert.equal(cSettlements[0].played, 60);

  assert.deepEqual(parseQueueFrom("playlist:netease/12345", trackA), { id: "12345", type: "track", name: "list" });
  assert.deepEqual(parseQueueFrom("album:@netease/67890", trackA), { id: "67890", type: "track", name: "album" });

  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, "plugin.json"), "utf8"));
  assert.equal(manifest.id, "netease.scrobble");
  assert.equal(manifest.version, "1.1.1");
  assert.equal(manifest.minAppVersion, "3.0.0");
  assert.ok(manifest.permissions.network.includes("clientlog3.music.163.com"));
  assert.ok(manifest.permissions.network.includes("clientlog.music.163.com"));
  assert.ok(manifest.permissions.network.includes("interfacepc.music.163.com"));
  assert.ok(manifest.permissions.process.includes("powershell.exe"));

  const pluginFiles = ["index.js", "ncbl.js", "auth.js", "tracker.js"];
  for (const file of pluginFiles) {
    const src = fs.readFileSync(path.join(rootDir, file), "utf8");
    assert.ok(!/\bBuffer\b/.test(src), `${file} must not reference Node Buffer`);
    assert.ok(!/\brequire\s*\(/.test(src), `${file} must not use require()`);
    assert.ok(!/\bprocess\./.test(src), `${file} must not reference Node process`);
    assert.ok(!/from\s+["']node:/.test(src), `${file} must not import node: builtins`);
  }

  for (const fn of ["account", "signIn", "signOut", "testConnection", "nowPlaying", "playback", "scrobble"]) {
    assert.equal(typeof pluginMod[fn], "function", `index.js must export ${fn}()`);
  }

  await pluginMod.nowPlaying({});
  console.log("[PASS] Test 4: PlaybackTracker, manifest v1.1.1, QuickJS purity, and exports");
}

console.log("\nALL TESTS PASSED");
