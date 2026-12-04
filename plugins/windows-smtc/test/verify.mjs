import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const bridgeExe = path.join(rootDir, "bin", "ypm-smtc-bridge.exe");

// ---- 1. Mock QuickJS host & fetch ----
const settings = new Map([
  ["enabled", "true"],
  ["displayName", "YesPlayMusic"],
  ["enableMcpControl", "true"],
  ["mcpPort", "18888"],
  ["mcpToken", "secret-tok"],
]);

const spawnedCalls = [];
const writtenLines = [];
const mcpRequests = [];

globalThis.host = {
  platform: "windows",
  arch: "amd64",
  pid: process.pid,
  dir: rootDir,
  dataDir: "C:\\Users\\demo\\AppData\\Roaming\\YesPlayMusic\\plugin-data\\windows.smtc",
  setting: (k) => settings.get(k) ?? "",
  spawn: (cmd, args) => {
    spawnedCalls.push({ cmd, args });
    return {
      pid: 99999,
      write: (text) => writtenLines.push(text),
      readLine: () => new Promise(() => {}),
      closeStdin: () => {},
      kill: () => {},
    };
  },
  player: {
    current: async () => ({ shuffle: true, repeatMode: "one" }),
  },
};

globalThis.fetch = async (url, init = {}) => {
  mcpRequests.push({ url, init, body: JSON.parse(init.body) });
  return { ok: true, status: 200, async json() { return { jsonrpc: "2.0", id: 1, result: {} }; } };
};

const mod = await import("../index.js");

// ---- Test 1: Manifest, QuickJS purity, path resolution, & protocol formatting ----
{
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, "plugin.json"), "utf8"));
  assert.equal(manifest.id, "windows.smtc");
  assert.equal(manifest.version, "1.0.0");
  assert.equal(manifest.minAppVersion, "3.0.0");
  assert.ok(manifest.permissions.process.includes("bin/ypm-smtc-bridge.exe"));
  assert.ok(manifest.permissions.network.includes("127.0.0.1"));
  assert.ok(manifest.permissions.player.includes("state"));

  const src = fs.readFileSync(path.join(rootDir, "index.js"), "utf8");
  assert.ok(!/\bBuffer\b/.test(src), "index.js must not use Node Buffer");
  assert.ok(!/\brequire\s*\(/.test(src), "index.js must not use require()");
  assert.ok(!/\bprocess\./.test(src), "index.js must not use Node process");
  assert.ok(!/from\s+["']node:/.test(src), "index.js must not import node: builtins");

  assert.equal(
    mod.resolvePlayerJsonPath("C:\\Users\\demo\\AppData\\Roaming\\YesPlayMusic\\plugin-data\\windows.smtc"),
    "C:\\Users\\demo\\AppData\\Roaming\\YesPlayMusic\\player.json"
  );

  const line = mod.formatUpdateLine({
    track: {
      name: "晴天",
      artists: [{ name: "周杰伦" }],
      album: { name: "叶惠美" },
      cover: "https://example.com/cover.jpg",
      duration: 269000,
    },
    playing: true,
    positionMs: 42500,
    shuffle: true,
    repeatMode: "one",
  });
  const parts = line.split("\t");
  assert.equal(parts[0], "UPDATE");
  assert.equal(Buffer.from(parts[1], "base64").toString("utf8"), "晴天");
  assert.equal(Buffer.from(parts[2], "base64").toString("utf8"), "周杰伦");
  assert.equal(Buffer.from(parts[3], "base64").toString("utf8"), "叶惠美");
  assert.equal(parts[4], "1");
  assert.equal(parts[5], "42500");
  assert.equal(parts[6], "269000");
  assert.equal(Buffer.from(parts[7], "base64").toString("utf8"), "https://example.com/cover.jpg");
  assert.equal(parts[8], "1");
  assert.equal(parts[9], "one");
  console.log("[PASS] Test 1: Manifest, QuickJS purity, path resolution, and UTF-8 wire protocol");
}

// ---- Test 2: Native hooks & SMTC event -> MCP JSON-RPC 2.0 control dispatch ----
{
  assert.equal(spawnedCalls.length, 1);
  assert.equal(spawnedCalls[0].cmd, "bin/ypm-smtc-bridge.exe");

  writtenLines.length = 0;
  await mod.playback({
    track: { name: "Ref:rain", artists: [{ name: "Aimer" }], album: { name: "Ref:rain" }, duration: 290000 },
    playing: true,
    position: 15000,
  });
  assert.ok(writtenLines.some((l) => l.startsWith("UNWATCH")), "3.1.0+ playback hook must send UNWATCH");
  assert.ok(writtenLines.some((l) => l.startsWith("UPDATE\t")), "playback hook must send UPDATE");

  mcpRequests.length = 0;
  await mod.handleBridgeLine("EVENT\tprevious\t");
  await mod.handleBridgeLine("EVENT\tseek\t88.500");
  await mod.handleBridgeLine("EVENT\trepeat\tone");
  assert.equal(mcpRequests.length, 3);
  assert.equal(mcpRequests[0].url, "http://127.0.0.1:18888/mcp");
  assert.equal(mcpRequests[0].init.headers.Authorization, "Bearer secret-tok");
  assert.equal(mcpRequests[0].body.method, "tools/call");
  assert.equal(mcpRequests[0].body.params.name, "control_playback");
  assert.deepEqual(mcpRequests[0].body.params.arguments, { action: "prev" });
  assert.deepEqual(mcpRequests[1].body.params.arguments, { action: "seek", value: 88.5 });
  assert.deepEqual(mcpRequests[2].body.params.arguments, { action: "repeat", value: "one" });
  console.log("[PASS] Test 2: Native 3.1.0+ hooks and SMTC event -> MCP control_playback dispatch");
}

// ---- Test 3: Live native WinRT SMTC bridge binary self-test & stdio watch integration ----
if (process.platform === "win32") {
  assert.ok(fs.existsSync(bridgeExe), `Compiled bridge missing at ${bridgeExe}`);

  // 3a: Real Windows WinRT ISystemMediaTransportControls self-test
  await new Promise((resolve, reject) => {
    const p = spawn(bridgeExe, ["--self-test"], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d.toString("utf8")));
    p.stderr.on("data", (d) => (err += d.toString("utf8")));
    p.on("error", reject);
    p.on("exit", (code) => {
      if (code === 0 && out.includes("[PASS] SMTC bridge WinRT self-test OK")) resolve();
      else reject(new Error(`Self-test failed code=${code} out=${out} err=${err}`));
    });
  });

  // 3b: Live watch-file + UPDATE + CLEAR + clean exit on stdin EOF
  const tmpDir = path.join(os.tmpdir(), `ypm-smtc-test-${process.pid}-${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  const fakePlayer = path.join(tmpDir, "player.json");
  const sample = {
    tracks: [{ id: "42", name: "测试曲目 SMTC", artists: [{ name: "测试艺人" }], duration: 200000 }],
    index: 0,
    position: 10,
    repeat: "one",
    shuffle: false,
  };
  fs.writeFileSync(fakePlayer, JSON.stringify(sample), "utf8");

  try {
    await new Promise((resolve, reject) => {
      const p = spawn(bridgeExe, ["--display-name", "YesPlayMusic Test", "--watch-file", fakePlayer], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      let sawReady = false;
      let sawPlayer = false;
      let buf = "";
      let err = "";
      const timer = setTimeout(() => {
        try { p.kill(); } catch (_) {}
        reject(new Error(`Bridge live test timed out. buf=${buf} err=${err}`));
      }, 8000);

      p.stderr.on("data", (d) => (err += d.toString("utf8")));
      p.stdout.on("data", (d) => {
        buf += d.toString("utf8");
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || "";
        for (const l of lines) {
          if (l === "READY") sawReady = true;
          if (l.startsWith("PLAYER\t")) {
            const parsed = JSON.parse(Buffer.from(l.slice(7), "base64").toString("utf8"));
            assert.deepEqual(parsed, sample);
            sawPlayer = true;
            const upd = mod.formatUpdateLine({
              track: sample.tracks[0],
              playing: true,
              positionMs: 10000,
              shuffle: false,
              repeatMode: "one",
            });
            p.stdin.write(`${upd}\nCLEAR\n`);
            p.stdin.end();
          }
        }
      });
      p.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      p.on("exit", (code) => {
        clearTimeout(timer);
        if (code === 0 && sawReady && sawPlayer) resolve();
        else reject(new Error(`Bridge exited code=${code} ready=${sawReady} player=${sawPlayer} err=${err}`));
      });
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log("[PASS] Test 3: Live Windows WinRT SMTC self-test, player.json stream, and clean EOF exit");
}

console.log("\nALL SMTC PLUGIN TESTS PASSED");
