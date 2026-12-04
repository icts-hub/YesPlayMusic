// YesPlayMusic Windows SMTC (System Media Transport Controls) Plugin
// Supports both YesPlayMusic 3.0.0 (native player.json watcher) and 3.1.0+ (native hooks).
// Media button / seek / shuffle / repeat events are bridged back via YesPlayMusic's local MCP server.

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function b64EncodeUtf8(str) {
  const bytes = textEncoder.encode(String(str ?? ""));
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function b64DecodeUtf8(b64) {
  const bin = atob(String(b64 || "").trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return textDecoder.decode(bytes);
}

function getSetting(key, fallback = "") {
  if (typeof host?.setting !== "function") return fallback;
  const val = host.setting(key);
  return val === undefined || val === null || val === "" ? fallback : String(val);
}

function isEnabled() {
  return getSetting("enabled", "true") !== "false";
}

function isMcpControlEnabled() {
  return getSetting("enableMcpControl", "true") !== "false";
}

function getMcpPort() {
  const parsed = Number.parseInt(getSetting("mcpPort", "18888"), 10);
  return Number.isFinite(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : 18888;
}

export function resolvePlayerJsonPath(dataDir) {
  const raw = String(dataDir || "").replace(/[\\/]+$/, "");
  if (!raw) return "";
  const parts = raw.split(/[\\/]+/);
  if (parts.length <= 2) return "";
  parts.pop();
  parts.pop();
  return `${parts.join("\\")}\\player.json`;
}

export function normalizeTrack(track) {
  if (!track || typeof track !== "object") return null;
  const title = String(track.name || track.title || "").trim();
  let artist = "";
  if (Array.isArray(track.artists)) {
    artist = track.artists
      .map((a) => (typeof a === "string" ? a : a?.name || ""))
      .filter(Boolean)
      .join(" / ");
  } else if (typeof track.artist === "string") {
    artist = track.artist.trim();
  }
  const album = String(
    (track.album && typeof track.album === "object" ? track.album.name : track.album) || ""
  ).trim();
  const coverUrl = String(
    track.cover ||
      track.coverUrl ||
      track.imageUrl ||
      track.album?.picUrl ||
      track.album?.cover ||
      ""
  ).trim();
  const durationMs = Math.max(0, Math.round(Number(track.duration) || 0));
  return { title, artist, album, coverUrl, durationMs };
}

export function formatUpdateLine({
  track,
  playing = false,
  positionMs = 0,
  shuffle = false,
  repeatMode = "off",
}) {
  const meta = normalizeTrack(track);
  if (!meta || !meta.title) return "CLEAR";
  const pos = Math.max(0, Math.round(Number(positionMs) || 0));
  const dur = meta.durationMs;
  const mode = repeatMode === "all" || repeatMode === "one" ? repeatMode : "off";
  return [
    "UPDATE",
    b64EncodeUtf8(meta.title),
    b64EncodeUtf8(meta.artist),
    b64EncodeUtf8(meta.album),
    playing ? "1" : "0",
    String(pos),
    String(dur),
    b64EncodeUtf8(meta.coverUrl),
    shuffle ? "1" : "0",
    mode,
  ].join("\t");
}

export function mapSmtcEventToMcpArgs(action, value = "") {
  switch (action) {
    case "play":
      return { action: "play" };
    case "pause":
    case "stop":
      return { action: "pause" };
    case "next":
      return { action: "next" };
    case "previous":
      return { action: "prev" };
    case "seek": {
      const sec = Number.parseFloat(String(value));
      if (!Number.isFinite(sec) || sec < 0) return null;
      return { action: "seek", value: sec };
    }
    case "shuffle":
      return { action: "shuffle", value: value === "1" || value === "true" };
    case "repeat":
      if (value === "off" || value === "all" || value === "one") {
        return { action: "repeat", value };
      }
      return null;
    default:
      return null;
  }
}

let mcpRpcId = 1;

export async function dispatchMcpControl(action, value = "", fetchImpl = fetch) {
  if (!isMcpControlEnabled()) return false;
  const mcpArgs = mapSmtcEventToMcpArgs(action, value);
  if (!mcpArgs) return false;

  const port = getMcpPort();
  const token = getSetting("mcpToken", "").trim();
  const headers = { "Content-Type": "application/json" };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const res = await fetchImpl(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: mcpRpcId++,
        method: "tools/call",
        params: {
          name: "control_playback",
          arguments: mcpArgs,
        },
      }),
    });
    return Boolean(res && res.ok);
  } catch (err) {
    console.warn("[windows.smtc] MCP control request failed:", err?.message || err);
    return false;
  }
}

// ---- Bridge Process Lifecycle ----

let nativeHooksActive = false;
let bridgeProc = null;
let loggedPermissionNotice = false;
let lastSnapshotTrackKey = "";
let lastSnapshotPosSec = -1;
let lastSnapshotState = null;

export function buildBridgeArgs({ usePlayerWatcher = !nativeHooksActive } = {}) {
  const args = ["--display-name", getSetting("displayName", "YesPlayMusic").trim() || "YesPlayMusic"];
  if (usePlayerWatcher && host?.dataDir) {
    const playerPath = resolvePlayerJsonPath(host.dataDir);
    if (playerPath) {
      args.push("--watch-file", playerPath);
    }
  }
  if (typeof host?.pid === "number" && host.pid > 0) {
    args.push("--parent-pid", String(host.pid));
  }
  return args;
}

function sendBridgeLine(line) {
  if (!bridgeProc || typeof bridgeProc.write !== "function") return;
  try {
    bridgeProc.write(`${line}\n`);
  } catch (_) {}
}

function stopBridge() {
  if (!bridgeProc) return;
  const proc = bridgeProc;
  bridgeProc = null;
  try {
    proc.write("QUIT\n");
  } catch (_) {}
  try {
    proc.kill();
  } catch (_) {}
}

function handlePlayerSnapshot(snapshot) {
  if (nativeHooksActive || !snapshot || !Array.isArray(snapshot.tracks)) return;
  const idx = Number(snapshot.index);
  const track = Number.isInteger(idx) && idx >= 0 && idx < snapshot.tracks.length
    ? snapshot.tracks[idx]
    : null;
  if (!track) {
    lastSnapshotState = null;
    sendBridgeLine("CLEAR");
    return;
  }

  const posSec = Math.max(0, Number(snapshot.position) || 0);
  const trackKey = `${track.source || ""}:${track.id || track.name || ""}`;
  const progressed = trackKey === lastSnapshotTrackKey && posSec !== lastSnapshotPosSec;
  const switched = trackKey !== lastSnapshotTrackKey;
  const playing = progressed || (switched && posSec >= 0);

  lastSnapshotTrackKey = trackKey;
  lastSnapshotPosSec = posSec;

  const repeatMode =
    snapshot.repeat === "one"
      ? "one"
      : snapshot.repeat === "off" || snapshot.repeat === false
      ? "off"
      : "all";

  lastSnapshotState = {
    track,
    playing,
    positionMs: Math.round(posSec * 1000),
    shuffle: snapshot.shuffle === true,
    repeatMode,
  };
  sendBridgeLine(formatUpdateLine(lastSnapshotState));
}

export async function handleBridgeLine(line, fetchImpl = fetch) {
  if (!line) return;
  if (line.startsWith("EVENT\t")) {
    const parts = line.split("\t");
    const action = parts[1] || "";
    const value = parts[2] || "";
    await dispatchMcpControl(action, value, fetchImpl);
  } else if (line.startsWith("PLAYER\t")) {
    try {
      const jsonText = b64DecodeUtf8(line.slice(7));
      handlePlayerSnapshot(JSON.parse(jsonText));
    } catch (_) {}
  } else if (line === "IDLE") {
    if (!nativeHooksActive && lastSnapshotState && lastSnapshotState.playing) {
      lastSnapshotState = { ...lastSnapshotState, playing: false };
      sendBridgeLine(formatUpdateLine(lastSnapshotState));
    }
  }
}

export function ensureBridge() {
  if (typeof host === "undefined" || host.platform !== "windows") return null;
  if (!isEnabled()) {
    stopBridge();
    return null;
  }
  if (bridgeProc) return bridgeProc;
  if (typeof host.spawn !== "function") return null;

  let proc;
  try {
    proc = host.spawn("bin/ypm-smtc-bridge.exe", buildBridgeArgs());
  } catch (err) {
    if (!loggedPermissionNotice) {
      loggedPermissionNotice = true;
      console.info(
        "[windows.smtc] waiting for 'Allow Running Local Programs' permission:",
        err?.message || err
      );
    }
    return null;
  }

  bridgeProc = proc;
  loggedPermissionNotice = false;

  (async () => {
    try {
      while (proc === bridgeProc) {
        const line = await proc.readLine();
        if (line === null) break;
        await handleBridgeLine(line);
      }
    } catch (_) {
      // Bridge exited or killed
    } finally {
      if (bridgeProc === proc) {
        bridgeProc = null;
      }
    }
  })();

  return proc;
}

// ---- Exported YesPlayMusic Plugin Hooks ----

export async function nowPlaying({ track } = {}) {
  if (!nativeHooksActive) {
    nativeHooksActive = true;
    sendBridgeLine("UNWATCH");
  }
  if (!isEnabled()) {
    stopBridge();
    return;
  }
  ensureBridge();
  if (!track) {
    sendBridgeLine("CLEAR");
    return;
  }
  sendBridgeLine(formatUpdateLine({ track, playing: true, positionMs: 0 }));
}

export async function playback({ track, playing = false, position = 0 } = {}) {
  if (!nativeHooksActive) {
    nativeHooksActive = true;
    sendBridgeLine("UNWATCH");
  }
  if (!isEnabled()) {
    stopBridge();
    return;
  }
  ensureBridge();
  if (!track) {
    sendBridgeLine("CLEAR");
    return;
  }
  let shuffle = false;
  let repeatMode = "off";
  if (typeof host?.player?.current === "function") {
    try {
      const snap = await host.player.current();
      if (snap && typeof snap === "object") {
        shuffle = snap.shuffle === true;
        if (snap.repeatMode === "one" || snap.repeatMode === "all" || snap.repeatMode === "off") {
          repeatMode = snap.repeatMode;
        } else if (snap.repeat === true) {
          repeatMode = "all";
        }
      }
    } catch (_) {}
  }
  sendBridgeLine(
    formatUpdateLine({
      track,
      playing: Boolean(playing),
      positionMs: Number(position) || 0,
      shuffle,
      repeatMode,
    })
  );
}

// Auto-start on Windows (supports YesPlayMusic 3.0.0 where native hooks are absent)
if (typeof host !== "undefined" && host.platform === "windows" && typeof host.spawn === "function") {
  ensureBridge();
}
