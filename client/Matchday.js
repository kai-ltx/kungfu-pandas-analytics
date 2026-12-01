// ==========================================
// PANDAMETRICS V5 - MATCHDAY, CHEMISTRY, RECORDS & RIVALRIES
// ==========================================
//
// Pure view-model builders on top of PandaStats and PandaInsights.
// Browser-only, like Insights.js: inlined by tools/build_client.js and never
// pushed as a server file. Nothing here feeds the Panda Score.

var PandaMatchday = (function () {
  "use strict";

  const S = PandaStats;
  const I = PandaInsights;

  // A gap of two hours or more between matches starts a new session.
  const SESSION_GAP_SECONDS = 2 * 3600;
  const STANDOUT_HIGH = 60;
  const STANDOUT_LOW = 40;
  const SURPRISE_MIN_HISTORY = 5;
  const SURPRISE_MIN_CHANGE = 8;
  const PERSONAL_BEST_MIN_HISTORY = 5;
  const RECORD_MIN_PASS_ATTEMPTS = 20;
  const MIN_STREAK = 2;
  const CHEMISTRY = { minShared: 5, minWithout: 3, minLineup: 3, minLineupSize: 3, minCombo: 4, minCarryLosses: 3, carryFloor: 55 };
  const RIVALRY_MIN_MATCHES = 3;
  const STYLE_MIN = { share: 20, goals: 3, perTackle: 10, graded: 10, severity: 5 };

  const CORRELATION_NOTE = "Results together are shared outcomes, not proof of who caused them. Club, opposition and team-mates all play a part, and small samples swing a lot.";

  // ------------------------------------------------------------- helpers

  const sum = values => values.reduce((a, b) => a + b, 0);
  const mean = values => values.length ? sum(values) / values.length : null;
  const fmt = (n, d) => n === null || n === undefined || !Number.isFinite(n) ? "—" : n.toFixed(d);
  const plural = (n, one, many) => n + " " + (n === 1 ? one : many || one + "s");
  const keyOf = r => r.clubId + "|" + r.matchId;
  const num = v => S.toNumber(v);

  function timeOf(x) {
    const d = S.parseTimestamp(x);
    return d ? d.getTime() : null;
  }

  function matchOf(prepared, row) {
    return prepared.matchIndex ? prepared.matchIndex.get(keyOf(row)) || null : null;
  }

  const nameCache = new WeakMap();
  function names(prepared) {
    if (!nameCache.has(prepared)) {
      const out = {};
      S.groupByPlayer(prepared.rows).forEach(p => { out[p.id] = p.name; });
      nameCache.set(prepared, out);
    }
    return nameCache.get(prepared);
  }

  const scoreCache = new WeakMap();
  function matchScore(prepared, row) {
    let cache = scoreCache.get(prepared);
    if (!cache) {
      cache = new WeakMap();
      scoreCache.set(prepared, cache);
    }
    if (!cache.has(row)) {
      const s = S.isAppearance(row) ? S.scoreAppearance(row, prepared.benchmarks) : null;
      cache.set(row, s && s.score !== null ? s : null);
    }
    return cache.get(row);
  }

  function record(matches) {
    const wins = matches.filter(m => m.result === "win").length;
    const draws = matches.filter(m => m.result === "draw").length;
    const losses = matches.filter(m => m.result === "loss").length;
    const goalsFor = sum(matches.map(m => Number(m.goals) || 0));
    const goalsAgainst = sum(matches.map(m => Number(m.goalsAgainst) || 0));
    const played = matches.length;
    return {
      played, wins, draws, losses, goalsFor, goalsAgainst,
      winRate: played ? wins / played * 100 : null,
      goalsForPerMatch: played ? goalsFor / played : null,
      goalsAgainstPerMatch: played ? goalsAgainst / played : null
    };
  }

  function matchLabel(prepared, m) {
    return (prepared.clubs[m.clubId] || m.clubId) + " " + m.goals + "–" + m.goalsAgainst + " " + m.opponentName;
  }

  // Club, match type (and optionally position) only: sessions, records and
  // chemistry choose their own date range.
  function baseFilters(state, now, keepGroup) {
    return Object.assign(I.filtersFor(state, now), { from: null, to: null }, keepGroup ? {} : { groups: null });
  }

  function hash(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  // Same session, same order; a different session shuffles the fun awards.
  function rotate(list, seed) {
    return list.slice().sort((a, b) => hash(seed + a.key) - hash(seed + b.key));
  }

  // ------------------------------------------------------------ sessions

  function sessions(prepared, filters) {
    const list = prepared.matches.filter(m => m.timestampUnix &&
        (!filters.clubIds || filters.clubIds.includes(String(m.clubId))) &&
        (!filters.matchTypes || filters.matchTypes.includes(m.matchType)))
      .slice()
      .sort((a, b) => a.timestampUnix - b.timestampUnix);
    const out = [];
    list.forEach(m => {
      const current = out[out.length - 1];
      if (!current || m.timestampUnix - current.end >= SESSION_GAP_SECONDS) {
        out.push({ id: String(m.timestampUnix), start: m.timestampUnix, end: m.timestampUnix, matches: [m] });
      } else {
        current.matches.push(m);
        current.end = m.timestampUnix;
      }
    });
    return out;
  }

  // ------------------------------------------------------- matchday report

  function performanceLine(row) {
    const bits = [];
    if (num(row.goals)) bits.push(plural(num(row.goals), "goal"));
    if (num(row.assists)) bits.push(plural(num(row.assists), "assist"));
    if (num(row.passAttempts)) bits.push(num(row.passesMade) + "/" + num(row.passAttempts) + " passes");
    if (num(row.tacklesMade)) bits.push(plural(num(row.tacklesMade), "tackle") + " won");
    if (S.eventsUsable(row) && num(row.interceptions)) bits.push(plural(num(row.interceptions), "interception"));
    return bits.join(" · ");
  }

  function appearanceView(prepared, row, s) {
    const m = matchOf(prepared, row);
    return {
      id: row.playerId,
      name: names(prepared)[row.playerId] || row.name,
      score: s.score,
      group: s.group,
      match: m ? matchLabel(prepared, m) : "",
      result: m ? m.result : null,
      line: performanceLine(row)
    };
  }

  function standouts(prepared, rows) {
    const scored = rows.filter(S.isAppearance)
      .map(r => ({ r, s: matchScore(prepared, r) }))
      .filter(x => x.s);
    return {
      best: scored.slice().sort((a, b) => b.s.score - a.s.score)
        .filter(x => x.s.score >= STANDOUT_HIGH).slice(0, 3).map(x => appearanceView(prepared, x.r, x.s)),
      worst: scored.slice().sort((a, b) => a.s.score - b.s.score)
        .filter(x => x.s.score < STANDOUT_LOW).slice(0, 2).map(x => appearanceView(prepared, x.r, x.s))
    };
  }

  // Panda Scores are already position-adjusted, so tonight vs usual is fair
  // even when a player switches position.
  function biggestSurprise(prepared, rows, history) {
    const byPlayer = {};
    rows.forEach(r => {
      const s = matchScore(prepared, r);
      if (s) (byPlayer[r.playerId] = byPlayer[r.playerId] || { now: [], before: [] }).now.push(s.score);
    });
    history.forEach(r => {
      const p = byPlayer[r.playerId];
      const s = p && matchScore(prepared, r);
      if (s) p.before.push(s.score);
    });
    const nm = names(prepared);
    return Object.entries(byPlayer)
      .filter(([, p]) => p.before.length >= SURPRISE_MIN_HISTORY)
      .map(([id, p]) => {
        const tonight = mean(p.now);
        const usual = mean(p.before);
        return { id, name: nm[id], tonight, usual, change: tonight - usual, matches: p.now.length, history: p.before.length };
      })
      .filter(x => Math.abs(x.change) >= SURPRISE_MIN_CHANGE)
      .sort((a, b) => Math.abs(b.change) - Math.abs(a.change))[0] || null;
  }

  function matchday(prepared, state, now, sessionId) {
    const filters = baseFilters(state, now, false);
    const list = sessions(prepared, filters);
    const browse = list.map(s => ({ id: s.id, start: s.start, matches: s.matches.length })).reverse();
    const found = sessionId ? list.findIndex(s => s.id === String(sessionId)) : -1;
    const at = found >= 0 ? found : list.length - 1;
    if (at < 0) return { session: null, sessions: browse, gapHours: SESSION_GAP_SECONDS / 3600 };

    const s = list[at];
    const keys = new Set(s.matches.map(m => m.clubId + "|" + m.matchId));
    const scopeRows = S.filterRows(prepared.rows, filters);
    const rows = scopeRows.filter(r => keys.has(keyOf(r)));
    const history = scopeRows.filter(r => !keys.has(keyOf(r)) && (timeOf(r) || Infinity) < s.start * 1000);

    const minMatches = s.matches.length >= 3 ? 2 : 1;
    const table = I.scoreTable(prepared, rows, minMatches);
    const aw = I.awards(prepared, rows, table, null, "🐼 Panda of the Night");
    const find = key => aw.hall.concat(aw.shame).find(a => a.key === key) || null;
    const persona = I.personalities(prepared, rows, minMatches);
    const panda = find("pandaOfWeek");
    let shotgun = find("shotgunTarget");
    if (shotgun && panda && shotgun.winner && panda.winner && shotgun.winner.id === panda.winner.id) {
      shotgun = Object.assign({}, shotgun, { winner: null, value: null, stats: [], sample: null });
    }

    const report = {
      id: s.id,
      start: s.start,
      end: s.end,
      position: browse.findIndex(b => b.id === s.id),
      newer: at < list.length - 1 ? list[at + 1].id : null,
      older: at > 0 ? list[at - 1].id : null,
      matches: s.matches.slice().reverse().map(m => Object.assign({ label: matchLabel(prepared, m) }, m)),
      clubs: [...new Set(s.matches.map(m => prepared.clubs[m.clubId] || m.clubId))],
      record: record(s.matches),
      minMatches,
      eligible: aw.eligible,
      headline: {
        panda,
        shotgun,
        goldenBoot: find("goldenBoot"),
        assistKing: find("assistKing"),
        passionate: persona.awards.find(a => a.key === "passionate") || null
      },
      fun: rotate(persona.awards.filter(a => a.winner && a.key !== "passionate"), s.id).slice(0, 4),
      standouts: standouts(prepared, rows),
      surprise: biggestSurprise(prepared, rows, history),
      records: brokenRecords(prepared, scopeRows, keys, s.start * 1000)
    };
    report.share = chatSummary(report);
    return { session: report, sessions: browse, gapHours: SESSION_GAP_SECONDS / 3600 };
  }

  function londonDay(unix) {
    return new Date(unix * 1000).toLocaleDateString("en-GB", { timeZone: S.TIMEZONE, weekday: "short", day: "numeric", month: "short" });
  }

  function chatSummary(r) {
    const rec = r.record;
    const h = r.headline;
    const line = (a, label, unit) => a && a.winner ? label + ": " + a.winner.name + " (" + a.value + unit + ")" : null;
    const lines = [
      "🐼 PandaMetrics matchday report · " + londonDay(r.start),
      plural(rec.played, "match", "matches") + " · " + rec.wins + "W " + rec.draws + "D " + rec.losses + "L (" + fmt(rec.winRate, 0) + "% wins) · " +
        rec.goalsFor + " scored, " + rec.goalsAgainst + " conceded",
      "",
      line(h.panda, "🐼 Panda of the Night", " Panda Score"),
      line(h.shotgun, "🎯 Shotgun Target", " Panda Score"),
      line(h.goldenBoot, "👟 Golden Boot", h.goldenBoot && h.goldenBoot.value === "1" ? " goal" : " goals"),
      line(h.assistKing, "🎁 Assist King", h.assistKing && h.assistKing.value === "1" ? " assist" : " assists"),
      h.passionate && h.passionate.winner ? "🔥 Most Passionate: " + h.passionate.quip : null
    ];
    const best = r.standouts.best[0];
    if (best) lines.push("🌟 Standout: " + best.name + " (" + fmt(best.score, 0) + ") in " + best.match + (best.line ? " · " + best.line : ""));
    const worst = r.standouts.worst[0];
    if (worst) lines.push("🫠 One to forget: " + worst.name + " (" + fmt(worst.score, 0) + ") in " + worst.match);
    if (r.surprise) {
      lines.push((r.surprise.change > 0 ? "😲 Biggest surprise: " : "🥶 Off night: ") + r.surprise.name + " averaged " + fmt(r.surprise.tonight, 0) +
        " tonight vs a usual " + fmt(r.surprise.usual, 0));
    }
    r.records.slice(0, 3).forEach(x => lines.push("🏅 " + (x.scope === "squad" ? "New squad record" : "Personal best") + ": " + x.label + " · " + x.name + " " + x.display + " (was " + x.previousDisplay + ")"));
    r.fun.forEach(a => lines.push(a.title + ": " + (a.quip || a.winner.name)));
    return lines.filter(l => l !== null).join("\n").replace(/\n{3,}/g, "\n\n");
  }

  // ------------------------------------------------------------- records

  function countOf(key) {
    const metric = S.getMetric(key);
    return row => S.rowHasData(row, metric) ? sum(metric.fields.map(f => num(row[f]))) : null;
  }

  // Single-match records. Counts only count when above zero; pass accuracy
  // needs 20+ attempts so a 3-from-3 cameo cannot hold the record.
  const RECORDS = [
    { key: "goals", label: "Most goals in a match", unit: ["goal", "goals"], value: countOf("goals") },
    { key: "assists", label: "Most assists in a match", unit: ["assist", "assists"], value: countOf("assists") },
    { key: "forwardPasses", label: "Most successful forward passes", unit: ["forward pass", "forward passes"], value: countOf("forwardPassesCompleted") },
    { key: "interceptions", label: "Most interceptions", unit: ["interception", "interceptions"], value: countOf("interceptions") },
    { key: "tackles", label: "Most successful tackles", unit: ["tackle", "tackles"], value: countOf("tacklesWon") },
    { key: "aerials", label: "Most aerial duels won", unit: ["aerial", "aerials"],
      value: row => S.isAppearance(row) && S.eventsUsable(row) && num(row.aerialDuelsWonAttacking) !== null && num(row.aerialDuelsWonDefending) !== null
        ? num(row.aerialDuelsWonAttacking) + num(row.aerialDuelsWonDefending) : null },
    { key: "passAccuracy", label: "Best pass accuracy (" + RECORD_MIN_PASS_ATTEMPTS + "+ passes)", percent: true,
      value: row => S.isAppearance(row) && num(row.passAttempts) >= RECORD_MIN_PASS_ATTEMPTS && num(row.passesMade) !== null
        ? num(row.passesMade) / num(row.passAttempts) * 100 : null,
      detail: row => num(row.passesMade) + "/" + num(row.passAttempts) + " passes" },
    { key: "pandaScore", label: "Highest match Panda Score", score: true,
      value: (row, prepared) => { const s = matchScore(prepared, row); return s ? s.score : null; },
      detail: (row, prepared) => { const s = matchScore(prepared, row); return s ? "as " + (s.group === "ATT" ? "an " : "a ") + S.GROUP_LABELS[s.group].toLowerCase() : ""; } },
    { key: "cards", label: "Most cards in a match", unit: ["card", "cards"],
      // Yellows come from the event log; without it only a red card is known.
      value: row => {
        if (!S.isAppearance(row)) return null;
        const red = num(row.redCards) || 0;
        if (S.eventsUsable(row) && num(row.yellowCards) !== null) return num(row.yellowCards) + red;
        return red > 0 ? red : null;
      } }
  ];

  function recordValueText(def, value) {
    if (def.percent) return fmt(value, 1) + "%";
    if (def.score) return fmt(value, 0);
    return plural(value, def.unit[0], def.unit[1]);
  }

  function recordEntry(prepared, def, row, value) {
    const m = matchOf(prepared, row);
    return {
      key: def.key,
      label: def.label,
      value,
      display: recordValueText(def, value),
      detail: def.detail ? def.detail(row, prepared) : "",
      id: row.playerId,
      name: names(prepared)[row.playerId] || row.name,
      when: timeOf(row),
      club: prepared.clubs[row.clubId] || row.clubId,
      opponent: m ? m.opponentName : null,
      score: m ? m.goals + "–" + m.goalsAgainst : null,
      result: m ? m.result : null,
      group: S.positionGroup(row)
    };
  }

  function chronological(rows) {
    return rows.filter(S.isAppearance)
      .map(r => ({ r, t: timeOf(r) }))
      .filter(x => x.t !== null)
      .sort((a, b) => a.t - b.t);
  }

  // First to reach the best value keeps the record: a tie does not break it.
  function bestOf(prepared, ordered, def) {
    let best = null;
    ordered.forEach(x => {
      const v = def.value(x.r, prepared);
      if (v === null || !(v > 0)) return;
      if (!best || v > best.v) best = { v, r: x.r };
    });
    return best ? recordEntry(prepared, def, best.r, best.v) : { key: def.key, label: def.label, value: null };
  }

  function brokenRecords(prepared, rows, sessionKeys, startMs) {
    const ordered = chronological(rows);
    const out = [];
    RECORDS.forEach(def => {
      let before = null;
      const personalBefore = {};
      const personalCount = {};
      let sessionBest = null;
      const personalSession = {};
      ordered.forEach(x => {
        const v = def.value(x.r, prepared);
        if (v === null) return;
        const id = x.r.playerId;
        if (!sessionKeys.has(keyOf(x.r))) {
          if (x.t >= startMs) return;
          if (before === null || v > before) before = v;
          if (personalBefore[id] === undefined || v > personalBefore[id]) personalBefore[id] = v;
          personalCount[id] = (personalCount[id] || 0) + 1;
          return;
        }
        if (!(v > 0)) return;
        if (!sessionBest || v > sessionBest.v) sessionBest = { v, r: x.r };
        if (!personalSession[id] || v > personalSession[id].v) personalSession[id] = { v, r: x.r };
      });
      const squadBroken = sessionBest && before !== null && sessionBest.v > before;
      if (squadBroken) {
        out.push(Object.assign(recordEntry(prepared, def, sessionBest.r, sessionBest.v),
          { scope: "squad", previous: before, previousDisplay: recordValueText(def, before) }));
      }
      Object.entries(personalSession).forEach(([id, best]) => {
        // A first-ever goal is a milestone, not a broken personal best.
        if ((personalCount[id] || 0) < PERSONAL_BEST_MIN_HISTORY || !(personalBefore[id] > 0) || !(best.v > personalBefore[id])) return;
        if (squadBroken && sessionBest.r === best.r) return;
        out.push(Object.assign(recordEntry(prepared, def, best.r, best.v),
          { scope: "personal", previous: personalBefore[id], previousDisplay: recordValueText(def, personalBefore[id]) }));
      });
    });
    // Squad records first, then the personal bests beaten by the widest margin.
    const margin = x => x.previous > 0 ? x.value / x.previous : Infinity;
    return out.sort((a, b) => (a.scope === "squad" ? 0 : 1) - (b.scope === "squad" ? 0 : 1) || margin(b) - margin(a));
  }

  const STREAKS = [
    { key: "wins", label: "Longest winning streak", short: "Winning streak", test: r => r.result === "win" },
    { key: "unbeaten", label: "Longest unbeaten streak", short: "Unbeaten run", test: r => r.result === "win" || r.result === "draw" },
    { key: "scoring", label: "Longest scoring streak", short: "Scoring streak", test: r => (num(r.goals) || 0) > 0, players: true },
    { key: "assisting", label: "Most consecutive matches with an assist", short: "Assist streak", test: r => (num(r.assists) || 0) > 0, players: true }
  ];

  // items must be oldest first; each has { t, item }.
  function longestRun(items, test) {
    let best = null;
    let start = null;
    let length = 0;
    items.forEach((x, i) => {
      if (test(x.item)) {
        if (!length) start = i;
        length++;
        if (!best || length > best.length) best = { length, from: items[start].t, to: x.t, endIndex: i };
      } else {
        length = 0;
      }
    });
    if (!best || best.length < MIN_STREAK) return null;
    return { length: best.length, from: best.from, to: best.to, current: best.endIndex === items.length - 1 };
  }

  function playerStreaks(prepared, rows) {
    return S.groupByPlayer(rows).map(p => {
      const items = chronological(p.rows).map(x => ({ t: x.t, item: x.r }));
      const runs = {};
      STREAKS.forEach(def => { runs[def.key] = longestRun(items, def.test); });
      return { id: p.id, name: names(prepared)[p.id] || p.name, runs };
    });
  }

  function clubStreaks(prepared, filters) {
    const out = {};
    Object.keys(prepared.clubs).forEach(id => {
      if (filters.clubIds && !filters.clubIds.includes(id)) return;
      const items = prepared.matches
        .filter(m => String(m.clubId) === id && m.timestampUnix && (!filters.matchTypes || filters.matchTypes.includes(m.matchType)))
        .sort((a, b) => a.timestampUnix - b.timestampUnix)
        .map(m => ({ t: m.timestampUnix * 1000, item: m }));
      out[id] = {};
      STREAKS.filter(d => !d.players).forEach(def => { out[id][def.key] = longestRun(items, def.test); });
    });
    return out;
  }

  // All-time within the club, match type and position filters: a record is a
  // record whatever period is selected.
  function records(prepared, state, now) {
    const filters = baseFilters(state, now, true);
    const rows = S.filterRows(prepared.rows, filters);
    const ordered = chronological(rows);
    const streaks = playerStreaks(prepared, rows);
    const clubs = clubStreaks(prepared, filters);
    const topStreak = key => streaks
      .filter(p => p.runs[key])
      .sort((a, b) => b.runs[key].length - a.runs[key].length || a.runs[key].from - b.runs[key].from)
      .map(p => Object.assign({ id: p.id, name: p.name }, p.runs[key]))[0] || null;
    const topClub = key => Object.entries(clubs)
      .filter(([, runs]) => runs[key])
      .sort((a, b) => b[1][key].length - a[1][key].length)
      .map(([id, runs]) => Object.assign({ club: prepared.clubs[id] }, runs[key]))[0] || null;
    return {
      singleMatch: RECORDS.map(def => bestOf(prepared, ordered, def)),
      streaks: STREAKS.map(def => ({ key: def.key, label: def.label, player: topStreak(def.key), club: def.players ? null : topClub(def.key) })),
      minPassAttempts: RECORD_MIN_PASS_ATTEMPTS
    };
  }

  function personalRecords(prepared, state, now, playerId) {
    const filters = baseFilters(state, now, true);
    const rows = S.filterRows(prepared.rows, filters).filter(r => String(r.playerId) === String(playerId));
    const ordered = chronological(rows);
    const runs = playerStreaks(prepared, rows)[0];
    return {
      singleMatch: RECORDS.map(def => bestOf(prepared, ordered, def)),
      streaks: STREAKS.map(def => ({ key: def.key, label: def.label, short: def.short, run: runs ? runs.runs[def.key] : null }))
    };
  }

  // ----------------------------------------------------------- chemistry

  function blank() {
    return { matches: 0, wins: 0, draws: 0, losses: 0, goalsFor: 0, goalsAgainst: 0, involvements: 0, keys: [] };
  }

  function addMatch(stat, m, key) {
    stat.matches++;
    if (m.result === "win") stat.wins++;
    else if (m.result === "draw") stat.draws++;
    else if (m.result === "loss") stat.losses++;
    stat.goalsFor += Number(m.goals) || 0;
    stat.goalsAgainst += Number(m.goalsAgainst) || 0;
    stat.keys.push(key);
  }

  function finish(stat) {
    const n = stat.matches;
    return Object.assign({}, stat, {
      winRate: n ? stat.wins / n * 100 : null,
      goalsForPerMatch: n ? stat.goalsFor / n : null,
      goalsAgainstPerMatch: n ? stat.goalsAgainst / n : null,
      goalDiffPerMatch: n ? (stat.goalsFor - stat.goalsAgainst) / n : null,
      involvementsPerMatch: n ? stat.involvements / n : null
    });
  }

  const involvement = r => (num(r.goals) || 0) + (num(r.assists) || 0);

  // Follows the club, period and match-type filters. Position is ignored: a
  // partnership is every match two players shared, whatever their roles.
  function chemistry(prepared, state, now) {
    const filters = Object.assign(I.filtersFor(state, now), { groups: null });
    const rows = S.filterRows(prepared.rows, filters).filter(S.isAppearance);
    const nm = names(prepared);
    const byMatch = new Map();
    rows.forEach(r => {
      if (!matchOf(prepared, r)) return;
      const k = keyOf(r);
      if (!byMatch.has(k)) byMatch.set(k, []);
      byMatch.get(k).push(r);
    });

    const players = {};
    const pairs = new Map();
    const combos = new Map();
    const lineups = new Map();
    const team = blank();
    byMatch.forEach((list, k) => {
      const m = prepared.matchIndex.get(k);
      addMatch(team, m, k);
      const byId = {};
      list.forEach(r => { byId[r.playerId] = r; });
      const ids = Object.keys(byId).sort();
      ids.forEach(id => {
        const p = players[id] || (players[id] = { id, name: nm[id] || id, clubs: new Set(), stat: blank() });
        p.clubs.add(String(m.clubId));
        addMatch(p.stat, m, k);
        p.stat.involvements += involvement(byId[id]);
      });
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          const pk = ids[i] + "|" + ids[j];
          const st = pairs.get(pk) || blank();
          addMatch(st, m, k);
          st.involvements += involvement(byId[ids[i]]) + involvement(byId[ids[j]]);
          pairs.set(pk, st);
          const gi = S.positionGroup(byId[ids[i]]);
          const gj = S.positionGroup(byId[ids[j]]);
          if (gi && gj) {
            const ck = ids[i] + ":" + gi + "|" + ids[j] + ":" + gj;
            const cs = combos.get(ck) || blank();
            addMatch(cs, m, k);
            combos.set(ck, cs);
          }
        }
      }
      if (ids.length >= CHEMISTRY.minLineupSize) {
        const lk = ids.join("|");
        const ls = lineups.get(lk) || blank();
        addMatch(ls, m, k);
        lineups.set(lk, ls);
      }
    });

    const overall = finish(team);
    const playerList = Object.values(players).map(p => Object.assign({ id: p.id, name: p.name, clubs: [...p.clubs] }, finish(p.stat)));
    const pairList = [...pairs.entries()].map(([pk, st]) => {
      const [a, b] = pk.split("|");
      const shared = new Set(st.keys);
      const without = id => {
        const st2 = blank();
        players[id].stat.keys.filter(k => !shared.has(k)).forEach(k => addMatch(st2, prepared.matchIndex.get(k), k));
        return finish(st2);
      };
      const aWithout = without(a);
      const bWithout = without(b);
      const f = finish(st);
      const upliftReady = aWithout.matches >= CHEMISTRY.minWithout && bWithout.matches >= CHEMISTRY.minWithout;
      return Object.assign(f, {
        key: pk,
        players: [{ id: a, name: players[a].name }, { id: b, name: players[b].name }],
        qualified: f.matches >= CHEMISTRY.minShared,
        aWithout, bWithout,
        uplift: upliftReady ? f.winRate - (aWithout.winRate + bWithout.winRate) / 2 : null
      });
    });

    const withWithout = playerList.map(p => {
      const mine = new Set(players[p.id].stat.keys);
      const st = blank();
      byMatch.forEach((list, k) => {
        const m = prepared.matchIndex.get(k);
        if (!mine.has(k) && p.clubs.includes(String(m.clubId))) addMatch(st, m, k);
      });
      const without = finish(st);
      const ready = p.matches >= CHEMISTRY.minShared && without.matches >= CHEMISTRY.minWithout;
      return { id: p.id, name: p.name, with: p, without, diff: ready ? p.winRate - without.winRate : null, ready };
    }).sort((a, b) => (b.diff === null ? -999 : b.diff) - (a.diff === null ? -999 : a.diff));

    const comboList = [...combos.entries()].map(([ck, st]) => {
      const parts = ck.split("|").map(x => { const [id, g] = x.split(":"); return { id, name: players[id].name, group: g }; });
      return Object.assign(finish(st), { key: ck, players: parts });
    }).filter(c => c.matches >= CHEMISTRY.minCombo)
      .sort((a, b) => b.winRate - a.winRate || b.goalDiffPerMatch - a.goalDiffPerMatch || b.matches - a.matches);

    const lineupList = [...lineups.entries()].map(([lk, st]) =>
      Object.assign(finish(st), { key: lk, players: lk.split("|").map(id => ({ id, name: players[id].name })) }))
      .filter(l => l.matches >= CHEMISTRY.minLineup)
      .sort((a, b) => b.winRate - a.winRate || b.goalDiffPerMatch - a.goalDiffPerMatch || b.matches - a.matches);

    const matrixPlayers = playerList.filter(p => p.matches >= CHEMISTRY.minShared)
      .sort((a, b) => b.matches - a.matches || a.name.localeCompare(b.name));
    const cell = (a, b) => {
      const pk = a < b ? a + "|" + b : b + "|" + a;
      const p = pairList.find(x => x.key === pk);
      return p ? { key: pk, shared: p.matches, winRate: p.winRate, qualified: p.qualified } : { key: pk, shared: 0, winRate: null, qualified: false };
    };

    const qualified = pairList.filter(p => p.qualified);
    const attacking = qualified.slice().sort((a, b) => b.involvementsPerMatch - a.involvementsPerMatch).slice(0, 5);

    return {
      overall,
      players: playerList,
      pairs: pairList,
      qualifiedPairs: qualified.slice().sort((a, b) => b.winRate - a.winRate || b.goalDiffPerMatch - a.goalDiffPerMatch),
      withWithout,
      combos: comboList.slice(0, 8),
      lineups: lineupList.slice(0, 6),
      attacking,
      matrix: {
        players: matrixPlayers.map(p => ({ id: p.id, name: p.name, matches: p.matches })),
        cells: matrixPlayers.map(a => matrixPlayers.map(b => a.id === b.id ? null : cell(a.id, b.id)))
      },
      awards: partnershipAwards(prepared, rows, qualified, lineupList, overall),
      thresholds: CHEMISTRY,
      note: CORRELATION_NOTE
    };
  }

  function partnershipCard(def, fields) {
    return Object.assign({ key: def.key, title: def.title, description: def.description, kind: "partnership",
      players: [], value: null, stats: [], sample: null, winner: null }, fields || {});
  }

  function pairStats(p) {
    return [
      p.wins + "W " + p.draws + "D " + p.losses + "L together (" + fmt(p.winRate, 0) + "% wins)",
      fmt(p.goalsForPerMatch, 1) + " scored, " + fmt(p.goalsAgainstPerMatch, 1) + " conceded per match together"
    ];
  }

  function partnershipAwards(prepared, rows, qualified, lineups, overall) {
    const DEFS = {
      dynamicDuo: { key: "dynamicDuo", title: "🤜🤛 Dynamic Duo", description: "Best win rate as a pair (" + CHEMISTRY.minShared + "+ matches together), above the squad's overall win rate." },
      dreamTeam: { key: "dreamTeam", title: "🌈 Dream Team", description: "Best win rate for an exact lineup of " + CHEMISTRY.minLineupSize + "+ squad players (" + CHEMISTRY.minLineup + "+ matches)." },
      divorce: { key: "divorce", title: "💔 Divorce Pending", description: "Lowest win rate as a pair (" + CHEMISTRY.minShared + "+ matches together), below the squad's overall win rate." },
      betterTogether: { key: "betterTogether", title: "🧩 Better Together", description: "Biggest jump in win rate when the pair play together compared with each of them without the other (" + CHEMISTRY.minWithout + "+ matches apart each)." },
      carry: { key: "carry", title: "🏋️ The Carry", description: "Highest average match Panda Score in defeats (" + CHEMISTRY.minCarryLosses + "+ scored losses). Played well while the team did not." }
    };
    const pairCard = (def, p, value) => partnershipCard(def, {
      players: p.players, winner: { id: p.players[0].id, name: p.players.map(x => x.name).join(" & ") },
      value, stats: pairStats(p).map(text => ({ text })), sample: plural(p.matches, "match", "matches") + " together"
    });
    const base = overall.winRate;

    const best = qualified.slice().sort((a, b) => b.winRate - a.winRate || b.goalDiffPerMatch - a.goalDiffPerMatch || b.matches - a.matches)[0];
    const worst = qualified.slice().sort((a, b) => a.winRate - b.winRate || a.goalDiffPerMatch - b.goalDiffPerMatch || b.matches - a.matches)[0];
    const uplift = qualified.filter(p => p.uplift !== null && p.uplift > 0).sort((a, b) => b.uplift - a.uplift)[0];
    const lineup = lineups.find(l => base === null || l.winRate > base);

    const losses = {};
    rows.forEach(r => {
      if (r.result !== "loss") return;
      const s = matchScore(prepared, r);
      if (s) (losses[r.playerId] = losses[r.playerId] || []).push(s.score);
    });
    const carry = Object.entries(losses)
      .filter(([, scores]) => scores.length >= CHEMISTRY.minCarryLosses)
      .map(([id, scores]) => ({ id, average: mean(scores), matches: scores.length, best: Math.max(...scores) }))
      .filter(x => x.average >= CHEMISTRY.carryFloor)
      .sort((a, b) => b.average - a.average)[0];
    const nm = names(prepared);

    return [
      best && base !== null && best.winRate > base ? pairCard(DEFS.dynamicDuo, best, fmt(best.winRate, 0) + "% wins") : partnershipCard(DEFS.dynamicDuo),
      lineup ? partnershipCard(DEFS.dreamTeam, {
        players: lineup.players, winner: { id: lineup.players[0].id, name: lineup.players.map(x => x.name).join(", ") },
        value: fmt(lineup.winRate, 0) + "% wins",
        stats: [{ text: lineup.wins + "W " + lineup.draws + "D " + lineup.losses + "L · " + fmt(lineup.goalsForPerMatch, 1) + "–" + fmt(lineup.goalsAgainstPerMatch, 1) + " per match" }],
        sample: plural(lineup.matches, "match", "matches")
      }) : partnershipCard(DEFS.dreamTeam),
      worst && worst !== best && base !== null && worst.winRate < base ? pairCard(DEFS.divorce, worst, fmt(worst.winRate, 0) + "% wins") : partnershipCard(DEFS.divorce),
      uplift ? Object.assign(pairCard(DEFS.betterTogether, uplift, "+" + fmt(uplift.uplift, 0) + " pts"), {
        stats: [
          { text: fmt(uplift.winRate, 0) + "% wins together over " + plural(uplift.matches, "match", "matches") },
          { text: uplift.players[0].name + " without " + uplift.players[1].name + ": " + fmt(uplift.aWithout.winRate, 0) + "% (" + uplift.aWithout.matches + ")" },
          { text: uplift.players[1].name + " without " + uplift.players[0].name + ": " + fmt(uplift.bWithout.winRate, 0) + "% (" + uplift.bWithout.matches + ")" }
        ]
      }) : partnershipCard(DEFS.betterTogether),
      carry ? partnershipCard(DEFS.carry, {
        players: [{ id: carry.id, name: nm[carry.id] }], winner: { id: carry.id, name: nm[carry.id] },
        value: fmt(carry.average, 0) + " avg in defeats",
        stats: [{ text: "Best in a defeat: " + fmt(carry.best, 0) }, { text: "A typical match scores 50" }],
        sample: plural(carry.matches, "scored loss", "scored losses")
      }) : partnershipCard(DEFS.carry)
    ];
  }

  // ----------------------------------------------------------- rivalries

  // Club comparison. Ignores the club filter (it compares clubs); follows the
  // period and match type. By default it trims to the window every club with
  // enough matches has played in, so one club's older history cannot skew it.
  function rivalries(prepared, state, now, windowMode) {
    const f = I.filtersFor(state, now);
    let matches = I.filteredMatches(prepared, { clubIds: null, matchTypes: f.matchTypes, from: f.from, to: f.to });
    const clubIds = Object.keys(prepared.clubs);
    const spans = clubIds.map(id => {
      const ts = matches.filter(m => String(m.clubId) === id && m.timestampUnix).map(m => m.timestampUnix);
      return ts.length >= RIVALRY_MIN_MATCHES ? { id, first: Math.min(...ts), last: Math.max(...ts) } : null;
    }).filter(Boolean);
    let window = null;
    if (windowMode !== "all" && spans.length >= 2) {
      const from = Math.max(...spans.map(s => s.first));
      const to = Math.min(...spans.map(s => s.last));
      if (from <= to) window = { from, to };
    }
    if (window) matches = matches.filter(m => m.timestampUnix >= window.from && m.timestampUnix <= window.to);
    const keys = new Set(matches.map(m => m.clubId + "|" + m.matchId));
    const rows = prepared.rows.filter(r => keys.has(keyOf(r)) && S.isAppearance(r));

    const clubs = clubIds.map(id => clubCard(prepared, id, matches.filter(m => String(m.clubId) === id), rows.filter(r => String(r.clubId) === id)));
    const groupRows = f.groups ? rows.filter(r => f.groups.includes(S.positionGroup(r))) : rows;
    return {
      window: window ? { from: window.from * 1000, to: window.to * 1000 } : null,
      windowMode: windowMode === "all" ? "all" : "common",
      commonPossible: spans.length >= 2,
      clubs,
      players: playersAcrossClubs(prepared, groupRows),
      minMatches: RIVALRY_MIN_MATCHES
    };
  }

  function clubCard(prepared, id, matches, rows) {
    const sorted = matches.slice().sort((a, b) => b.timestampUnix - a.timestampUnix);
    const margin = m => (Number(m.goals) || 0) - (Number(m.goalsAgainst) || 0);
    const byMargin = sorted.slice().sort((a, b) => margin(b) - margin(a) || (Number(b.goals) || 0) - (Number(a.goals) || 0));
    const best = byMargin[0] && margin(byMargin[0]) > 0 ? byMargin[0] : null;
    const worst = byMargin.length && margin(byMargin[byMargin.length - 1]) < 0 ? byMargin[byMargin.length - 1] : null;

    // Event-based team totals only from matches where every appearance has a
    // complete event log; otherwise the team total would be short.
    const byMatch = {};
    rows.forEach(r => { (byMatch[keyOf(r)] = byMatch[keyOf(r)] || []).push(r); });
    const complete = Object.values(byMatch).filter(list => list.every(S.eventsUsable));
    const perMatch = (list, field) => list.length ? sum(list.map(ms => sum(ms.map(r => num(r[field]) || 0)))) / list.length : null;
    const all = Object.values(byMatch);
    const passesMade = sum(rows.map(r => num(r.passesMade) || 0));
    const passAttempts = sum(rows.map(r => num(r.passAttempts) || 0));
    const tacklesMade = sum(rows.map(r => num(r.tacklesMade) || 0));
    const tackleAttempts = sum(rows.map(r => num(r.tackleAttempts) || 0));
    return {
      id,
      name: prepared.clubs[id],
      qualified: matches.length >= RIVALRY_MIN_MATCHES,
      record: record(matches),
      league: record(matches.filter(m => m.matchType === "leagueMatch")),
      playoff: record(matches.filter(m => m.matchType === "playoffMatch")),
      form: sorted.slice(0, 5).map(m => m.result),
      best: best ? { label: matchLabel(prepared, best), when: best.timestampUnix * 1000 } : null,
      worst: worst ? { label: matchLabel(prepared, worst), when: worst.timestampUnix * 1000 } : null,
      output: {
        passAccuracy: passAttempts ? passesMade / passAttempts * 100 : null,
        passesPerMatch: perMatch(all, "passesMade"),
        shotsPerMatch: perMatch(all, "shots"),
        tackleSuccess: tackleAttempts ? tacklesMade / tackleAttempts * 100 : null,
        tacklesPerMatch: perMatch(all, "tacklesMade"),
        interceptionsPerMatch: perMatch(complete, "interceptions"),
        eventMatches: complete.length,
        matchesWithRows: all.length
      }
    };
  }

  function playersAcrossClubs(prepared, rows) {
    return S.groupByPlayer(rows).map(p => {
      const byClub = {};
      p.rows.forEach(r => { (byClub[r.clubId] = byClub[r.clubId] || []).push(r); });
      const clubs = Object.entries(byClub)
        .filter(([, list]) => list.length >= RIVALRY_MIN_MATCHES)
        .map(([id, list]) => {
          const scores = list.map(r => matchScore(prepared, r)).filter(Boolean).map(s => s.score);
          const results = list.map(r => r.result).filter(Boolean);
          return {
            id, name: prepared.clubs[id], appearances: list.length,
            score: mean(scores), scored: scores.length,
            winRate: results.length ? results.filter(r => r === "win").length / results.length * 100 : null,
            goalInvolvementsPerMatch: sum(list.map(involvement)) / list.length
          };
        })
        .sort((a, b) => (b.score || 0) - (a.score || 0));
      const scored = clubs.filter(c => c.score !== null);
      return {
        id: p.id, name: names(prepared)[p.id] || p.name, clubs,
        spread: scored.length >= 2 ? scored[0].score - scored[scored.length - 1].score : null
      };
    }).filter(p => p.clubs.length >= 2).sort((a, b) => (b.spread || 0) - (a.spread || 0));
  }

  // -------------------------------------------------------- playing style

  // Shares divide counters from the same source (both event-log counts, on
  // appearances with a complete log). Each share has a "typical" value built
  // from the same mix of position groups the player actually played.
  const shareCache = new WeakMap();

  function shareOf(rows, numFields, denFields) {
    const usable = rows.filter(r => S.isAppearance(r) && S.eventsUsable(r) &&
      numFields.concat(denFields).every(f => num(r[f]) !== null));
    const numerator = sum(usable.map(r => sum(numFields.map(f => num(r[f])))));
    const denominator = sum(usable.map(r => sum(denFields.map(f => num(r[f])))));
    return { numerator, denominator, matches: usable.length };
  }

  function peerShare(allRows, group, numFields, denFields) {
    let cache = shareCache.get(allRows);
    if (!cache) {
      cache = new Map();
      shareCache.set(allRows, cache);
    }
    const id = group + "|" + numFields.join("+") + "/" + denFields.join("+");
    if (!cache.has(id)) {
      const s = shareOf(allRows.filter(r => S.positionGroup(r) === group), numFields, denFields);
      cache.set(id, s.denominator ? s.numerator / s.denominator : null);
    }
    return cache.get(id);
  }

  function styleShare(rows, allRows, def) {
    const mine = shareOf(rows, def.num, def.den);
    const scale = def.scale || 100;
    if (mine.denominator < def.min) {
      return { value: null, needs: "Needs " + def.min + "+ " + def.denLabel + " (has " + mine.denominator + ")", matches: mine.matches };
    }
    let expectedNum = 0;
    let weight = 0;
    S.GROUPS.forEach(g => {
      const groupShare = shareOf(rows.filter(r => S.positionGroup(r) === g), def.num, def.den);
      const peer = peerShare(allRows, g, def.num, def.den);
      if (!groupShare.denominator || peer === null) return;
      expectedNum += peer * groupShare.denominator;
      weight += groupShare.denominator;
    });
    return {
      value: mine.numerator / mine.denominator * scale,
      expected: weight ? expectedNum / weight * scale : null,
      numerator: mine.numerator,
      denominator: mine.denominator,
      matches: mine.matches
    };
  }

  function styleCount(rows, allRows, key) {
    const agg = S.aggregate(rows, key);
    if (!agg.matchesWithData) return { value: null, needs: "No matches with this stat", matches: 0 };
    const adj = I.roleAdjusted(rows, allRows, key);
    return {
      total: agg.total, perMatch: agg.perMatch, per90: agg.per90,
      value: agg.per90 !== null ? agg.per90 : agg.perMatch,
      unit: agg.per90 !== null ? "/90" : "/match",
      expected: adj ? adj.expected : null,
      matches: agg.matchesWithData
    };
  }

  // Assists and second assists, both from the event log, on the same matches.
  function creativeInvolvement(rows) {
    const s = shareOf(rows, ["eventAssists", "secondAssists"], []);
    const usable = rows.filter(r => S.isAppearance(r) && S.eventsUsable(r) && num(r.eventAssists) !== null && num(r.secondAssists) !== null);
    const seconds = usable.map(r => num(r.secondsPlayed));
    const known = seconds.length && seconds.every(x => x !== null && x > 0);
    return {
      total: s.numerator, matches: s.matches,
      perMatch: s.matches ? s.numerator / s.matches : null,
      per90: known ? s.numerator / sum(seconds) * S.SECONDS_PER_90 : null
    };
  }

  const STYLE = [
    { key: "creating", label: "⚽ Goals & creativity", items: [
      { type: "count", key: "goals", label: "Goals" },
      { type: "count", key: "assists", label: "Assists" },
      { type: "count", key: "secondAssists", label: "Second assists" },
      { type: "creative", label: "Creative involvement", description: "Assists plus second assists, from matches with a complete event log. They never overlap: a second assist is the pass before the assist." }
    ] },
    { key: "finishing", label: "🎯 Shooting & finishing", items: [
      { type: "share", label: "Shots from inside the box", num: ["shotsOnTargetInsideBox", "shotsOffTargetInsideBox"],
        den: ["shotsOnTargetInsideBox", "shotsOffTargetInsideBox", "shotsOnTargetOutsideBox", "shotsOffTargetOutsideBox"],
        min: 8, denLabel: "located shots", description: "Share of shots taken inside the box. The rest came from outside it." },
      { type: "share", label: "Weak-foot goals", num: ["goalsWeakFoot"], den: ["eventGoals"], min: STYLE_MIN.goals, denLabel: "goals",
        description: "Share of goals scored with the weaker foot (both from the event log)." },
      { type: "share", label: "First-time goals", num: ["goalsFirstTime"], den: ["eventGoals"], min: STYLE_MIN.goals, denLabel: "goals",
        description: "Share of goals hit first time." }
    ] },
    { key: "passing", label: "🔁 Passing style", items: [
      { type: "share", label: "First-time passing", num: ["firstTimePasses"], den: ["passesCompleted", "passesFailed"], min: 30, denLabel: "logged passes",
        description: "First-time passes per 100 logged pass attempts. A tempo measure, not a success rate." },
      { type: "share", label: "Forward ambition", num: ["passesCompletedForward", "passesFailedForward"],
        den: ["passesCompletedForward", "passesFailedForward", "passesCompletedBackward", "passesFailedBackward", "passesCompletedSideways", "passesFailedSideways"],
        min: 30, denLabel: "passes with a direction", description: "Share of passes with a recorded direction played forward." },
      { type: "share", label: "Long-ball share", num: ["passesCompletedLong", "passesFailedLong"],
        den: ["passesCompletedShort", "passesFailedShort", "passesCompletedMedium", "passesFailedMedium", "passesCompletedLong", "passesFailedLong"],
        min: 30, denLabel: "passes with a length", description: "Share of passes with a recorded length that were long." }
    ] },
    { key: "discipline", label: "🛡️ Tackling risk & discipline", items: [
      { type: "count", key: "foulsWon", label: "Fouls won" },
      { type: "share", label: "Fouls per 10 tackle attempts", num: ["foulsConceded"], den: ["tacklesWon", "tacklesLost"], scale: 10, unit: "",
        min: STYLE_MIN.perTackle, denLabel: "logged tackle attempts",
        description: "Fouls conceded for every 10 tackles attempted (event log). A risk rate, not a percentage: fouls can happen without a tackle." },
      { type: "count", key: "dangerousTackles", label: "Dangerous tackles" },
      { type: "count", key: "yellowCards", label: "Yellow cards" }
    ] },
    { key: "aerial", label: "✈️ Aerial duels", items: [
      { type: "count", key: "aerialDuelsWonAttacking", label: "Attacking aerials won" },
      { type: "count", key: "aerialDuelsWonDefending", label: "Defensive aerials won" },
      { type: "share", label: "Aerials won in attack", num: ["aerialDuelsWonAttacking"], den: ["aerialDuelsWonAttacking", "aerialDuelsWonDefending"],
        min: 5, denLabel: "aerials won", description: "Share of aerial duels won that were attacking. EA does not record lost aerials, so there is no success rate." }
    ] },
    { key: "positioning", label: "📍 Positioning", items: [
      { type: "count", key: "outOfPosition", label: "Out-of-position flags" },
      { type: "share", label: "Severe positioning errors", num: ["outOfPositionSeverity4", "outOfPositionSeverity5"],
        den: ["outOfPositionSeverity1", "outOfPositionSeverity2", "outOfPositionSeverity3", "outOfPositionSeverity4", "outOfPositionSeverity5"],
        min: STYLE_MIN.severity, denLabel: "graded flags", lowerIsBetter: true,
        description: "Share of graded out-of-position flags at severity 4 or 5 of 5." },
      { type: "severity", label: "Severity spread" }
    ] },
    { key: "decisions", label: "🧠 Decision feedback", items: [
      { type: "share", label: "Best option taken", num: ["feedbackBestOptionTaken"],
        den: ["feedbackBestOptionTaken", "feedbackGoodOptionTaken", "feedbackShouldHavePassedElsewhere"], min: STYLE_MIN.graded, denLabel: "graded decisions",
        description: "EA graded the pass as the best option, as a share of graded passing decisions." },
      { type: "share", label: "Missed a better pass", num: ["feedbackShouldHavePassedElsewhere"],
        den: ["feedbackBestOptionTaken", "feedbackGoodOptionTaken", "feedbackShouldHavePassedElsewhere"], min: STYLE_MIN.graded, denLabel: "graded decisions",
        lowerIsBetter: true, description: "EA said a better pass was on, as a share of graded passing decisions." },
      { type: "count", key: "noGoodOption", label: "No good option" }
    ] }
  ];

  function severitySpread(rows) {
    const fields = [1, 2, 3, 4, 5].map(i => "outOfPositionSeverity" + i);
    const s = shareOf(rows, fields, fields);
    if (s.denominator < STYLE_MIN.severity) return { value: null, needs: "Needs " + STYLE_MIN.severity + "+ graded flags (has " + s.denominator + ")" };
    const usable = rows.filter(r => S.isAppearance(r) && S.eventsUsable(r) && fields.every(f => num(r[f]) !== null));
    const counts = fields.map(f => sum(usable.map(r => num(r[f]))));
    return { counts, total: s.denominator, matches: s.matches };
  }

  function playingStyle(prepared, playerRows) {
    const allRows = prepared.rows;
    return STYLE.map(section => ({
      key: section.key,
      label: section.label,
      items: section.items.map(def => {
        if (def.type === "count") {
          const metric = S.getMetric(def.key);
          return Object.assign({ type: "count", label: def.label, description: metric.description, direction: metric.higherIsBetter,
            confidence: metric.confidence }, styleCount(playerRows, allRows, def.key));
        }
        if (def.type === "creative") return Object.assign({ type: "creative", label: def.label, description: def.description }, creativeInvolvement(playerRows));
        if (def.type === "severity") return Object.assign({ type: "severity", label: def.label }, severitySpread(playerRows));
        return Object.assign({ type: "share", label: def.label, description: def.description, unit: def.unit === undefined ? "%" : def.unit,
          denLabel: def.denLabel, lowerIsBetter: !!def.lowerIsBetter }, styleShare(playerRows, allRows, def));
      })
    }));
  }

  // ----------------------------------------------------------- archetypes

  // Observed usage only: which archetype ids the squad actually played.
  function squadArchetypes(prepared, state, now) {
    const filters = Object.assign(I.filtersFor(state, now), { groups: null });
    const rows = S.filterRows(prepared.rows, filters).filter(S.isAppearance);
    const nm = names(prepared);
    const usage = {};
    const groupApps = {};
    rows.forEach(r => {
      const g = S.positionGroup(r);
      if (g) groupApps[g] = (groupApps[g] || 0) + 1;
      if (!r.archetypeId) return;
      const id = String(r.archetypeId);
      const u = usage[id] || (usage[id] = { id, name: S.archetypeName(id), appearances: 0, players: {}, groups: {}, scores: {} });
      u.appearances++;
      u.players[r.playerId] = (u.players[r.playerId] || 0) + 1;
      if (g) u.groups[g] = (u.groups[g] || 0) + 1;
      const s = matchScore(prepared, r);
      if (s) (u.scores[s.group] = u.scores[s.group] || []).push(s.score);
    });
    const total = sum(Object.values(groupApps));
    const popularity = Object.values(usage).map(u => ({
      id: u.id, name: u.name, appearances: u.appearances,
      share: total ? u.appearances / total * 100 : null,
      players: Object.entries(u.players).sort((a, b) => b[1] - a[1]).map(([id, n]) => ({ id, name: nm[id] || id, appearances: n })),
      groups: u.groups,
      // Per position group only: an archetype's score is never averaged across roles.
      scoreByGroup: Object.entries(u.scores).map(([g, scores]) => ({ group: g, average: mean(scores), matches: scores.length }))
        .sort((a, b) => b.matches - a.matches)
    })).sort((a, b) => b.appearances - a.appearances);

    const gaps = Object.entries(groupApps)
      .filter(([g, n]) => g !== "GK" && total && n / total >= 0.15)
      .map(([g, n]) => {
        const inGroup = popularity.filter(u => u.groups[g]).sort((a, b) => b.groups[g] - a.groups[g]);
        const untried = Object.entries(I.ARCHETYPE_PROFILES)
          .filter(([id, prof]) => prof.groups.includes(g) && !inGroup.some(u => u.id === id))
          .map(([id, prof]) => ({ id, name: S.archetypeName(id), focus: prof.focus }));
        const top = inGroup[0];
        const reliance = top && top.groups[g] / n >= 0.6 ? { id: top.id, name: top.name, share: top.groups[g] / n * 100 } : null;
        return { group: g, appearances: n, used: inGroup.map(u => ({ id: u.id, name: u.name, appearances: u.groups[g] })), untried, reliance };
      })
      .sort((a, b) => b.appearances - a.appearances);
    return { popularity, gaps, note: I.ARCHETYPE_NOTE };
  }

  return {
    SESSION_GAP_SECONDS,
    CHEMISTRY,
    RECORDS,
    STREAKS,
    STYLE,
    CORRELATION_NOTE,
    sessions,
    matchday,
    chatSummary,
    records,
    personalRecords,
    brokenRecords,
    chemistry,
    rivalries,
    playingStyle,
    squadArchetypes
  };
})();
