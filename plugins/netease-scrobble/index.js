// YesPlayMusic NCBL Duration Scrobbler Plugin Entry Point
// Supports both YesPlayMusic 3.0.0 (via player.json watcher) and 3.1.0+ (via native hooks).

import { buildContext, reportPlv, reportPld } from "./ncbl.js";
import {
  account as authAccount,
  signIn,
  signOut,
  testConnection,
  getActiveCookies,
  getPersistentDevice,
  resolveNeteaseSong,
  reportRecentStartPlay,
} from "./auth.js";
import { PlaybackTracker } from "./tracker.js";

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

function utf16leBase64(str) {
  const s = String(str ?? "");
  const bytes = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    bytes[i * 2] = code & 0xff;
    bytes[i * 2 + 1] = (code >>> 8) & 0xff;
  }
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

function isEnabled() {
  if (typeof host?.setting !== "function") return true;
  return host.setting("enabled") === "true";
}

function isMatchOtherSources() {
  return typeof host?.setting === "function" && host.setting("matchOtherSources") === "true";
}

let uploadChain = Promise.resolve();

function enqueueUpload(fn) {
  uploadChain = uploadChain.then(fn, fn).catch((err) => {
    console.warn("[netease.scrobble] upload error:", err?.message || err);
  });
  return uploadChain;
}

function submitPlv(session) {
  if (!isEnabled()) return;
  const matchOther = isMatchOtherSources();
  enqueueUpload(async () => {
    const cookies = getActiveCookies();
    if (!cookies.MUSIC_U) return;

    const song = await resolveNeteaseSong(session.track, matchOther);
    if (!song) return;

    try {
      await reportRecentStartPlay(cookies, song.id, session.sourceInfo?.id);
    } catch (e) {
      console.warn("[netease.scrobble] startplay warn:", e?.message || e);
    }

    const ctx = buildContext(cookies, getPersistentDevice());
    const songPayload = {
      ...song,
      time: Math.max(song.totalSec || 30, 30),
    };
    const res = await reportPlv(ctx, songPayload, session.sourceInfo);
    if (!res.success) {
      console.warn("[netease.scrobble] PLV rejected:", JSON.stringify(res.respBody));
    }
  });
}

function submitPld(session, playedSec, totalSec) {
  if (!isEnabled()) return;
  const matchOther = isMatchOtherSources();
  enqueueUpload(async () => {
    const cookies = getActiveCookies();
    if (!cookies.MUSIC_U) return;

    const song = await resolveNeteaseSong(session.track, matchOther);
    if (!song) return;

    const ctx = buildContext(cookies, getPersistentDevice());
    const resolvedTotal = Math.max(song.totalSec || totalSec || playedSec, playedSec);
    const songPayload = { ...song, time: resolvedTotal };
    const res = await reportPld(ctx, songPayload, session.sourceInfo, playedSec);
    if (res.success) {
      console.info(`[netease.scrobble] reported ${song.id} (${song.name}) +${playedSec}s`);
    } else {
      console.warn("[netease.scrobble] PLD rejected:", JSON.stringify(res.respBody));
    }
  });
}

export const tracker = new PlaybackTracker({
  onPlv: submitPlv,
  onPld: submitPld,
});

// ---- YesPlayMusic 3.0.0 player.json Watcher ----
let nativeHooksActive = false;
let watcherProc = null;
let watcherRetryTimer = null;
let bootTimer = null;
let loggedSpawnNotice = false;

function stopWatcher() {
  if (bootTimer) {
    clearTimeout(bootTimer);
    bootTimer = null;
  }
  if (watcherRetryTimer) {
    clearTimeout(watcherRetryTimer);
    watcherRetryTimer = null;
  }
  if (watcherProc) {
    const p = watcherProc;
    watcherProc = null;
    try {
      p.kill();
    } catch (_) {}
  }
}

function scheduleWatcherRetry() {
  if (nativeHooksActive || watcherProc || watcherRetryTimer) return;
  watcherRetryTimer = setTimeout(() => {
    watcherRetryTimer = null;
    ensureWatcher().catch(() => {});
  }, 30000);
}

export function buildWatcherInvocation() {
  const dataDir = String(host.dataDir || "");
  if (host.platform === "windows") {
    const b64Dir = b64EncodeUtf8(dataDir);
    const psScript = [
      "$ProgressPreference = 'SilentlyContinue'",
      `$d = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64Dir}')).TrimEnd('\\','/')`,
      "$p = [IO.Path]::GetFullPath((Join-Path $d '..\\..\\player.json'))",
      "$ppid = try { [int](Get-CimInstance Win32_Process -Filter \"ProcessId=$PID\").ParentProcessId } catch { 0 }",
      "$parent = $null",
      "if ($ppid -gt 0) { try { $parent = [Diagnostics.Process]::GetProcessById($ppid) } catch { exit 0 } }",
      "$last = -1L",
      "$idle = 0",
      "while ($true) {",
      "  if ($parent -and $parent.HasExited) { break }",
      "  if ([IO.File]::Exists($p)) {",
      "    $t = [IO.File]::GetLastWriteTimeUtc($p).Ticks",
      "    if ($t -ne $last) {",
      "      try {",
      "        $raw = [Convert]::ToBase64String([IO.File]::ReadAllBytes($p))",
      "        [Console]::Out.WriteLine('DATA:' + $raw)",
      "        $last = $t",
      "        $idle = 0",
      "      } catch {}",
      "    } else {",
      "      $idle++",
      "      if ($idle -ge 15 -and ($idle % 15) -eq 0) {",
      "        [Console]::Out.WriteLine('IDLE')",
      "      }",
      "    }",
      "  }",
      "  Start-Sleep -Seconds 2",
      "}",
    ].join("\n");
    return {
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        utf16leBase64(psScript),
      ],
    };
  }

  const shScript = [
    'd="${1%/}"; p="$d/../../player.json"; ppid=$PPID; last=""; idle=0;',
    "while true; do",
    '  kill -0 "$ppid" 2>/dev/null || exit 0;',
    '  if [ -f "$p" ]; then',
    '    t=$(stat -f %m "$p" 2>/dev/null || stat -c %Y "$p" 2>/dev/null || echo "");',
    '    if [ -n "$t" ] && [ "$t" != "$last" ]; then',
    '      b=$(base64 < "$p" | tr -d "\\r\\n");',
    '      if [ -n "$b" ]; then printf "DATA:%s\\n" "$b"; last="$t"; idle=0; fi;',
    "    else",
    "      idle=$((idle + 1));",
    '      if [ "$idle" -ge 15 ] && [ $((idle % 15)) -eq 0 ]; then printf "IDLE\\n"; fi;',
    "    fi;",
    "  fi;",
    "  sleep 2;",
    "done",
  ].join(" ");

  return {
    command: "sh",
    args: ["-c", shScript, "_", dataDir],
  };
}

export async function ensureWatcher() {
  if (nativeHooksActive || watcherProc || !isEnabled()) return;
  if (typeof host?.spawn !== "function" || !host?.dataDir) return;

  const { command, args } = buildWatcherInvocation();
  let proc;
  try {
    proc = host.spawn(command, args);
  } catch (err) {
    if (!loggedSpawnNotice) {
      loggedSpawnNotice = true;
      console.info(
        "[netease.scrobble] waiting for 'Allow Running Local Programs' permission for YesPlayMusic 3.0.0 watcher:",
        err?.message || err
      );
    }
    scheduleWatcherRetry();
    return;
  }

  watcherProc = proc;
  loggedSpawnNotice = false;

  (async () => {
    try {
      while (proc === watcherProc && !nativeHooksActive) {
        const line = await proc.readLine();
        if (line === null) break;
        if (line.startsWith("DATA:")) {
          try {
            const snapshot = JSON.parse(b64DecodeUtf8(line.slice(5)));
            tracker.onPlayerSnapshot(snapshot);
          } catch (_) {}
        } else if (line === "IDLE") {
          tracker.onIdle();
        }
      }
    } catch (_) {
      // Process exited or killed
    } finally {
      if (watcherProc === proc) {
        watcherProc = null;
        if (!nativeHooksActive && isEnabled()) {
          scheduleWatcherRetry();
        }
      }
    }
  })();
}

// ---- Exported Plugin Interface ----

export async function account() {
  if (!nativeHooksActive) {
    ensureWatcher().catch(() => {});
  }
  return authAccount();
}

export { signIn, signOut, testConnection };

export async function nowPlaying({ track } = {}) {
  nativeHooksActive = true;
  stopWatcher();
  if (!isEnabled()) return;
  tracker.onNativeNowPlaying(track);
}

export async function playback(params = {}) {
  nativeHooksActive = true;
  stopWatcher();
  if (!isEnabled()) return;
  tracker.onNativePlayback(params);
}

export async function scrobble(params = {}) {
  nativeHooksActive = true;
  stopWatcher();
  if (!isEnabled()) return;
  tracker.onNativeScrobble(params);
}

if (typeof host !== "undefined" && typeof host.spawn === "function" && typeof setTimeout === "function") {
  bootTimer = setTimeout(() => {
    bootTimer = null;
    ensureWatcher().catch(() => {});
  }, 1500);
}
