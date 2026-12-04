// Anti-wind-control playback session tracker for YesPlayMusic 3.0.0 (player.json snapshots)
// and YesPlayMusic 3.1.0+ (native nowPlaying / playback / scrobble hooks).

export function parseQueueFrom(from, track) {
  const s = String(from || "");
  if (s.startsWith("playlist:")) {
    const rest = s.slice("playlist:".length);
    const slash = rest.indexOf("/");
    const pid = slash >= 0 ? rest.slice(slash + 1) : rest;
    if (/^\d+$/.test(pid)) {
      return { id: pid, type: "track", name: "list" };
    }
  }
  if (s.startsWith("album:")) {
    let rest = s.slice("album:".length);
    if (rest.startsWith("@")) {
      const slash = rest.indexOf("/");
      rest = slash >= 0 ? rest.slice(slash + 1) : rest;
    }
    if (/^\d+$/.test(rest)) {
      return { id: rest, type: "track", name: "album" };
    }
  }
  const albumId = String(track?.album?.id ?? "");
  const trackId = String(track?.id ?? "");
  return {
    id: /^\d+$/.test(albumId) ? albumId : trackId,
    type: "track",
    name: "list",
  };
}

export function trackKeyOf(track) {
  if (!track) return "";
  return `${track.source || ""}:${track.id ?? ""}`;
}

export class PlaybackTracker {
  constructor({ nowFn = () => Date.now(), onPlv = () => {}, onPld = () => {} } = {}) {
    this.nowFn = nowFn;
    this.onPlv = onPlv;
    this.onPld = onPld;

    this.initialized = false;
    this.cur = null;

    this.nativeCur = null;
    this.sawNativePlayback = false;
    this.lastReportedEndMs = null;
  }

  _newSession(track, sourceInfo, pos, nowMs, playing = false) {
    return {
      track,
      playKey: trackKeyOf(track),
      sourceInfo,
      lastPos: pos,
      lastTickMs: nowMs,
      startedAtMs: playing ? nowMs : null,
      playedSec: 0,
      plvSent: false,
      pldSent: false,
      playing,
    };
  }

  _settle(session, endMs) {
    if (!session || session.pldSent || session.playedSec < 30) return null;

    const rawDurationSec = Math.round((Number(session.track?.duration) || 0) / 1000);
    const totalSec = Math.max(30, rawDurationSec || Math.round(session.playedSec));
    const wallMaxSec = session.startedAtMs
      ? Math.max(1, Math.floor((endMs - session.startedAtMs) / 1000) + 2)
      : Math.round(session.playedSec);

    let maxNonOverlapping = totalSec;
    if (this.lastReportedEndMs !== null) {
      maxNonOverlapping = Math.max(0, Math.floor((endMs - this.lastReportedEndMs) / 1000) + 2);
    }

    const finalPlayed = Math.min(
      Math.round(session.playedSec),
      totalSec,
      wallMaxSec,
      maxNonOverlapping
    );
    if (finalPlayed < 30) return null;

    session.pldSent = true;
    this.lastReportedEndMs = endMs;

    if (!session.plvSent) {
      session.plvSent = true;
      this.onPlv(session);
    }
    this.onPld(session, finalPlayed, totalSec, endMs);
    return { session, playedSec: finalPlayed, totalSec, endMs };
  }

  /**
   * Handles snapshots parsed from YesPlayMusic 3.0.0 player.json.
   */
  onPlayerSnapshot(snapshot, nowMs = this.nowFn()) {
    const tracks = snapshot?.tracks;
    const idx = Number(snapshot?.index);
    if (!Array.isArray(tracks) || !Number.isInteger(idx) || idx < 0 || idx >= tracks.length) {
      if (this.cur) {
        this._settle(this.cur, nowMs);
        this.cur = null;
      }
      return null;
    }

    const track = tracks[idx];
    const pos = Math.max(0, Number(snapshot?.position) || 0);
    const playKey = trackKeyOf(track);
    if (!track || !playKey || playKey === ":") return null;

    const sourceInfo = parseQueueFrom(snapshot.from, track);

    // First snapshot on plugin load establishes baseline without counting paused time.
    if (!this.initialized) {
      this.initialized = true;
      this.cur = this._newSession(track, sourceInfo, pos, nowMs, false);
      return null;
    }

    const isLoopRestart =
      this.cur &&
      this.cur.playKey === playKey &&
      this.cur.lastPos >= 25 &&
      pos < 10 &&
      pos < this.cur.lastPos - 10;

    if (!this.cur || this.cur.playKey !== playKey || isLoopRestart) {
      let settled = null;
      if (this.cur) {
        settled = this._settle(this.cur, nowMs);
      }
      this.cur = this._newSession(track, sourceInfo, pos, nowMs, false);
      return settled;
    }

    const cur = this.cur;
    const wallSec = Math.max(0, (nowMs - cur.lastTickMs) / 1000);
    const posDelta = pos - cur.lastPos;
    cur.lastPos = pos;
    cur.lastTickMs = nowMs;

    // Count only steady forward progress bounded by real wall-clock elapsed time.
    if (posDelta > 0 && wallSec > 0 && posDelta <= Math.max(wallSec * 1.5 + 2.5, 6)) {
      const gain = Math.min(posDelta, wallSec + 0.5);
      if (!cur.startedAtMs) {
        cur.startedAtMs = nowMs - gain * 1000;
      }
      cur.playedSec += gain;
      if (!cur.plvSent && cur.playedSec >= 4) {
        cur.plvSent = true;
        this.onPlv(cur);
      }
    }

    return null;
  }

  /**
   * Handles idle notifications when player.json has stopped updating (pause / stop).
   */
  onIdle(nowMs = this.nowFn()) {
    const cur = this.cur;
    if (!cur || cur.pldSent) return null;
    if (cur.playedSec >= 30 && nowMs - cur.lastTickMs >= 30000) {
      const settled = this._settle(cur, cur.lastTickMs);
      this.cur = this._newSession(cur.track, cur.sourceInfo, cur.lastPos, nowMs, false);
      return settled;
    }
    return null;
  }

  // ---- Native YesPlayMusic 3.1.0+ Hooks ----

  onNativeNowPlaying(track, nowMs = this.nowFn()) {
    if (!track) return null;
    const playKey = trackKeyOf(track);
    let settled = null;

    if (this.nativeCur && this.nativeCur.playKey !== playKey) {
      if (this.nativeCur.playing && this.nativeCur.lastTickMs < nowMs) {
        const wallSec = (nowMs - this.nativeCur.lastTickMs) / 1000;
        if (!this.sawNativePlayback) {
          this.nativeCur.playedSec += wallSec;
        }
      }
      settled = this._settle(this.nativeCur, nowMs);
      this.nativeCur = null;
    }

    if (!this.nativeCur || this.nativeCur.playKey !== playKey) {
      this.nativeCur = this._newSession(track, parseQueueFrom("", track), 0, nowMs, true);
      this.nativeCur.plvSent = true;
      this.onPlv(this.nativeCur);
    }
    return settled;
  }

  onNativePlayback({ track, playing, position } = {}, nowMs = this.nowFn()) {
    this.sawNativePlayback = true;
    if (!track) {
      let settled = null;
      if (this.nativeCur) {
        if (this.nativeCur.playing) {
          const wallSec = Math.max(0, (nowMs - this.nativeCur.lastTickMs) / 1000);
          const rawSec = position != null ? Number(position) / 1000 : null;
          if (rawSec !== null && rawSec >= this.nativeCur.lastPos) {
            const delta = rawSec - this.nativeCur.lastPos;
            if (delta <= Math.max(wallSec * 1.5 + 2.5, 6)) {
              this.nativeCur.playedSec += Math.min(delta, wallSec + 0.5);
            }
          }
        }
        settled = this._settle(this.nativeCur, nowMs);
        this.nativeCur = null;
      }
      return settled;
    }

    const playKey = trackKeyOf(track);
    const posSec = Math.max(0, (Number(position) || 0) / 1000);
    let settled = null;

    if (!this.nativeCur || this.nativeCur.playKey !== playKey) {
      if (this.nativeCur) {
        settled = this._settle(this.nativeCur, nowMs);
      }
      this.nativeCur = this._newSession(
        track,
        parseQueueFrom("", track),
        posSec,
        nowMs,
        Boolean(playing)
      );
      if (playing) {
        this.nativeCur.plvSent = true;
        this.onPlv(this.nativeCur);
      }
      return settled;
    }

    const cur = this.nativeCur;
    const wallSec = Math.max(0, (nowMs - cur.lastTickMs) / 1000);
    const posDelta = posSec - cur.lastPos;

    if (cur.playing && wallSec > 0) {
      if (posDelta > 0 && posDelta <= Math.max(wallSec * 1.5 + 2.5, 6)) {
        cur.playedSec += Math.min(posDelta, wallSec + 0.5);
      } else if (Math.abs(posDelta) < 0.001) {
        cur.playedSec += wallSec;
      }
    }

    cur.lastPos = posSec;
    cur.lastTickMs = nowMs;
    cur.playing = Boolean(playing);
    if (cur.playing && !cur.startedAtMs) {
      cur.startedAtMs = nowMs;
    }
    if (cur.playing && !cur.plvSent) {
      cur.plvSent = true;
      this.onPlv(cur);
    }

    return null;
  }

  onNativeScrobble({ track, startedAt, played } = {}, nowMs = this.nowFn()) {
    if (!track) return null;
    const playKey = trackKeyOf(track);
    const playedSec = Math.max(0, Math.round((Number(played) || 0) / 1000));
    if (playedSec < 30) return null;

    const startMs = startedAt ? Date.parse(startedAt) : NaN;
    if (!this.nativeCur || this.nativeCur.playKey !== playKey) {
      this.nativeCur = this._newSession(track, parseQueueFrom("", track), playedSec, nowMs, false);
      if (!Number.isNaN(startMs)) {
        this.nativeCur.startedAtMs = startMs;
      }
    }

    const cur = this.nativeCur;
    cur.playedSec = Math.max(cur.playedSec, playedSec);
    if (!Number.isNaN(startMs) && !cur.startedAtMs) {
      cur.startedAtMs = startMs;
    }

    if (!this.sawNativePlayback) {
      return this._settle(cur, nowMs);
    }
    return null;
  }
}
