// NetEase EAPI client, QR sign-in, fallback Cookie handling, and track ID matcher.
// Runs in YesPlayMusic QuickJS sandbox.

import { generateDeviceProfile, parseCookie } from "./ncbl.js";

const ORIGIN = "https://interfacepc.music.163.com";
const KEY = "e82ckenh8dichen8";
const SEPARATOR = "-36cd479b6b5-";
const MAX_MATCH_CACHE = 200;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const matchCache = new Map();
let loginSequence = 0;

function tr(msg) {
  return typeof host?.t === "function" ? host.t(msg) : msg;
}

export function fail(code, message, retryable = false) {
  throw Object.assign(new Error(tr(message)), { code, retryable });
}

export function getPersistentDevice() {
  let dev = host.storage.get("ncblDevice");
  if (!dev || typeof dev !== "object" || !dev.deviceId) {
    dev = generateDeviceProfile();
    host.storage.set("ncblDevice", dev);
  }
  return dev;
}

export function storedSession() {
  return host.storage.get("cookies") || {};
}

export function hasStoredSession() {
  return Boolean(storedSession().MUSIC_U);
}

export function resetSession() {
  host.storage.set("sessionEpoch", (host.storage.get("sessionEpoch") || 0) + 1);
  for (const key of ["cookies", "account"]) {
    host.storage.remove(key);
  }
}

export function getActiveCookies(overrideSettings) {
  const stored = storedSession();
  if (stored && stored.MUSIC_U) {
    return { ...stored };
  }
  const rawCookie =
    overrideSettings && typeof overrideSettings.cookie === "string"
      ? overrideSettings.cookie
      : typeof host.setting === "function"
      ? host.setting("cookie")
      : "";
  const parsed = parseCookie(rawCookie);
  if (parsed.MUSIC_U) {
    const cachedMeta = host.storage.get("manualMeta");
    if (cachedMeta && typeof cachedMeta === "object") {
      return { ...cachedMeta, ...parsed };
    }
    return parsed;
  }
  return {};
}

export async function eapi(path, data = {}, options = {}) {
  if (!/^\/api\/[A-Za-z0-9/_-]+$/.test(path)) {
    fail("failed", "无效的接口路径");
  }
  const jar = options.cookies ?? getActiveCookies();
  const epoch = host.storage.get("sessionEpoch") || 0;
  const dev = getPersistentDevice();

  const header = {
    os: "pc",
    appver: "3.1.11",
    deviceId: dev.deviceId,
    versioncode: "140",
    osver: "Microsoft-Windows-10-Professional-build-19045-64bit",
    channel: "netease",
    resolution: "1920x1080",
    __csrf: jar.__csrf || "",
    requestId: `${Date.now()}_${Math.floor(Math.random() * 10000)}`,
    ...jar,
  };

  const text = JSON.stringify({ ...data, header });
  const digest = host.crypto.md5(`nobody${path}use${text}md5forencrypt`);
  const params = host.crypto.aesEcbEncrypt(
    KEY,
    `${path}${SEPARATOR}${text}${SEPARATOR}${digest}`
  );

  let response;
  try {
    response = await fetch(ORIGIN + path.replace(/^\/api\//, "/eapi/"), {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Referer: "https://music.163.com/",
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36",
        Cookie: Object.entries(header)
          .map(([k, v]) => `${k}=${v}`)
          .join("; "),
      },
      body: new URLSearchParams({ params }).toString(),
      signal: AbortSignal.timeout(20000),
    });
  } catch (_) {
    fail("failed", "无法连接网易云音乐，请检查网络或稍后重试", true);
  }

  if (!response.ok) {
    if (response.status === 401) fail("signIn", "网易云登录已失效，请重新登录");
    fail("failed", `网易云服务暂时不可用（HTTP ${response.status}）`, response.status === 429 || response.status >= 500);
  }

  let result;
  try {
    result = await response.json();
  } catch (_) {
    fail("failed", "网易云返回了无法识别的响应，请稍后重试", true);
  }

  const code = Number(result.code ?? 200);
  if (!options.raw && code !== 200) {
    if ([301, 302, 401].includes(code)) fail("signIn", "网易云登录已失效，请重新登录");
    if (code === -462 || code === 405) {
      fail("failed", "网易云要求安全验证，请先在官方客户端完成验证后重试");
    }
    fail("failed", `网易云请求失败（${code}）：${String(result.message || result.msg || "").slice(0, 160)}`);
  }

  const cookies = { ...jar };
  for (const line of response.headers.getSetCookie()) {
    Object.assign(cookies, parseCookie(line.split(";", 1)[0]));
  }

  if (options.persist !== false && hasStoredSession() && (host.storage.get("sessionEpoch") || 0) === epoch) {
    const current = storedSession();
    for (const line of response.headers.getSetCookie()) {
      Object.assign(current, parseCookie(line.split(";", 1)[0]));
    }
    host.storage.set("cookies", current);
  }

  return options.withCookies ? { result, cookies } : result;
}

export async function verify(cookies = storedSession(), checkCurrent = () => {}, persistAccount = true) {
  const epoch = host.storage.get("sessionEpoch") || 0;
  const { result, cookies: updated } = await eapi(
    "/api/w/nuser/account/get",
    {},
    { cookies, persist: false, withCookies: true }
  );
  const p = result.profile;
  if (persistAccount && (host.storage.get("sessionEpoch") || 0) !== epoch) {
    fail("signIn", "登录状态已变化，请重新扫码");
  }
  checkCurrent();
  if (!p?.userId || !updated.MUSIC_U) {
    fail("signIn", "无法确认网易云账号，请重新登录");
  }

  const vipType = String(result.account?.vipType ?? p.vipType ?? "0");
  updated.uid = String(p.userId);
  updated.vipType = vipType;

  const accountInfo = {
    id: String(p.userId),
    name: p.nickname || tr("网易云用户"),
    imageUrl: p.avatarUrl || "",
  };

  if (persistAccount) {
    host.storage.set("cookies", updated);
    host.storage.set("account", accountInfo);
  } else {
    host.storage.set("manualMeta", { uid: String(p.userId), vipType });
  }

  return { account: accountInfo, cookies: updated, vipType };
}

export async function account() {
  if (!hasStoredSession()) return null;
  try {
    const res = await verify();
    return res.account;
  } catch (e) {
    if (e.code !== "signIn") throw e;
    resetSession();
    return null;
  }
}

export async function signIn() {
  const original = host.storage.get("cookies");
  const originalAccount = host.storage.get("account");
  const epoch = host.storage.get("sessionEpoch") || 0;
  const sequence = ++loginSequence;
  const deadline = Date.now() + 8 * 60 * 1000;
  let succeeded = false;

  function checkCurrent() {
    if (sequence !== loginSequence || (host.storage.get("sessionEpoch") || 0) !== epoch) {
      fail("signIn", "扫码登录已取消，请重新点击登录");
    }
    if (Date.now() >= deadline) {
      fail("signIn", "扫码登录超时，请重新点击登录");
    }
  }

  async function request(path, data, options, qr = "") {
    for (let retry = 0; ; retry++) {
      checkCurrent();
      try {
        const res = await eapi(path, data, options);
        checkCurrent();
        return res;
      } catch (e) {
        checkCurrent();
        if (!e.retryable || retry >= 2) throw e;
        host.signInPrompt({ qr, text: tr("网络暂时不稳定，正在重试…") });
        await sleep(1500 * (retry + 1));
      }
    }
  }

  try {
    while (Date.now() < deadline) {
      checkCurrent();
      host.signInPrompt({ text: tr("正在获取新的登录二维码…") });
      const keyRes = await request("/api/login/qrcode/unikey", { type: 3 }, { cookies: {}, persist: false });
      const key = keyRes.unikey;
      if (!key) fail("failed", "网易云未返回登录二维码，请稍后重试");
      const qr = `https://music.163.com/login?codekey=${encodeURIComponent(key)}`;
      const created = Date.now();
      host.signInPrompt({ qr, text: tr("请用网易云音乐 App 扫码，并在手机上确认登录") });

      for (let poll = 0; poll < 60 && Date.now() - created < 120000; poll++) {
        await sleep(1800);
        checkCurrent();
        if (Date.now() - created >= 120000) break;

        const { result, cookies } = await request(
          "/api/login/qrcode/client/login",
          { key, type: 3 },
          { cookies: {}, raw: true, persist: false, withCookies: true },
          qr
        );

        switch (Number(result.code)) {
          case 800:
            host.signInPrompt({ text: tr("二维码已过期，正在刷新…") });
            poll = 60;
            break;
          case 801:
            host.signInPrompt({ qr, text: tr("请用网易云音乐 App 扫码，并在手机上确认登录") });
            break;
          case 802:
            host.signInPrompt({ qr, text: tr("已扫码，请在手机上确认登录") });
            break;
          case 803: {
            const verified = await verify(cookies, checkCurrent, true);
            checkCurrent();
            succeeded = true;
            return verified.account;
          }
          default:
            fail("failed", "网易云暂时无法完成扫码登录，请先在官方客户端完成安全验证后重试");
        }
      }
    }
    fail("signIn", "扫码登录超时，请重新点击登录");
  } finally {
    if (sequence === loginSequence) host.signInPrompt();
    if (!succeeded && sequence === loginSequence && (host.storage.get("sessionEpoch") || 0) === epoch) {
      host.storage.set("cookies", original ?? null);
      host.storage.set("account", originalAccount ?? null);
    }
  }
}

export function signOut() {
  resetSession();
}

export async function testConnection({ settings = {} } = {}) {
  const cookies = getActiveCookies(settings);
  if (!cookies.MUSIC_U) {
    fail("setup", "请先扫码登录或在设置中填写 MUSIC_U Cookie");
  }

  const verified = await verify(cookies, () => {}, hasStoredSession());

  // Verify reachability of clientlog3.music.163.com (HTTP 405/404/200 proves DNS + TLS work)
  try {
    await fetch("https://clientlog3.music.163.com/api/clientlog/encrypt/upload?multiupload=true", {
      method: "OPTIONS",
      signal: AbortSignal.timeout(8000),
    });
  } catch (_) {
    fail("failed", "无法连接 clientlog3.music.163.com，请检查代理分流或去广告规则是否拦截了该域名");
  }

  return `${tr("连接成功")}：${verified.account.name} (ID: ${verified.account.id}, clientlog3 可达)`;
}

function artistNamesOf(track) {
  if (!track || !Array.isArray(track.artists)) return "";
  return track.artists
    .map((a) => (a && a.name ? String(a.name).trim() : ""))
    .filter(Boolean)
    .join(", ");
}

function cacheMatch(key, val) {
  if (matchCache.size >= MAX_MATCH_CACHE) {
    const oldest = matchCache.keys().next().value;
    if (oldest !== undefined) matchCache.delete(oldest);
  }
  matchCache.set(key, val);
}

export async function resolveNeteaseSong(track, allowMatchOther = false) {
  if (!track) return null;
  const rawId = String(track.id ?? "");
  const source = String(track.source ?? "");
  const isNetease = source === "netease" || (!source && /^\d+$/.test(rawId));

  if (isNetease && /^\d+$/.test(rawId)) {
    return {
      id: Number(rawId),
      name: String(track.name || ""),
      artist: artistNamesOf(track),
      totalSec: Math.max(1, Math.round((Number(track.duration) || 0) / 1000)),
      bitrate: 320,
      level: "exhigh",
    };
  }

  if (!allowMatchOther || !track.name) return null;

  const artistStr = artistNamesOf(track);
  const cacheKey = `${String(track.name).trim().toLowerCase()}::${artistStr.toLowerCase()}`;
  if (matchCache.has(cacheKey)) {
    return matchCache.get(cacheKey);
  }

  const query = `${track.name} ${artistStr}`.trim();
  try {
    const res = await eapi("/api/cloudsearch/pc", {
      s: query,
      type: 1,
      limit: 5,
      offset: 0,
      total: true,
    });
    const songs = res?.result?.songs;
    if (!Array.isArray(songs) || songs.length === 0) {
      cacheMatch(cacheKey, null);
      return null;
    }

    const targetTitle = String(track.name).trim().toLowerCase();
    const picked =
      songs.find((s) => String(s?.name || "").trim().toLowerCase() === targetTitle) ||
      songs[0];
    if (!picked?.id) {
      cacheMatch(cacheKey, null);
      return null;
    }

    const matched = {
      id: Number(picked.id),
      name: String(picked.name || track.name),
      artist: (picked.ar || []).map((a) => a?.name).filter(Boolean).join(", ") || artistStr,
      totalSec: Math.max(1, Math.round((Number(picked.dt || track.duration) || 0) / 1000)),
      bitrate: 320,
      level: "exhigh",
    };
    cacheMatch(cacheKey, matched);
    return matched;
  } catch (_) {
    return null;
  }
}

export async function reportRecentStartPlay(cookies, songId, sourceId, fetchImpl = fetch) {
  if (!cookies?.MUSIC_U || !/^\d+$/.test(String(songId))) return null;
  const dev = getPersistentDevice();
  const header = {
    osver: "15.5",
    deviceId: dev.deviceId,
    os: "osx",
    appver: "3.1.10.5100",
    versioncode: "140",
    mobilename: "",
    buildver: String(Math.floor(Date.now() / 1000)),
    resolution: "1920x1080",
    __csrf: cookies.__csrf || "",
    channel: "netease",
    requestId: `${Date.now()}_${Math.floor(Math.random() * 10000)}`,
    MUSIC_U: cookies.MUSIC_U,
    ...(cookies.NMTID ? { NMTID: cookies.NMTID } : {}),
  };

  const path = "/api/feedback/weblog";
  const bodyObj = {
    logs: JSON.stringify([
      {
        action: "startplay",
        json: {
          id: Number(songId),
          type: "song",
          mainsite: "1",
          mainsiteWeb: "1",
          content: `id=${sourceId || songId}`,
        },
      },
    ]),
    e_r: false,
    header,
  };

  const text = JSON.stringify(bodyObj);
  const digest = host.crypto.md5(`nobody${path}use${text}md5forencrypt`);
  const params = host.crypto
    .aesEcbEncrypt(KEY, `${path}${SEPARATOR}${text}${SEPARATOR}${digest}`)
    .toUpperCase();

  const resp = await fetchImpl("https://clientlog.music.163.com/eapi/feedback/weblog", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: "https://music.163.com",
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      Cookie: Object.entries(header)
        .map(([k, v]) => `${k}=${v}`)
        .join("; "),
    },
    body: new URLSearchParams({ params }).toString(),
    signal: AbortSignal.timeout(12000),
  });

  try {
    return await resp.json();
  } catch (_) {
    return { code: resp.status };
  }
}
