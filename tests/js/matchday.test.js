"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadMatchday, loadFixture } = require("./load");

const { S, I, M } = loadMatchday();
const fixture = loadFixture();
const NOW = new Date("2026-11-12T12:00:00Z");
const CLUBS = { "454058": "KungFu Pandas", "451080": "Bamboo Shoots", "413965": "Torquay" };
const STATE = Object.assign({}, I.DEFAULT_STATE, { club: "all", period: "all", group: "all" });

function data(overrides) {
  return Object.assign({ ok: true, clubs: CLUBS, matches: fixture.matches, appearances: fixture.players, sync: null }, overrides);
}

const prepared = I.prepare(data());
const keyOf = r => r.clubId + "|" + r.matchId;
const plain = v => JSON.parse(JSON.stringify(v));
const timeOf = r => { const d = S.parseTimestamp(r); return d ? d.getTime() : null; };
const latest = M.matchday(prepared, STATE, NOW, null);

test("sessions split at a gap of two hours or more", () => {
  const base = fixture.matches[0];
  const t0 = 1_800_000_000;
  const at = (id, t) => Object.assign({}, base, { matchId: id, timestampUnix: t });
  const matches = [at("a", t0), at("b", t0 + 3600), at("c", t0 + 3600 + M.SESSION_GAP_SECONDS), at("d", t0 + 3600 + M.SESSION_GAP_SECONDS + 7199)];
  const p = I.prepare(data({ matches, appearances: [] }));
  const list = M.sessions(p, { clubIds: null, matchTypes: null });
  assert.deepEqual(plain(list.map(s => s.matches.map(m => m.matchId))), [["a", "b"], ["c", "d"]]);
});

test("matchday report covers the latest session and can browse older ones", () => {
  const r = latest.session;
  assert.ok(r, "no session");
  assert.equal(latest.sessions[0].id, r.id, "newest session first");
  assert.equal(r.newer, null);
  assert.equal(r.record.played, r.matches.length);
  assert.equal(r.record.wins + r.record.draws + r.record.losses, r.record.played);
  if (latest.sessions.length > 1) {
    const older = M.matchday(prepared, STATE, NOW, r.older).session;
    assert.equal(older.id, r.older);
    assert.equal(older.newer, r.id);
  }
});

test("matchday headline names real winners and keeps Panda and Shotgun apart", () => {
  const h = latest.session.headline;
  assert.ok(h.panda.winner, "no Panda of the Night");
  if (h.shotgun.winner) assert.notEqual(h.shotgun.winner.id, h.panda.winner.id);
  const text = latest.session.share;
  assert.match(text, /PandaMetrics matchday report/);
  assert.ok(text.includes(h.panda.winner.name + " ("), "share text names the Panda of the Night");
  if (h.goldenBoot.winner) assert.match(text, /Golden Boot: .+ \(\d+ goals?\)/);
  assert.ok(!/undefined|NaN|null/.test(text), text);
});

test("golden boot and assist king are not awarded at zero", () => {
  const zeroed = fixture.players.map(r => Object.assign({}, r, { goals: 0, assists: 0, eventGoals: 0, eventAssists: 0 }));
  const p = I.prepare(data({ appearances: zeroed }));
  const h = M.matchday(p, STATE, NOW, null).session.headline;
  assert.equal(h.goldenBoot.winner, null);
  assert.equal(h.assistKing.winner, null);
});

test("count-based personalities need someone to have actually done it", () => {
  const zeroed = fixture.players.map(r => Object.assign({}, r, { goalsOffPost: 0, redCards: 0 }));
  const p = I.prepare(data({ appearances: zeroed }));
  const awards = I.personalities(p, p.rows, 1).awards;
  ["woodwork", "earlyShower"].forEach(key => {
    const a = awards.find(x => x.key === key);
    assert.ok(a, key);
    assert.equal(a.winner, null, key + " awarded at zero");
  });
});

test("records are only broken when beaten, never on a tie", () => {
  const r = latest.session;
  const keys = new Set(r.matches.map(m => m.clubId + "|" + m.matchId));
  const before = prepared.rows.filter(row => S.isAppearance(row) && !keys.has(keyOf(row)) && timeOf(row) < r.start * 1000);
  r.records.filter(x => x.scope === "squad").forEach(x => {
    const def = M.RECORDS.find(d => d.key === x.key);
    const best = Math.max(...before.map(row => def.value(row, prepared)).filter(v => v !== null));
    assert.ok(x.value > best, x.key);
    assert.equal(x.previous, best);
  });
  r.records.filter(x => x.scope === "personal").forEach(x => assert.ok(x.previous > 0 && x.value > x.previous, x.key));

  // Equal the pre-session squad goals record: no new record.
  const goalsDef = M.RECORDS.find(d => d.key === "goals");
  const target = Math.max(...before.map(row => goalsDef.value(row, prepared)).filter(v => v !== null));
  let placed = false;
  const tied = fixture.players.map(row => {
    if (!keys.has(keyOf(row))) return row;
    const goals = !placed && S.isAppearance(row) ? target : Math.min(Number(row.goals) || 0, target - 1);
    placed = placed || goals === target;
    return Object.assign({}, row, { goals });
  });
  const p = I.prepare(data({ appearances: tied }));
  const again = M.matchday(p, STATE, NOW, r.id).session;
  assert.ok(!again.records.some(x => x.key === "goals" && x.scope === "squad"), "a tie broke the record");
});

test("all-time records and streaks are consistent with the rows", () => {
  const rec = M.records(prepared, STATE, NOW);
  const goals = rec.singleMatch.find(x => x.key === "goals");
  const maxGoals = Math.max(...prepared.rows.filter(S.isAppearance).map(r => Number(r.goals) || 0));
  assert.equal(goals.value, maxGoals);
  const acc = rec.singleMatch.find(x => x.key === "passAccuracy");
  assert.match(acc.detail, /^(\d+)\/(\d+) passes$/);
  assert.ok(Number(acc.detail.split("/")[1].split(" ")[0]) >= rec.minPassAttempts);

  const scoring = rec.streaks.find(s => s.key === "scoring").player;
  if (scoring) {
    const rows = prepared.rows.filter(r => String(r.playerId) === String(scoring.id) && S.isAppearance(r) && timeOf(r) !== null)
      .sort((a, b) => timeOf(a) - timeOf(b));
    let run = 0, best = 0;
    rows.forEach(r => { run = (Number(r.goals) || 0) > 0 ? run + 1 : 0; best = Math.max(best, run); });
    assert.equal(scoring.length, best);
  }
  const personal = M.personalRecords(prepared, STATE, NOW, scoring ? scoring.id : prepared.rows[0].playerId);
  assert.equal(personal.singleMatch.length, M.RECORDS.length);
});

test("chemistry pairs count shared matches, the matrix is symmetric and awards respect minimums", () => {
  const ch = M.chemistry(prepared, STATE, NOW);
  const apps = prepared.rows.filter(S.isAppearance);
  const matchesOf = id => new Set(apps.filter(r => String(r.playerId) === String(id)).map(keyOf));
  ch.pairs.slice(0, 10).forEach(p => {
    const a = matchesOf(p.players[0].id);
    const shared = [...matchesOf(p.players[1].id)].filter(k => a.has(k)).length;
    assert.equal(p.matches, shared, p.key);
    assert.equal(p.qualified, p.matches >= M.CHEMISTRY.minShared);
  });
  const cells = ch.matrix.cells;
  cells.forEach((row, i) => row.forEach((c, j) => {
    if (i === j) return assert.equal(c, null);
    assert.equal(c.shared, cells[j][i].shared);
    assert.equal(c.winRate, cells[j][i].winRate);
  }));
  const duo = ch.awards.find(a => a.key === "dynamicDuo");
  if (duo.winner) {
    const pair = ch.pairs.find(p => p.players.every(x => duo.players.some(y => y.id === x.id)));
    assert.ok(pair.matches >= M.CHEMISTRY.minShared);
    assert.ok(pair.winRate > ch.overall.winRate);
  }
  ch.lineups.forEach(l => {
    assert.ok(l.matches >= M.CHEMISTRY.minLineup);
    assert.ok(l.players.length >= M.CHEMISTRY.minLineupSize);
  });
  assert.match(ch.note, /not proof/);
});

test("rivalries exclude friendlies and use a common window when clubs overlap", () => {
  const friendly = Object.assign({}, fixture.matches[0], { matchId: "f1", matchType: "friendlyMatch", result: "loss", goals: 0, goalsAgainst: 9 });
  const p = I.prepare(data({ matches: fixture.matches.concat([friendly]) }));
  const rv = M.rivalries(p, STATE, NOW, "all");
  const club = rv.clubs.find(c => c.id === String(friendly.clubId));
  const official = fixture.matches.filter(m => String(m.clubId) === String(friendly.clubId)).length;
  assert.equal(club.record.played, official);
  rv.clubs.forEach(c => assert.equal(c.qualified, c.record.played >= rv.minMatches));

  const t0 = 1_800_000_000;
  const day = 86400;
  const mk = (club, i, t) => Object.assign({}, fixture.matches[0], { clubId: club, matchId: club + "-" + i, timestampUnix: t, matchType: "leagueMatch" });
  const ms = [0, 1, 2, 3, 4].map(i => mk("454058", i, t0 + i * day))
    .concat([2, 3, 4, 5, 6].map(i => mk("451080", i, t0 + i * day)));
  const q = I.prepare(data({ matches: ms, appearances: [] }));
  const common = M.rivalries(q, STATE, NOW, "common");
  assert.deepEqual(plain(common.window), { from: (t0 + 2 * day) * 1000, to: (t0 + 4 * day) * 1000 });
  assert.equal(common.clubs.find(c => c.id === "454058").record.played, 3);
  assert.equal(M.rivalries(q, STATE, NOW, "all").window, null);
});

test("playing-style shares divide compatible counters and need a minimum sample", () => {
  const player = prepared.rows.find(S.isAppearance).playerId;
  const rows = prepared.rows.filter(r => r.playerId === player);
  const style = M.playingStyle(prepared, rows);
  const shares = style.flatMap(s => s.items).filter(i => i.type === "share");
  assert.ok(shares.length >= 8);
  shares.forEach(s => {
    if (s.value === null) return assert.match(s.needs, /Needs/);
    assert.ok(s.numerator <= s.denominator || s.unit === "", s.label);
    assert.ok(s.value >= 0);
  });
  const def = M.STYLE.flatMap(s => s.items).filter(i => i.type === "share");
  def.forEach(d => {
    const sources = new Set(d.num.concat(d.den).map(f => (S.METRICS.find(m => m.fields && m.fields.includes(f)) || { source: "event" }).source));
    assert.ok(sources.size <= 1, d.label + " mixes sources");
  });
  const tiny = M.playingStyle(prepared, rows.slice(0, 1)).flatMap(s => s.items).find(i => i.label === "Forward ambition");
  if (tiny.denominator === undefined) assert.equal(tiny.value, null);
});

test("squad archetypes report scores per position group, never blended", () => {
  const sq = M.squadArchetypes(prepared, STATE, NOW);
  assert.ok(sq.popularity.length > 0);
  sq.popularity.forEach(u => {
    const groups = u.scoreByGroup.map(g => g.group);
    assert.equal(new Set(groups).size, groups.length);
    u.scoreByGroup.forEach(g => assert.ok(S.GROUPS.includes(g.group)));
    assert.ok(u.players.reduce((n, p) => n + p.appearances, 0) === u.appearances);
  });
  sq.gaps.forEach(g => g.untried.forEach(a => assert.ok(!g.used.some(u => u.id === a.id))));
  assert.match(sq.note, /.+/);
});
