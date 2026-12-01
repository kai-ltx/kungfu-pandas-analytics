// ==========================================
// PANDAMETRICS V5 - DASHBOARD UI
// ==========================================
//
// Rendering only: all numbers come from PandaInsights / PandaMatchday / PandaStats.
// Every interpolated string goes through esc().

(function () {
  "use strict";

  const S = PandaStats;
  const I = PandaInsights;
  const M = PandaMatchday;

  const VIEWS = [
    ["overview", "🐼 Panda Den"],
    ["rankings", "🏆 Rankings"],
    ["evolution", "📈 Evolution"],
    ["lab", "🔬 Panda Lab"],
    ["squad", "🃏 Squad & Builds"],
    ["awards", "🌟 Awards"]
  ];

  // Which global filters each section (and subtab) uses, shown under the filters.
  const FILTER_NOTES = {
    overview: "The matchday report covers a whole night for the selected club, so it ignores the period and position. Everything else follows the filters; form ignores the period.",
    rankings: {
      scores: "",
      rivalries: "Club rivalries compare all three clubs, so they ignore the club filter. Period applies; position only changes the player-by-club table."
    },
    evolution: "Form (last 5 vs previous 5) ignores the period filter.",
    lab: "Stats, style and badges follow the filters. Form ignores the period; personal bests are all-time for the selected club and position.",
    squad: {
      cards: "Badges follow the filters. Form and the build advisor use every match for the selected club and position.",
      chemistry: "Chemistry follows the club and period. Position is ignored: a partnership counts every match two players shared, whatever their roles.",
      archetypes: "Archetype usage follows the club and period. Position is ignored so every role shows."
    },
    awards: {
      week: "Weekly Bamboo is the last complete week for the selected club and position, so it ignores the period.",
      period: "Selected-period awards follow all three filters.",
      records: "Records are all-time for the selected club and position, so they ignore the period."
    }
  };

  function filterNote() {
    const note = FILTER_NOTES[state.view];
    if (typeof note === "string") return note;
    const sub = state.view === "rankings" ? state.rankTab : state.view === "squad" ? state.squadTab : state.awardsScope;
    return note[sub] || "";
  }

  const state = Object.assign({}, I.DEFAULT_STATE, {
    view: "overview",
    category: "passing",
    player: null,
    evoMode: window.matchMedia && window.matchMedia("(max-width: 700px)").matches ? "mini" : "squad",
    awardsScope: "week",
    rankTab: "scores",
    squadTab: "cards",
    rivalWindow: "common",
    session: null,
    pair: null,
    scrollTo: null
  });

  let prepared = null;
  let model = null;
  let loadedAt = null;

  const $ = id => document.getElementById(id);

  // ------------------------------------------------------------- helpers

  function esc(value) {
    return String(value === null || value === undefined ? "" : value).replace(/[&<>"']/g, c => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }

  function num(v, d) {
    return v === null || v === undefined || !Number.isFinite(v) ? "—" : v.toFixed(d === undefined ? 1 : d);
  }

  function signed(v, d, unit) {
    if (v === null || v === undefined || !Number.isFinite(v)) return "—";
    return (v > 0 ? "+" : "") + v.toFixed(d) + (unit || "");
  }

  function dateLabel(value, withTime) {
    if (!value) return "—";
    const d = value instanceof Date ? value : new Date(value);
    if (isNaN(d)) return "—";
    const opts = { timeZone: "Europe/London", day: "numeric", month: "short" };
    if (withTime) Object.assign(opts, { hour: "2-digit", minute: "2-digit" });
    return d.toLocaleString("en-GB", opts);
  }

  function badge(confidence) {
    if (confidence === "experimental") return '<span class="badge exp" title="Unverified mapping; not used in scores">Experimental</span>';
    if (confidence === "medium") return '<span class="badge med" title="Derived or caveated metric">Caveat</span>';
    return "";
  }

  function coverageChip(withData, appearances) {
    if (!appearances) return "";
    const pct = withData / appearances * 100;
    const cls = pct >= 95 ? "ok" : pct >= 75 ? "warn" : "bad";
    return `<span class="chip cov ${cls}" title="Matches with this data / appearances">${withData}/${appearances} matches</span>`;
  }

  function groupChips(byGroup) {
    return Object.entries(byGroup || {})
      .sort((a, b) => b[1].appearances - a[1].appearances)
      .map(([g, v]) => `<span class="chip grp ${esc(g)}">${esc(g)} ${num(v.score, 0)} <small>(${v.appearances})</small></span>`)
      .join("");
  }

  function formChips(form) {
    return form.map(r => `<span class="form ${esc(r)}">${esc((r || "?")[0].toUpperCase())}</span>`).join("");
  }

  function bar(pct) {
    const w = Math.max(0, Math.min(100, pct || 0));
    return `<div class="bar"><div class="fill" style="width:${w.toFixed(1)}%"></div></div>`;
  }

  function empty(text, hint, icon) {
    return `<div class="panel empty"><div class="empty-icon">${icon || "🎋"}</div><b>${esc(text)}</b>${hint ? `<div class="muted small">${esc(hint)}</div>` : ""}</div>`;
  }

  // ▲ / ▼ / ● with colour from whether the change is good, not its sign.
  function trendChip(t, change, digits, unit) {
    if (!t || t.direction === "unknown") return '<span class="trend none">–</span>';
    const icon = t.direction === "up" ? "▲" : t.direction === "down" ? "▼" : "●";
    const cls = t.direction === "steady" ? "steady" : t.good === false ? "bad" : t.good === true ? "good" : "neutral";
    return `<span class="trend ${cls}">${icon} ${esc(signed(change, digits === undefined ? 1 : digits, unit))}</span>`;
  }

  function badgeChips(badges) {
    return (badges || []).map(b => `<span class="chip persona" title="${b.byCount ? "Award winner" : esc(num(b.index, 1)) + "× typical for their positions" + (b.winner ? " · award winner" : "")}">${esc(b.title)}</span>`).join("");
  }

  function scoreButton(id, score, cls) {
    return `<button class="score-link ${cls || ""}" data-explain="${esc(id)}" title="Explain this Panda Score">${num(score, 0)}</button>`;
  }

  function recentDots(recent) {
    if (!recent || !recent.length) return '<span class="muted small">No scored matches yet</span>';
    return `<span class="recent">${recent.map(r => `<span class="dot ${r.score >= 60 ? "hi" : r.score < 40 ? "lo" : "mid"}" title="${esc(dateLabel(r.when))} · ${esc(r.group)} · ${num(r.score, 0)}${r.result ? " · " + esc(r.result) : ""}">${num(r.score, 0)}</span>`).join("")}</span>`;
  }

  function formUnit(metricKey) {
    if (metricKey === "pandaScore") return "";
    const m = S.getMetric(metricKey);
    return m.type === "ratio" ? " pp" : m.display === "total" ? " /match" : "";
  }

  // -------------------------------------------------------------- charts

  const PALETTE = ["#baff83", "#62d69e", "#ffd76a", "#7cc8ff", "#ff9685", "#c79bff", "#ffb35c", "#9be7e0", "#f0f8f1", "#a7bcae"];

  function finiteValues(seriesList) {
    return seriesList.flatMap(s => s.points.map(p => p.value)).filter(v => v !== null && Number.isFinite(v));
  }

  function lineChart(seriesList, keys, complete, opts) {
    const o = Object.assign({ width: 640, height: 220, pad: 36, min: null, max: null }, opts);
    const values = finiteValues(seriesList);
    if (!values.length || keys.length < 1) return '<div class="muted small">Not enough data for a chart yet.</div>';
    const lo = o.min !== null ? o.min : 0;
    const hi = o.max !== null ? o.max : Math.max(...values, lo + 1);
    const span = hi - lo || 1;
    const left = o.axis === false ? o.pad : 42;
    const right = 28;
    const bottom = o.axis === false ? o.pad : 32;
    const x = i => left + (keys.length === 1 ? (o.width - left - right) / 2 : i * (o.width - left - right) / (keys.length - 1));
    const y = v => o.height - bottom - (v - lo) / span * (o.height - bottom - 16);
    const mid = lo + span / 2;

    const lines = seriesList.map((s, si) => {
      const color = s.color || PALETTE[si % PALETTE.length];
      let solid = "";
      let dashed = "";
      let previous = null;
      let solidOpen = false;
      const dots = [];
      s.points.forEach((p, i) => {
        if (p.value === null || !Number.isFinite(p.value)) return;
        const here = x(i).toFixed(1) + "," + y(p.value).toFixed(1);
        if (previous !== null && i === previous + 1) {
          solid += (solidOpen ? "L" : "M") + here;
          solidOpen = true;
        } else {
          if (previous !== null) {
            dashed += "M" + x(previous).toFixed(1) + "," + y(s.points[previous].value).toFixed(1) + "L" + here;
          }
          solid += "M" + here;
          solidOpen = true;
        }
        previous = i;
        const hollow = complete && complete[i] === false;
        dots.push(`<circle cx="${x(i).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="${o.dot || 3.5}" fill="${hollow ? "#14251d" : color}" stroke="${color}" stroke-width="1.5"><title>${esc(s.name)} · ${esc(keys[i])}: ${num(p.value)}${p.sample !== undefined ? " (" + p.sample + " matches)" : ""}${hollow ? " · in progress" : ""}</title></circle>`);
      });
      const stroke = `fill="none" stroke="${color}" stroke-width="${o.stroke || 2.5}" stroke-linecap="round" stroke-linejoin="round"`;
      return `<path d="${solid}" ${stroke}/>${dashed ? `<path d="${dashed}" ${stroke} stroke-dasharray="4 4" opacity="0.45"/>` : ""}${dots.join("")}`;
    }).join("");

    const grid = [hi, mid, lo].map(v =>
      `<line x1="${left}" y1="${y(v).toFixed(1)}" x2="${o.width - right}" y2="${y(v).toFixed(1)}" stroke="rgba(240,248,241,0.12)"/>`
    ).join("");
    const reference = o.reference !== undefined && o.reference > lo && o.reference < hi
      ? `<line x1="${left}" y1="${y(o.reference).toFixed(1)}" x2="${o.width - right}" y2="${y(o.reference).toFixed(1)}" stroke="rgba(255,215,106,0.35)" stroke-dasharray="2 4"/>`
      : "";
    const labelStep = Math.max(1, Math.ceil(keys.length / 6));
    const axis = o.axis === false ? reference : `
      ${grid}${reference}
      <text x="4" y="${y(hi) + 4}" class="axis">${num(hi, hi >= 10 ? 0 : 1)}</text>
      <text x="4" y="${y(lo) + 4}" class="axis">${num(lo, 0)}</text>
      ${keys.map((k, i) => {
        if (i % labelStep !== 0 && i !== keys.length - 1) return "";
        const anchor = i === 0 ? "start" : i === keys.length - 1 ? "end" : "middle";
        return `<text x="${x(i)}" y="${o.height - 8}" class="axis" text-anchor="${anchor}">${esc(k.slice(5))}</text>`;
      }).join("")}`;

    return `<svg viewBox="0 0 ${o.width} ${o.height}" class="chart" role="img" aria-label="${esc(o.label || "trend chart")}">${axis}${lines}</svg>`;
  }

  function legend(seriesList) {
    return `<div class="legend">${seriesList.map((s, i) =>
      `<span><i style="background:${s.color || PALETTE[i % PALETTE.length]}"></i>${esc(s.name)}</span>`).join("")}</div>`;
  }

  // ------------------------------------------------------------- filters

  function renderFilters() {
    const clubs = Object.entries(prepared.clubs);
    const opt = (value, label, current) => `<option value="${esc(value)}" ${String(value) === String(current) ? "selected" : ""}>${esc(label)}</option>`;
    const changed = state.club !== "all" || state.period !== "all" || state.group !== "all";
    const note = filterNote();
    $("filters").innerHTML = `
      <div class="filters">
        <label>Club<select data-filter="club">${opt("all", "All clubs", state.club)}${clubs.map(([id, name]) => opt(id, name, state.club)).join("")}</select></label>
        <label>Period<select data-filter="period">${I.PERIODS.map(p => opt(p.key, p.label, state.period)).join("")}</select></label>
        <label>Position<select data-filter="group">${opt("all", "All positions", state.group)}${S.GROUPS.filter(g => g !== "GK").map(g => opt(g, S.GROUP_LABELS[g] + "s", state.group)).join("")}</select></label>
        <label class="reset-wrap">&nbsp;<button id="resetFilters" ${changed ? "" : "disabled"}>↺ Reset</button></label>
      </div>
      ${note ? `<div class="filter-note">${esc(note)}</div>` : ""}`;
    document.querySelectorAll("[data-filter]").forEach(el => {
      el.onchange = () => {
        state[el.dataset.filter] = el.value;
        if (el.dataset.filter === "period" && state.view === "awards") state.awardsScope = "period";
        render();
      };
    });
    $("resetFilters").onclick = () => {
      Object.assign(state, { club: "all", period: "all", group: "all" });
      render();
    };
  }

  function renderNav() {
    $("nav").innerHTML = VIEWS.map(([key, label]) =>
      `<button data-view="${key}" class="${state.view === key ? "active" : ""}" aria-current="${state.view === key ? "page" : "false"}">${esc(label)}</button>`).join("");
    document.querySelectorAll("[data-view]").forEach(b => {
      b.onclick = () => {
        state.view = b.dataset.view;
        render();
        window.scrollTo({ top: 0, behavior: "smooth" });
      };
    });
    const active = document.querySelector("#nav button.active");
    if (active && active.scrollIntoView) active.scrollIntoView({ block: "nearest", inline: "center" });
  }

  // ---------------------------------------------------------- award cards

  function statLines(stats) {
    if (!stats || !stats.length) return "";
    return `<ul class="award-stats">${stats.map(s => `<li>${esc(s.text)}${s.experimental ? ' <span class="badge exp">Experimental</span>' : ""}</li>`).join("")}</ul>`;
  }

  function awardCard(a) {
    const cls = a.kind === "personality" ? "persona" : a.shame ? "shame" : "";
    const none = a.byCount ? "Nobody has done it yet in this filter."
      : a.kind === "personality" ? "Nobody stood out enough (needs 1.25× typical for their positions)." : "No eligible winner yet.";
    const why = a.winner ? statLines(a.stats) : `<div class="muted small">${none}</div>`;
    const footer = [
      a.shame && a.advice && a.winner ? "Redemption plan: " + esc(a.advice) : "",
      a.note ? esc(a.note) : "",
      a.sample ? `<span class="muted">${esc(a.sample)}</span>` : ""
    ].filter(Boolean).join("<br>");
    return `<div class="award ${cls}">
      <div class="award-title">${esc(a.title)} ${a.experimental ? '<span class="badge exp" title="Uses an unverified community event mapping">🧪 Experimental data</span>' : ""}</div>
      <div class="award-player">${a.winner ? `<button class="name-link" data-player="${esc(a.winner.id)}">${esc(a.winner.name)}</button>` : "—"}</div>
      <div class="award-number">${a.value ? esc(a.value) : ""}</div>
      ${a.winner && a.quip ? `<div class="award-quip">${esc(a.quip)}</div>` : ""}
      <div class="award-description">${esc(a.description)}</div>
      ${why}
      ${footer ? `<div class="award-footer">${footer}</div>` : ""}
    </div>`;
  }

  // ------------------------------------------------------------- overview

  function dayLabel(unix) {
    return new Date(unix * 1000).toLocaleDateString("en-GB", { timeZone: "Europe/London", weekday: "long", day: "numeric", month: "short" });
  }

  function compactAward(a) {
    const cls = a.kind === "personality" ? "persona" : a.shame ? "shame" : "";
    const line = a.quip
      || (["pandaOfWeek", "shotgunTarget"].includes(a.key) ? "Panda Score " + a.value + " · " + a.sample : "")
      || (a.stats[0] && a.stats[0].text) || "";
    return `<div class="award mini ${cls}">
      <div class="award-title">${esc(a.title)}${a.experimental ? ' <span class="badge exp" title="Uses an unverified community event mapping">🧪</span>' : ""}</div>
      <div class="award-player"><button class="name-link" data-player="${esc(a.winner.id)}">${esc(a.winner.name)}</button></div>
      ${line ? `<div class="award-quip">${esc(line)}</div>` : ""}
    </div>`;
  }

  function performance(p, cls) {
    return `<div class="standout ${cls}">
      <b class="score-pill ${cls}">${num(p.score, 0)}</b>
      <div class="grow"><button class="name-link" data-player="${esc(p.id)}">${esc(p.name)}</button>
        <span class="muted small">${esc(S.GROUP_LABELS[p.group] || p.group)} · ${esc(p.match)}</span>
        ${p.line ? `<div class="small muted">${esc(p.line)}</div>` : ""}</div>
    </div>`;
  }

  function brokenRecordRow(r) {
    return `<div class="record-row">
      <span class="chip ${r.scope === "squad" ? "good" : "persona"}">${r.scope === "squad" ? "🏅 Squad record" : "⭐ Personal best"}</span>
      <span><b>${esc(r.label)}</b>: <button class="name-link" data-player="${esc(r.id)}">${esc(r.name)}</button> ${esc(r.display)}
      <span class="muted small">vs ${esc(r.opponent || "?")} · previous best ${esc(r.previousDisplay)}</span></span>
    </div>`;
  }

  function matchdayPanel(md) {
    const s = md.session;
    if (!s) {
      return `<div class="panel matchday"><div class="eyebrow">🌙 LAST NIGHT'S CARNAGE</div><p>No official matches for this club yet. The first session report appears after the first synced match.</p></div>`;
    }
    const rec = s.record;
    const h = s.headline;
    const options = md.sessions.map(x => `<option value="${esc(x.id)}" ${x.id === s.id ? "selected" : ""}>${esc(dateLabel(x.start * 1000, true))} · ${x.matches} match${x.matches === 1 ? "" : "es"}</option>`).join("");
    const headline = [h.panda, h.shotgun, h.goldenBoot, h.assistKing, h.passionate].filter(a => a && a.winner).map(compactAward).join("");
    const best = s.standouts.best.map(p => performance(p, "hi")).join("");
    const worst = s.standouts.worst.map(p => performance(p, "lo")).join("");
    const sp = s.surprise;
    const surprise = sp ? `<div class="note">${sp.change > 0 ? "😲 <b>Biggest surprise</b>" : "🥶 <b>Off night</b>"}: <button class="name-link" data-player="${esc(sp.id)}">${esc(sp.name)}</button> averaged <b>${num(sp.tonight, 0)}</b> over ${sp.matches} match${sp.matches === 1 ? "" : "es"} against a usual ${num(sp.usual, 0)} from ${sp.history} earlier matches (${signed(sp.change, 0)}).</div>` : "";
    const matches = s.matches.map(m => `
      <div class="match-row">
        <span class="form ${esc(m.result)}">${esc((m.result || "?")[0].toUpperCase())}</span>
        <span class="grow">${esc(prepared.clubs[m.clubId] || m.clubId)} <span class="muted">vs</span> ${esc(m.opponentName)}</span>
        <b>${m.goals}–${m.goalsAgainst}</b>
        <span class="muted small">${dateLabel(m.timestampUnix * 1000, true)}${m.matchType === "playoffMatch" ? " · Playoff" : ""}</span>
      </div>`).join("");
    return `<div class="panel matchday">
      <div class="eyebrow">${s.position === 0 ? "🌙 LAST NIGHT'S CARNAGE" : "📼 FROM THE ARCHIVE"}</div>
      <div class="session-nav">
        <button data-session="${esc(s.older || "")}" ${s.older ? "" : "disabled"} aria-label="Older session">◀</button>
        <select id="sessionPick" aria-label="Pick a session">${options}</select>
        <button data-session="${esc(s.newer || "")}" ${s.newer ? "" : "disabled"} aria-label="Newer session">▶</button>
      </div>
      <h2>${esc(dayLabel(s.start))} · ${esc(s.clubs.join(" + "))}</h2>
      <div class="scoreline">
        <span><b>${rec.played}</b>played</span><span><b>${rec.wins}-${rec.draws}-${rec.losses}</b>W-D-L</span>
        <span><b>${num(rec.winRate, 0)}%</b>wins</span><span><b>${rec.goalsFor}–${rec.goalsAgainst}</b>goals</span>
      </div>
      ${headline ? `<div class="award-grid compact">${headline}</div>` : '<p class="small">Nobody played enough matches tonight for awards.</p>'}
      ${best || worst ? `<div class="grid two standouts">
        <div><h3>🌟 Standout performances</h3>${best || '<div class="muted small">Nobody hit 60 tonight.</div>'}</div>
        <div><h3>🫠 Ones to forget</h3>${worst || '<div class="muted small">Nobody dipped under 40. Respectable.</div>'}</div>
      </div>` : ""}
      ${surprise}
      ${s.records.length ? `<h3>🏅 Records broken</h3>${s.records.slice(0, 4).map(brokenRecordRow).join("")}${s.records.length > 4 ? `<div class="muted small">+${s.records.length - 4} more personal bests</div>` : ""}` : ""}
      ${s.fun.length ? `<h3>🎭 Tonight's characters</h3><div class="award-grid compact">${s.fun.map(compactAward).join("")}</div>` : ""}
      <div class="share">
        <button id="copyShare">📋 Copy for the group chat</button>
        <span id="copyStatus" class="muted small" role="status"></span>
        <details><summary>Preview the message</summary><textarea id="shareText" readonly rows="12">${esc(s.share)}</textarea></details>
      </div>
      <details><summary>${rec.played} match${rec.played === 1 ? "" : "es"} in this session</summary>${matches}</details>
      <p class="small muted">A session is every match with less than ${md.gapHours} hours between them. Awards need ${s.minMatches}+ matches that night (${s.eligible} eligible); Shotgun Target needs two eligible players. Standouts are single-match Panda Scores of 60+ or under 40.</p>
    </div>`;
  }

  function formRow(p, metricKey) {
    return `<div class="form-row">
      <button class="name-link" data-player="${esc(p.id)}">${esc(p.name)}</button>
      <span class="muted small">${num(p.previous.value, 0)} → ${num(p.last.value, 0)}</span>
      ${trendChip(p.trend, p.change, 1, formUnit(metricKey))}
    </div>`;
  }

  function renderOverview() {
    const o = model.overview;
    const cov = o.coverage;
    const sync = o.sync || {};
    const bamboo = o.bamboo;
    const ch = o.clubhouse;

    const clubCards = Object.values(o.clubs).filter(c => c.played).map(c => `
      <div class="panel club">
        <h3>${esc(c.name)}</h3>
        <div class="record"><b>${c.wins}</b>W <b>${c.draws}</b>D <b>${c.losses}</b>L</div>
        <div class="muted">${c.goalsFor}–${c.goalsAgainst} goals · ${c.played} matches${c.playoffs ? " · " + c.playoffs + " playoff" : ""}</div>
        <div class="forms">${formChips(c.form)}</div>
      </div>`).join("") || empty("No official matches in this filter.", "Try All clubs or All recorded.", "🏟️");

    const pick = key => bamboo.week ? bamboo.awards.hall.concat(bamboo.awards.shame).find(a => a.key === key) : null;
    const weekWinner = (key, icon) => {
      const a = pick(key);
      return a && a.winner ? `<span>${icon} <button class="name-link" data-player="${esc(a.winner.id)}">${esc(a.winner.name)}</button> <span class="muted small">${esc(a.value)}</span></span>` : "";
    };

    const recent = o.recent.map(m => `
      <div class="match-row">
        <span class="form ${esc(m.result)}">${esc((m.result || "?")[0].toUpperCase())}</span>
        <span class="grow">${esc(prepared.clubs[m.clubId] || m.clubId)} <span class="muted">vs</span> ${esc(m.opponentName)}</span>
        <b>${m.goals}–${m.goalsAgainst}</b>
        <span class="muted small">${dateLabel(m.timestampUnix * 1000)}${m.matchType === "playoffMatch" ? " · Playoff" : ""}</span>
      </div>`).join("");

    $("overview").innerHTML = `
      ${matchdayPanel(M.matchday(prepared, state, new Date(), state.session))}

      ${bamboo.week ? `<div class="panel bamboo-strip">
        <span>🎋 <b>Weekly Bamboo</b> <span class="muted small">${dateLabel(bamboo.start)} – ${dateLabel(bamboo.end)} · ${bamboo.record.wins}W ${bamboo.record.draws}D ${bamboo.record.losses}L</span></span>
        ${weekWinner("pandaOfWeek", "🐼")}${weekWinner("shotgunTarget", "🎯")}
        <button class="link" data-goto="awards" data-goto-scope="week">Every weekly award →</button>
      </div>` : ""}

      <div class="grid two">
        <div class="panel"><h3>🔥 In form</h3><p class="small">Average Panda Score, last 5 matches vs the 5 before.</p>${ch.hot.map(p => formRow(p, "pandaScore")).join("") || '<div class="muted small">Nobody is on a clear upswing (needs +3 over 3+ matches in both windows).</div>'}</div>
        <div class="panel"><h3>🥶 Cold streak</h3><p class="small">Same comparison, biggest drops.</p>${ch.cold.map(p => formRow(p, "pandaScore")).join("") || '<div class="muted small">No clear slumps. Lovely.</div>'}</div>
      </div>

      <h2>Clubs</h2>
      <div class="grid">${clubCards}</div>

      <div class="panel">
        <h3>Recent matches</h3>
        ${recent || '<div class="muted">No matches in this filter.</div>'}
      </div>

      <div class="grid stats">
        <div class="panel"><div class="stat">${o.matches}</div><div class="muted">Official matches</div></div>
        <div class="panel"><div class="stat">${cov.appearances}</div><div class="muted">Player appearances</div></div>
        <div class="panel"><div class="stat">${num(cov.eventCoveragePct, 0)}%</div><div class="muted">Detailed event coverage</div></div>
        <div class="panel"><div class="stat small-stat">${dateLabel(sync.lastSync, true)}</div><div class="muted">Last successful sync</div></div>
      </div>

      <details class="panel">
        <summary><b>Data coverage and quality</b></summary>
        <p class="small">${cov.withEvents} of ${cov.appearances} appearances have complete event data. ${cov.eventsUnavailable} use EA's named totals only (goals, passes, tackles)${cov.incomplete ? `, including ${cov.incomplete} where EA cut the event log short` : ""}; event-based stats skip those matches rather than counting zero. ${cov.didNotPlay} zero-minute entries are excluded from every participation count.${o.duplicatesDropped ? " " + o.duplicatesDropped + " duplicate rows ignored." : ""} Stats marked <span class="badge exp">Experimental</span> use community event mappings and never feed the Panda Score or performance awards.</p>
        <div class="chips">${Object.entries(cov.groups).map(([g, n]) => `<span class="chip grp ${esc(g)}">${esc(S.GROUP_LABELS[g] || g)} · ${n}</span>`).join("")}</div>
      </details>`;
  }

  // ------------------------------------------------------------- rankings

  function scoreRow(t, rank) {
    return `
      <div class="rank-row">
        <div class="rank-number">${rank === null ? "–" : rank}</div>
        <div class="grow">
          <button class="name-link" data-player="${esc(t.id)}">${esc(t.name)}</button>
          <div class="chips">${groupChips(t.byGroup)}</div>
        </div>
        <div class="score-col">${bar(t.score)}<div class="muted small">${t.scoredAppearances} scored / ${t.appearances} played</div></div>
        <div class="value">${scoreButton(t.id, t.score)}</div>
      </div>`;
  }

  function metricValue(entry, rk) {
    const a = entry.aggregate;
    if (rk.unit === "%") return { main: num(entry.value) + "%", detail: `${a.numerator}/${a.denominator}` };
    if (rk.unit === "total") return { main: a.total === null ? "—" : String(Math.round(a.total)), detail: `${a.matchesWithData} matches` };
    if (rk.unit === "per 90") return { main: num(entry.value, 2), detail: `${a.total} total · ${num(a.perMatch, 2)}/match` };
    return { main: num(entry.value, 2), detail: `${a.total} total` };
  }

  function metricPanel(rk) {
    const r = rk.ranking;
    const all = r.ranked.concat(r.provisional);
    const max = Math.max(0.0001, ...all.map(e => Math.abs(e.value || 0)));
    const rows = r.ranked.map(e => {
      const v = metricValue(e, rk);
      return `<div class="rank-row compact">
        <div class="rank-number">${r.contextOnly ? "·" : e.rank}</div>
        <div class="grow"><button class="name-link rank-name" data-player="${esc(e.id)}">${esc(e.name)}</button> ${coverageChip(e.aggregate.matchesWithData, e.aggregate.appearances)}</div>
        <div class="score-col">${bar(Math.abs(e.value) / max * 100)}<div class="muted small">${esc(v.detail)}</div></div>
        <div class="value">${esc(v.main)}</div>
      </div>`;
    }).join("");
    const prov = r.provisional.length ? `
      <details><summary>${r.provisional.length} provisional (not ranked)</summary>
        ${r.provisional.map(e => `<div class="prov"><b>${esc(e.name)}</b> ${esc(metricValue(e, rk).main)} · <span class="muted">${esc(e.reasons.join(", "))}</span></div>`).join("")}
      </details>` : "";
    const direction = rk.direction === "context"
      ? "Context only: not better or worse on its own. Compare with positional peers."
      : rk.direction === "higher" ? "Higher is better." : "Lower is better.";
    return `
      <div class="panel">
        <h3>${esc(rk.label)} ${badge(rk.confidence)} <span class="unit">${esc(rk.unit)}</span></h3>
        <p class="small">${esc(rk.description)} ${esc(direction)}${rk.minAttempts ? " Needs " + rk.minAttempts + "+ attempts." : ""}</p>
        <details class="formula"><summary>Formula</summary><code>${esc(rk.formula)}</code></details>
        ${rows || '<div class="muted small">No qualified players yet. Players need 3 matches with this stat.</div>'}
        ${prov}
      </div>`;
  }

  function scoreExplainer() {
    const rows = Object.entries(S.ROLE_WEIGHTS).map(([g, w]) =>
      `<tr><th>${esc(S.GROUP_LABELS[g])}</th><td>${Object.entries(w).map(([k, v]) => esc(S.getMetric(k).label) + " ×" + v).join(", ")}</td></tr>`).join("");
    return `<details class="panel"><summary><b>How the Panda Score works</b></summary>
      <p class="small">Every match is scored against other appearances in the same position group (attacker, midfielder or defender as reported by EA for that match). Each component becomes a percentile (50 = typical), then a weighted average. A player's score is the average of their match scores, so switching positions never counts against them. EA match rating is not used. Tap any score to see its breakdown.</p>
      <table class="weights">${rows}</table></details>`;
  }

  function renderRankings() {
    const rk = model.rankings;
    const groupNote = state.group === "all" ? "" : ` Showing ${S.GROUP_LABELS[state.group].toLowerCase()} appearances only.`;
    const scored = rk.scores.qualified.map(t => scoreRow(t, t.rank)).join("");
    const provisional = rk.scores.provisional.map(t => scoreRow(t, null)).join("");
    const catButtons = rk.categories.map(c =>
      `<button data-category="${esc(c.key)}" class="${state.category === c.key ? "active" : ""}">${esc(c.label)}</button>`).join("");

    const tabs = subtabs([["scores", "🏆 Players"], ["rivalries", "🏟️ Club rivalries"]], state.rankTab, "rankTab");
    if (state.rankTab === "rivalries") {
      $("rankings").innerHTML = `<h2>🏆 Rankings</h2>${tabs}${rivalriesView()}`;
      return;
    }
    $("rankings").innerHTML = `
      <h2>🏆 Rankings</h2>${tabs}
      <h2>Panda Score standings</h2>
      <p>Position-adjusted overall performance.${esc(groupNote)} A player needs ${state.minMatches} scored matches before they are ranked. Tap a score to see why.</p>
      ${scoreExplainer()}
      <div class="panel">${scored || `<div class="muted">No player has ${state.minMatches} scored matches in this filter yet. Try a longer period.</div>`}</div>
      ${provisional ? `<details class="panel"><summary>${rk.scores.provisional.length} provisional players</summary>${provisional}</details>` : ""}
      <h2>Category leaderboards</h2>
      <div class="buttons scroll">${catButtons}</div>
      ${rk.categoryRankings(state.category).map(metricPanel).join("")}`;
  }

  function subtabs(tabs, current, key) {
    return `<div class="buttons subtabs" role="tablist">${tabs.map(([k, l]) =>
      `<button data-subtab="${esc(key)}:${esc(k)}" class="${current === k ? "active" : ""}" role="tab" aria-selected="${current === k}">${esc(l)}</button>`).join("")}</div>`;
  }

  function recordLine(r) {
    const n = r.played === undefined ? r.matches : r.played;
    return n ? `${r.wins}W ${r.draws}D ${r.losses}L · ${num(r.winRate, 0)}% wins` : "—";
  }

  function sampleLine(r, min) {
    if (!r.matches) return "never";
    return r.matches < min ? `only ${r.matches} match${r.matches === 1 ? "" : "es"}, too few to judge` : `${recordLine(r)} over ${r.matches}`;
  }

  function rivalriesView() {
    const rv = M.rivalries(prepared, state, new Date(), state.rivalWindow);
    const ranked = rv.clubs.filter(c => c.qualified);
    const leader = (valueOf, low) => {
      const list = ranked.filter(c => valueOf(c) !== null && valueOf(c) !== undefined);
      if (list.length < 2) return null;
      return list.slice().sort((a, b) => low ? valueOf(a) - valueOf(b) : valueOf(b) - valueOf(a))[0].id;
    };
    const leads = {
      winRate: leader(c => c.record.winRate),
      attack: leader(c => c.record.goalsForPerMatch),
      defence: leader(c => c.record.goalsAgainstPerMatch, true),
      passing: leader(c => c.output.passAccuracy)
    };
    const crown = (key, id) => leads[key] === id ? " 👑" : "";
    const card = c => {
      const o = c.output;
      return `<div class="panel club rival${c.qualified ? "" : " thin"}">
        <h3>${esc(c.name)}</h3>
        ${c.record.played ? `
          <div class="record"><b>${c.record.wins}</b>W <b>${c.record.draws}</b>D <b>${c.record.losses}</b>L</div>
          <div class="win-rate">${bar(c.record.winRate)}<span>${num(c.record.winRate, 0)}% wins${crown("winRate", c.id)}</span></div>
          <table class="weights compare">
            <tr><th>Scored</th><td>${num(c.record.goalsForPerMatch, 2)} per match${crown("attack", c.id)}</td></tr>
            <tr><th>Conceded</th><td>${num(c.record.goalsAgainstPerMatch, 2)} per match${crown("defence", c.id)}</td></tr>
            <tr><th>League</th><td>${recordLine(c.league)}</td></tr>
            <tr><th>Playoffs</th><td>${recordLine(c.playoff)}</td></tr>
            <tr><th>Passing</th><td>${num(o.passAccuracy, 1)}% · ${num(o.passesPerMatch, 0)} completed per match${crown("passing", c.id)}</td></tr>
            <tr><th>Attacking</th><td>${num(o.shotsPerMatch, 1)} shots per match</td></tr>
            <tr><th>Defending</th><td>${num(o.tacklesPerMatch, 1)} tackles won per match (${num(o.tackleSuccess, 0)}%)${o.interceptionsPerMatch === null ? "" : ` · ${num(o.interceptionsPerMatch, 1)} interceptions <span class="muted small">(${o.eventMatches} of ${o.matchesWithRows} matches with full logs)</span>`}</td></tr>
          </table>
          <div class="muted small">Recent form</div><div class="forms" style="margin-bottom:6px">${formChips(c.form)}</div>
          ${c.best ? `<div class="small">🥳 Best: ${esc(c.best.label)} <span class="muted">${esc(dateLabel(c.best.when))}</span></div>` : ""}
          ${c.worst ? `<div class="small">😬 Worst: ${esc(c.worst.label)} <span class="muted">${esc(dateLabel(c.worst.when))}</span></div>` : ""}
          ${c.qualified ? "" : `<div class="chip">Under ${rv.minMatches} matches: indicative only</div>`}`
        : '<div class="muted small">No official matches in this window.</div>'}
      </div>`;
    };
    const players = rv.players.map(p => `<div class="form-row">
      <button class="name-link" data-player="${esc(p.id)}">${esc(p.name)}</button>
      <span class="chips">${p.clubs.map(c => `<span class="chip">${esc(c.name)}: ${c.score === null ? "—" : num(c.score, 0)} <small>(${c.appearances} apps · ${num(c.winRate, 0)}% wins · ${num(c.goalInvolvementsPerMatch, 1)} G+A)</small></span>`).join("")}</span>
    </div>`).join("");
    const windowNote = rv.window
      ? `Trimmed to ${dateLabel(rv.window.from)} – ${dateLabel(rv.window.to)}, when every club with ${rv.minMatches}+ matches was playing, so no club is judged on an older era.`
      : rv.windowMode === "common" && rv.commonPossible ? "The clubs never overlapped in time, so this shows every match in the period." : "Every match in the selected period.";
    return `
      <p>Win rates, goals and team output for the three clubs over the same dates. Friendlies are always excluded; 👑 marks the leader among clubs with ${rv.minMatches}+ matches.</p>
      <div class="buttons">
        <button data-rival="common" class="${rv.windowMode === "common" ? "active" : ""}">📏 Same dates</button>
        <button data-rival="all" class="${rv.windowMode === "all" ? "active" : ""}">🗓️ Whole period</button>
      </div>
      <p class="small">${esc(windowNote)}</p>
      <div class="grid">${rv.clubs.map(card).join("")}</div>
      <div class="panel"><h3>🔀 Players across clubs</h3>
        <p class="small">Average match Panda Score per club (already adjusted for position), for players with ${rv.minMatches}+ matches at two or more clubs. Biggest gap first. Different team-mates and opponents play a part too.</p>
        ${players || '<div class="muted small">Nobody has enough matches at two clubs in this window.</div>'}
      </div>`;
  }

  // ------------------------------------------------------------ evolution

  function metricSelect(id, current) {
    const opt = (v, l) => `<option value="${esc(v)}" ${v === current ? "selected" : ""}>${esc(l)}</option>`;
    const groups = I.DISPLAY_CATEGORIES.map(c => `<optgroup label="${esc(c.label)}">${c.metrics.map(k => opt(k, S.getMetric(k).label)).join("")}</optgroup>`).join("");
    return `<select id="${id}"><optgroup label="Overall">${opt("pandaScore", "Panda Score")}</optgroup>${groups}</select>`;
  }

  function renderEvolution() {
    const e = model.evolution;
    const opt = (v, l, c) => `<option value="${esc(v)}" ${v === c ? "selected" : ""}>${esc(l)}</option>`;
    const metric = e.metric === "pandaScore" ? null : S.getMetric(e.metric);
    const unit = metric && metric.type === "ratio" ? " pp" : "";
    const shared = e.series.concat([{ points: e.squad }]);
    const peak = Math.max(0, ...finiteValues(shared));
    const scale = !metric || metric.type === "ratio" ? { min: 0, max: 100 } : { min: 0, max: Math.max(1, Math.ceil(peak)) };
    if (!metric) scale.reference = 50;
    const periodWord = e.period === "week" ? "Week-on-week" : "Month-on-month";
    const directionNote = e.direction === false ? " Lower is better for this stat, so a drop shows green." : e.direction === null ? " Context only: neither direction is good or bad." : "";

    const movers = (list, title) => `<div class="panel"><h3>${esc(title)}</h3>${list.length ? list.map(m =>
      `<div class="mover"><b>${esc(m.name)}</b>${trendChip(m.trend, m.change, 1, m.unit)}<span class="muted small">${esc(m.from.slice(5))} → ${esc(m.to.slice(5))} (${m.samples[0]} → ${m.samples[1]} matches)</span></div>`).join("")
      : `<div class="muted small">Needs two consecutive completed ${e.period}s with 3+ matches each.</div>`}</div>`;

    const formLookup = {};
    e.form.ready.concat(e.form.waiting).forEach(p => { formLookup[p.id] = p; });
    const active = e.series.filter(s => s.points.some(p => p.value !== null));
    const charts = state.evoMode === "squad"
      ? `<div class="panel">${lineChart(active, e.keys, e.complete, Object.assign({ label: e.metricLabel + " by player" }, scale))}${legend(active)}</div>`
      : `<div class="grid minis">${active.map(s => {
          const last = s.points.filter(p => p.value !== null).slice(-1)[0];
          const f = formLookup[s.id];
          return `<div class="panel mini"><div class="mini-head"><button class="name-link" data-player="${esc(s.id)}">${esc(s.name)}</button><span>${num(last ? last.value : null)} ${f && f.ready ? trendChip(f.trend, f.change, 1, formUnit(e.metric)) : ""}</span></div>
            ${lineChart([s], e.keys, e.complete, Object.assign({ width: 300, height: 90, pad: 10, axis: false, dot: 3, label: s.name }, scale))}
            <div class="muted small">${s.points.reduce((a, p) => a + (p.sample || 0), 0)} matches${f && !f.ready ? " · form: " + esc(f.needs) : ""}</div></div>`;
        }).join("")}</div>`;

    const formRows = e.form.ready.map(p => formRow(p, e.metric)).join("");

    $("evolution").innerHTML = `
      <h2>📈 Panda Evolution</h2>
      <p>Is everyone getting better? ${e.period === "week" ? "Monday–Sunday weeks" : "Calendar months"} in UK time. Hollow points are periods still in progress; dashed lines bridge periods without matches.${esc(directionNote)}</p>
      <div class="filters inline">
        <label>Stat${metricSelect("evoMetric", state.evolutionMetric)}</label>
        <label>Period<select id="evoPeriod">${opt("week", "Weekly", state.evolutionPeriod)}${opt("month", "Monthly", state.evolutionPeriod)}</select></label>
        <label>Chart<select id="evoMode">${opt("mini", "One chart per player", state.evoMode)}${opt("squad", "Squad comparison", state.evoMode)}</select></label>
      </div>
      <div class="panel"><h3>🔥 Form: last 5 vs previous 5 · ${esc(e.metricLabel)}</h3>
        <p class="small">Each player's last five matches with this stat against the five before.${e.unit === "total" ? " Counts are compared per match so different window sizes stay fair." : ""}</p>
        ${formRows || '<div class="muted small">Nobody has 3+ matches in both windows yet.</div>'}
        ${e.form.waiting.length ? `<details><summary>${e.form.waiting.length} players without enough matches</summary>${e.form.waiting.map(p => `<div class="prov"><b>${esc(p.name)}</b> <span class="muted">${esc(p.needs || "Not enough data")}</span></div>`).join("")}</details>` : ""}
      </div>
      <div class="grid two">${movers(e.improvers, "📈 " + periodWord + " improvers")}${movers(e.decliners, "📉 " + periodWord + " declines")}</div>
      <div class="panel"><h3>Squad ${esc(e.metricLabel)}</h3>
        ${lineChart([{ name: "Squad", points: e.squad, color: "#ffd76a" }], e.keys, e.complete, Object.assign({ label: "Squad trend" }, scale))}
        <div class="muted small">${!metric ? "Dotted line = 50, a typical performance. " : ""}${e.squad.map(p => esc(p.period.slice(5)) + ": " + (p.sample || 0)).join(" · ")} matches</div>
      </div>
      ${active.length ? charts : empty("No matches in this filter.", "Pick a longer period or another club.", "📉")}`;

    $("evoPeriod").onchange = ev => { state.evolutionPeriod = ev.target.value; render(); };
    $("evoMetric").onchange = ev => { state.evolutionMetric = ev.target.value; render(); };
    $("evoMode").onchange = ev => { state.evoMode = ev.target.value; render(); };
  }

  // ------------------------------------------------------------------ lab

  function labMetric(m) {
    let main;
    let detail;
    if (m.type === "ratio") {
      main = m.rate === null ? "—" : num(m.rate) + "%";
      detail = m.denominator ? `${m.numerator} of ${m.denominator}` : "No attempts";
    } else if (m.confidence === "experimental" && !m.coverage.withData) {
      main = "—";
      detail = "No event log on these matches, so this count was not recorded.";
    } else if (m.display === "total") {
      main = m.total === null ? "—" : String(Math.round(m.total));
      detail = "Total recorded in this filter.";
    } else {
      main = m.per90 !== null ? num(m.per90, 2) : num(m.perMatch, 2);
      detail = `${m.total === null ? "—" : m.total} total · ${num(m.perMatch, 2)}/match${m.per90 !== null ? " · per 90 shown" : ""}`;
    }
    const peer = m.display === "total" || m.peer === null ? "" : `<div class="peer">Typical for your positions: ${m.type === "ratio" ? num(m.peer) + "%" : num(m.peer, 2)}</div>`;
    return `<div class="metric-card ${m.status === "provisional" ? "provisional" : ""}">
      <div class="metric-label">${esc(m.label)} ${badge(m.confidence)}</div>
      <div class="metric-value">${esc(main)}</div>
      <div class="metric-detail">${esc(m.description)}</div>
      <div class="metric-detail">${esc(detail)}</div>
      ${peer}
      <div class="metric-detail">${coverageChip(m.coverage.withData, m.coverage.appearances)}${m.status === "provisional" ? ' <span class="chip">Provisional</span>' : ""}</div>
    </div>`;
  }

  function periodLine(label, c) {
    if (!c || !c.ready) return `<div class="form-row"><span>${esc(label)}</span><span class="muted small">${esc((c && c.needs) || "Not enough data")}</span></div>`;
    return `<div class="form-row"><span>${esc(label)}</span>
      <span class="muted small">${num(c.previous.value, 0)} (${c.previous.sample}) → ${num(c.current.value, 0)} (${c.current.sample})${c.current.inProgress ? " · in progress" : ""}</span>
      ${trendChip(c.trend, c.change, 1)}</div>`;
  }

  function formPanel(f) {
    const l5 = f.lastFive;
    return `<div class="panel"><h3>🔥 Form</h3>
      <div class="muted small">Last five match scores (oldest → newest)</div>
      ${recentDots(f.recent)}
      <div class="form-list">
        ${l5.ready ? `<div class="form-row"><span>Last 5 vs previous 5</span><span class="muted small">${num(l5.previous.value, 0)} → ${num(l5.last.value, 0)}</span>${trendChip(l5.trend, l5.change, 1)}</div>`
          : `<div class="form-row"><span>Last 5 vs previous 5</span><span class="muted small">${esc(l5.needs)}</span></div>`}
        ${periodLine("Week on week", f.week)}
        ${periodLine("Month on month", f.month)}
      </div>
      <p class="small">Average Panda Score per window; matches counted in brackets. ▲/▼ needs a change of 3+ points.</p>
    </div>`;
  }

  function componentRow(c) {
    const w = Math.min(50, Math.abs(c.impact) * 5);
    const value = c.mine === null || c.mine === undefined ? "—" : c.unit === "%" ? num(c.mine) + "%" : num(c.mine, 2) + " " + c.unit;
    const typical = c.typical === null || c.typical === undefined ? "—" : c.unit === "%" ? num(c.typical) + "%" : num(c.typical, 2) + " " + c.unit;
    return `<div class="component-row">
      <div class="component-label"><b>${esc(c.label)}</b><span class="muted small">weight ${esc(Object.entries(c.weights).map(([g, v]) => g + " ×" + v).join(", "))} · ${Math.round(c.percentile)}th pct · ${c.matches} matches</span></div>
      <div class="impact"><div class="impact-bar ${c.impact >= 0 ? "pos" : "neg"}" style="width:${w.toFixed(1)}%;${c.impact >= 0 ? "left:50%" : "right:50%"}"></div></div>
      <div class="component-value"><b>${signed(c.impact, 1)}</b><span class="muted small">you ${esc(value)} · typical ${esc(typical)}</span></div>
    </div>`;
  }

  function neighbourLine(n, me) {
    if (!n) return "";
    const ahead = n.gap >= 0;
    const reasons = n.reasons.map(r => esc(r.label) + " (" + signed(r.diff, 1) + ")").join(", ");
    return `<div class="note">${ahead ? "Ahead of" : "Behind"} <b>${esc(n.name)}</b> (${num(n.score, 1)}) by ${num(Math.abs(n.gap), 1)} points${reasons ? `, mostly from ${reasons}` : ""}.${n.relation === "above" ? " " + esc(me) + " is ranked just below them." : ""}</div>`;
  }

  function explainPanel(ex) {
    if (!ex) return `<div class="panel" id="explain"><h3>🧮 Explain my Panda Score</h3><div class="muted small">No scored matches in this filter.</div></div>`;
    const top = ex.strongest.map(c => esc(c.label)).join(", ") || "none";
    const low = ex.weakest.map(c => esc(c.label)).join(", ") || "none";
    return `<div class="panel" id="explain"><h3>🧮 Explain my Panda Score</h3>
      <p class="small">Start at 50 (a typical match for your position). Each component adds or removes points depending on how you compared with ${esc(S.GROUP_LABELS[ex.mainGroup].toLowerCase())}s and similar roles in the same matches. The points below add up exactly to <b>${num(ex.score, 1)}</b>. Values are for your ${esc(S.GROUP_LABELS[ex.mainGroup].toLowerCase())} matches.</p>
      <div class="explain-summary">
        <span class="chip good">💪 Lifting it: ${top}</span>
        <span class="chip bad">🛠️ Holding it back: ${low}</span>
        ${ex.rank ? `<span class="chip">#${ex.rank} of ${ex.of} ranked</span>` : '<span class="chip">Not ranked yet</span>'}
        ${ex.groupRank ? `<span class="chip">#${ex.groupRank} of ${ex.groupOf} mainly ${esc(S.GROUP_LABELS[ex.mainGroup].toLowerCase())}s</span>` : ""}
      </div>
      <div class="components">${ex.components.map(componentRow).join("")}</div>
      ${neighbourLine(ex.above, ex.name)}${neighbourLine(ex.below, ex.name)}
      ${ex.components.some(c => c.fallback) ? '<p class="small">Some components compare with every appearance because fewer than 10 matches exist for that position.</p>' : ""}
    </div>`;
  }

  function styleItem(i) {
    let main = "—";
    let detail = "";
    let peer = "";
    if (i.type === "severity") {
      if (!i.counts) return `<div class="metric-card provisional"><div class="metric-label">${esc(i.label)}</div><div class="metric-detail">${esc(i.needs)}</div></div>`;
      return `<div class="metric-card"><div class="metric-label">${esc(i.label)}</div>
        <div class="severity">${i.counts.map((n, k) => `<span title="Severity ${k + 1}: ${n} flags"><i style="height:${Math.max(4, n / Math.max(...i.counts) * 40).toFixed(0)}px"></i>${k + 1}</span>`).join("")}</div>
        <div class="metric-detail">${i.total} graded flags in ${i.matches} matches, mildest (1) to worst (5).</div></div>`;
    }
    if (i.type === "creative") {
      main = i.per90 !== null ? num(i.per90, 2) + " /90" : num(i.perMatch, 2) + " /match";
      detail = i.matches ? `${i.total} in ${i.matches} matches · ${num(i.perMatch, 2)}/match` : "No matches with a complete event log.";
    } else if (i.type === "count") {
      if (i.value !== null) {
        main = num(i.value, 2) + " " + i.unit;
        detail = `${i.total} total · ${num(i.perMatch, 2)}/match`;
        if (i.expected !== null && i.expected !== undefined) peer = `Typical for your positions: ${num(i.expected, 2)} ${i.unit}`;
      } else detail = i.needs;
    } else if (i.value !== null) {
      main = num(i.value, 1) + i.unit;
      detail = `${i.numerator} of ${i.denominator} ${i.denLabel} · ${i.matches} matches`;
      if (i.expected !== null && i.expected !== undefined) peer = `Typical for your positions: ${num(i.expected, 1)}${i.unit}`;
    } else detail = i.needs;
    return `<div class="metric-card ${i.value === null ? "provisional" : ""}">
      <div class="metric-label">${esc(i.label)} ${i.confidence ? badge(i.confidence) : ""}</div>
      <div class="metric-value">${esc(main)}</div>
      ${i.description ? `<div class="metric-detail">${esc(i.description)}</div>` : ""}
      <div class="metric-detail">${esc(detail)}</div>
      ${peer ? `<div class="peer">${esc(peer)}</div>` : ""}
    </div>`;
  }

  function stylePanel(sections) {
    return `<details class="panel" id="style"><summary><b>🎨 Playing style</b> <span class="muted small">how you play, not how well</span></summary>
      <p class="small">Built from existing EA counters only. Shares divide counters from the same source on matches with a complete event log, and "typical" uses the same mix of positions you actually played. Overlapping counters are never added together.</p>
      ${sections.map(sec => `<h3>${esc(sec.label)}</h3><div class="metric-grid">${sec.items.map(styleItem).join("")}</div>`).join("")}
    </details>`;
  }

  function personalBestsPanel(pb) {
    const rows = pb.singleMatch.filter(r => r.value !== null).map(r => `<div class="form-row">
      <span>${esc(r.label)}</span>
      <span><b>${esc(r.display)}</b> <span class="muted small">${esc(dateLabel(r.when))} · ${esc(r.club)} ${esc(r.score || "")} vs ${esc(r.opponent || "?")}${r.detail ? " · " + esc(r.detail) : ""}</span></span>
    </div>`).join("");
    const streaks = pb.streaks.filter(x => x.run).map(x => `<span class="chip ${x.run.current ? "good" : ""}" title="${esc(dateLabel(x.run.from))} – ${esc(dateLabel(x.run.to))}">${esc(x.short)}: ${x.run.length}${x.run.current ? " · live" : ""}</span>`).join("");
    return `<div class="panel"><h3>🏅 Personal bests</h3>
      ${rows || '<div class="muted small">No personal bests recorded yet.</div>'}
      ${streaks ? `<div class="chips">${streaks}</div>` : ""}
    </div>`;
  }

  function renderLab() {
    const l = model.lab;
    if (!l) {
      $("lab").innerHTML = empty("No player data for these filters.", "Pick All clubs or a longer period.", "🔬");
      return;
    }
    state.player = l.id;
    const now = new Date();
    const playerRows = S.filterRows(prepared.rows, I.filtersFor(state, now)).filter(r => String(r.playerId) === l.id);
    const sc = l.score;
    const options = l.players.map(p => `<option value="${esc(p.id)}" ${p.id === l.id ? "selected" : ""}>${esc(p.name)}</option>`).join("");
    const list = (items, cls) => items.length ? items.map(x => `<span class="chip ${cls}">${esc(x.label)} · ${num(x.percentile, 0)}th pct</span>`).join("") : '<span class="muted">Not enough data</span>';
    const p = l.passing;
    const dna = p.directions.map(d => `
      <div class="direction-row">
        <div class="direction-label"><b>${esc(d.direction)}</b><span>${d.attempts} recorded attempts · ~${d.accuracy === null ? "—" : num(d.accuracy) + "% completed"} <span class="muted">(recorded ${d.recordedAccuracy === null ? "—" : num(d.recordedAccuracy) + "%"})</span> · ${num(d.share, 0)}% of passes</span></div>
        ${bar(d.share)}
      </div>`).join("");
    const tips = l.tips.length ? l.tips.map(t => `<div class="note"><b>${esc(t.title)}</b><br>${esc(t.tip)}<div class="muted small">${esc(t.evidence)}</div></div>`).join("")
      : '<div class="note">No clear weaknesses against positional peers in this filter. Keep it up.</div>';

    $("lab").innerHTML = `
      <h2>🔬 Panda Lab</h2>
      <div class="panel"><label>Player<select id="labPlayer">${options}</select></label></div>
      <div class="profile">
        <div class="profile-top">
          <div>${scoreButton(l.id, sc.score, "profile-rating")}<div class="muted">Panda Score${sc.status === "provisional" ? " · provisional" : ""} · tap to explain</div></div>
          <div class="right"><div class="muted">EA rating (reference)</div><b>${num(l.rating.mean, 2)}</b></div>
        </div>
        <h2>🐼 ${esc(l.name)}</h2>
        <div class="chips">${groupChips(sc.byGroup)}</div>
        ${l.badges.length ? `<div class="chips">${badgeChips(l.badges)}</div>` : ""}
        <p class="small">${l.coverage.appearances} appearances · ${l.coverage.withEvents} with full event data${l.coverage.incomplete ? " · " + l.coverage.incomplete + " with a cut-short event log" : ""}${l.coverage.didNotPlay ? " · " + l.coverage.didNotPlay + " zero-minute entries excluded" : ""}</p>
      </div>
      <div class="grid two">
        <div class="panel"><h3>💪 Strengths vs positional peers</h3><div class="chips">${list(sc.strengths, "good")}</div></div>
        <div class="panel"><h3>🛠️ To work on</h3><div class="chips">${list(sc.weaknesses, "bad")}</div></div>
      </div>
      ${formPanel(l.form)}
      ${explainPanel(l.explanation)}
      <div class="panel"><h3>🎓 Personal coaching</h3>${tips}</div>
      ${personalBestsPanel(M.personalRecords(prepared, state, now, l.id))}
      ${stylePanel(M.playingStyle(prepared, playerRows))}
      <div class="panel"><h3>🧬 Passing DNA <span class="badge med">Estimate</span></h3><p class="small">Share and estimated completion by direction over ${p.matches} matches with full event data. EA records the direction of almost every completed pass but not of every failed one, so ${num(p.unrecordedFailed, 0)} failed passes without a direction are shared across directions in proportion to the recorded failures. The raw recorded rate, which reads high, is in brackets.</p>${p.matches ? dna : '<div class="muted small">No matches with full event data.</div>'}</div>
      ${l.categories.map(c => `<div class="panel"><h3>${esc(c.label)}</h3>${c.note ? `<p class="small">${esc(c.note)}</p>` : ""}<div class="metric-grid">${c.metrics.map(labMetric).join("")}</div></div>`).join("")}`;

    $("labPlayer").onchange = ev => { state.player = ev.target.value; render(); };
  }

  // ---------------------------------------------------------------- squad

  function keyStat(c, good) {
    const value = c.mine === null || c.mine === undefined ? "—" : c.unit === "%" ? num(c.mine) + "%" : num(c.mine, 2) + c.unit;
    return `<div class="key-stat ${good ? "good" : "bad"}">${good ? "▲" : "▼"} ${esc(c.label)} <span class="muted">${esc(value)} · ${Math.round(c.percentile)}th pct</span></div>`;
  }

  function archetypeLabel(a) {
    if (!a) return "—";
    return a.name ? `${esc(a.name)} <span class="muted">(#${esc(a.id)})</span>` : `#${esc(a.id)}`;
  }

  function advisorPanel(adv) {
    const stat = (u, key) => {
      const x = u.stats.find(st => st.key === key);
      return x && x.value !== null ? num(x.value, x.unit === "%" ? 0 : 2) + x.unit : "—";
    };
    const usage = adv.usage.length ? `<div class="table-wrap"><table class="weights arch"><tr><th>Archetype</th><th>Apps</th><th>Panda Score by role</th><th>G /m</th><th>A /m</th><th>Pass</th><th>Int /m</th><th>Lost /m</th></tr>${adv.usage.map(u =>
      `<tr><td>${archetypeLabel(u)}${u.proven ? ' <span class="chip good">Proven</span>' : ""}</td><td>${u.appearances}</td>
        <td>${u.scoreByGroup.map(g => `${esc(g.group)} ${num(g.average, 0)} <span class="muted small">(${g.matches})</span>`).join("<br>") || "—"}</td>
        <td>${stat(u, "goals")}</td><td>${stat(u, "assists")}</td><td>${stat(u, "passAccuracy")}</td><td>${stat(u, "interceptions")}</td><td>${stat(u, "possessionLost")}</td></tr>`).join("")}</table></div>`
      : '<div class="muted small">No archetype recorded yet.</div>';
    const observed = [
      adv.mostUsed ? `<span class="chip">Most used: ${archetypeLabel(adv.mostUsed)} · ${adv.mostUsed.appearances} apps</span>` : "",
      adv.bestPerforming ? `<span class="chip good">Best observed: ${archetypeLabel(adv.bestPerforming)} · ${num(adv.bestPerforming.average, 0)} as ${esc(S.GROUP_LABELS[adv.bestPerforming.group].toLowerCase())} (${adv.bestPerforming.matches})</span>` : ""
    ].join("");
    const change = adv.change ? (adv.change.ready
      ? `<div class="note">Switched ${archetypeLabel(adv.change.from)} → ${archetypeLabel(adv.change.to)} on ${esc(dateLabel(adv.change.when))}: ${num(adv.change.before.average, 0)} avg over ${adv.change.before.matches} matches before, ${num(adv.change.after.average, 0)} over ${adv.change.after.matches} after (${signed(adv.change.change, 1)}).</div>`
      : `<div class="muted small">Last switch ${archetypeLabel(adv.change.from)} → ${archetypeLabel(adv.change.to)}: ${esc(adv.change.needs)}.</div>`) : "";
    const recs = adv.status === "ok"
      ? adv.recommendations.map(r => `<div class="rec">
          <div class="rec-head"><span class="muted small">${esc(r.role)}</span><span class="chip ${r.basis === "Proven" ? "good" : ""}">${esc(r.basis)}</span></div>
          <div class="rec-name">${archetypeLabel(r)} <span class="muted small">· ${esc(S.GROUP_LABELS[r.group])} · ${esc(r.focus)}</span></div>
          <div class="small">${esc(r.why)}</div>
          ${r.evidence.length ? `<ul class="award-stats">${r.evidence.map(e => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
        </div>`).join("")
      : `<div class="muted small">${esc(adv.message)} (has ${adv.have}).</div>`;
    return `<details class="advisor"><summary>🧭 Archetype & Build Advisor${adv.status === "ok" ? ` · ${esc(adv.confidence)} confidence` : ""}</summary>
      ${adv.status === "ok" ? `<p class="small">Based on ${adv.scoredInMain} scored ${esc(S.GROUP_LABELS[adv.mainGroup].toLowerCase())} matches, compared with other ${esc(S.GROUP_LABELS[adv.mainGroup].toLowerCase())}s. Confidence: Low under ${I.ADVISOR.medium}, Medium ${I.ADVISOR.medium}–${I.ADVISOR.high - 1}, High ${I.ADVISOR.high}+. "Proven" means ${I.ADVISOR.proven}+ scored matches with that archetype; "Predicted" is a style match from your stats.</p>` : ""}
      ${recs}
      <div class="muted small">Observed: archetypes used (per match; Panda Score only compared within a role)</div>${observed ? `<div class="chips">${observed}</div>` : ""}${usage}
      ${change}
      <p class="small muted">${esc(adv.note)}</p>
    </details>`;
  }

  function renderSquad() {
    const cards = model.squad.map(p => `
      <div class="card">
        <div class="card-top">${scoreButton(p.id, p.score, "card-score")}<div class="card-pos" title="Strongest position group">${p.bestGroup ? esc(p.bestGroup.group) : "—"}</div></div>
        <button class="name-link card-name" data-player="${esc(p.id)}">${esc(p.name)}</button>
        ${p.badges.length ? `<div class="chips">${badgeChips(p.badges)}</div>` : ""}
        <div class="card-stats">
          <span><b>${p.appearances}</b>Apps</span><span><b>${p.goals === null ? "—" : p.goals}</b>Goals</span>
          <span><b>${p.assists === null ? "—" : p.assists}</b>Assists</span><span><b>${num(p.rating, 1)}</b>EA avg</span>
        </div>
        <div class="card-form"><span class="muted small">Recent form</span>${recentDots(p.recent)}${p.form.ready ? trendChip(p.form.trend, p.form.change, 1) : ""}</div>
        <div class="finder">
          <div class="muted small">Position groups${p.bestGroup ? " · strongest: " + esc(p.bestGroup.label) : ""}</div>
          ${p.groups.map(g => `<div class="finder-row"><span>${esc(g.label)}</span>${bar(g.score)}<b>${num(g.score, 0)}</b><span class="muted small">${g.appearances} apps${g.tentative ? " · tentative" : ""}</span></div>`).join("") || '<div class="muted small">No scored matches</div>'}
        </div>
        ${p.positives.length || p.negatives.length ? `<div class="key-stats">${p.positives.map(c => keyStat(c, true)).join("")}${p.negatives.map(c => keyStat(c, false)).join("")}</div>` : ""}
        ${advisorPanel(p.advisor)}
      </div>`).join("");
    const tabs = subtabs([["cards", "🃏 Cards"], ["chemistry", "🤝 Chemistry"], ["archetypes", "🧩 Archetypes"]], state.squadTab, "squadTab");
    if (state.squadTab !== "cards") {
      $("squad").innerHTML = `<h2>🃏 Squad & Builds</h2>${tabs}${state.squadTab === "chemistry" ? chemistryView() : archetypesView()}`;
      return;
    }
    $("squad").innerHTML = `
      <h2>🃏 Squad & Builds</h2>${tabs}
      <p>Cards use match performance. EA reports only the position group (attacker, midfielder, defender) for each match, so comparisons are by group, not exact position. Fewer than 5 matches in a group is tentative. Build attributes, PlayStyles and portraits aren't available from EA.</p>
      <div class="grid cards">${cards || empty("No players for these filters.", "Pick All clubs or a longer period.", "🃏")}</div>`;
  }

  function nameList(players) {
    return players.map(x => `<button class="name-link" data-player="${esc(x.id)}">${esc(x.name)}</button>`).join(" & ");
  }

  function partnershipCard(a) {
    return `<div class="award persona">
      <div class="award-title">${esc(a.title)}</div>
      <div class="award-player">${a.winner ? nameList(a.players) : "—"}</div>
      <div class="award-number">${a.value ? esc(a.value) : ""}</div>
      <div class="award-description">${esc(a.description)}</div>
      ${a.winner ? statLines(a.stats) : '<div class="muted small">No partnership clears the bar yet.</div>'}
      ${a.sample ? `<div class="award-footer"><span class="muted">${esc(a.sample)}</span></div>` : ""}
    </div>`;
  }

  function shortName(name) {
    const text = String(name || "");
    return text.length > 9 ? text.slice(0, 8) + "…" : text;
  }

  function pairRow(p, value) {
    return `<div class="form-row"><span>${nameList(p.players)}</span>
      <span class="muted small">${p.wins}W ${p.draws}D ${p.losses}L · ${num(p.goalsForPerMatch, 1)}–${num(p.goalsAgainstPerMatch, 1)} per match · ${p.matches} together</span>
      <b>${esc(value)}</b></div>`;
  }

  function chemistryView() {
    const ch = M.chemistry(prepared, state, new Date());
    const t = ch.thresholds;
    const mp = ch.matrix.players;
    const color = rate => `hsl(${Math.round(rate * 1.2)}, 55%, ${28 + Math.round(Math.abs(rate - 50) / 10)}%)`;
    const matrix = mp.length >= 2 ? `<div class="matrix-wrap"><table class="matrix">
      <tr><th></th>${mp.map(p => `<th scope="col" title="${esc(p.name)}">${esc(shortName(p.name))}</th>`).join("")}</tr>
      ${mp.map((a, i) => `<tr><th scope="row"><button class="name-link" data-player="${esc(a.id)}">${esc(shortName(a.name))}</button></th>${ch.matrix.cells[i].map((c, j) => {
        if (!c) return '<td class="self"></td>';
        const label = `${a.name} + ${mp[j].name}: ${c.shared} matches together${c.winRate === null ? "" : ", " + num(c.winRate, 0) + "% wins"}`;
        return `<td><button class="cell${c.qualified ? "" : " thin"}${state.pair === c.key ? " picked" : ""}" data-pair="${esc(c.key)}" title="${esc(label)}" aria-label="${esc(label)}" ${c.qualified ? `style="background:${color(c.winRate)}"` : ""}>${c.qualified ? num(c.winRate, 0) + "%" : "·"}<small>${c.shared}</small></button></td>`;
      }).join("")}</tr>`).join("")}
    </table></div>` : '<div class="muted small">Needs at least two players with ' + t.minShared + '+ matches in this filter.</div>';

    const picked = state.pair ? ch.pairs.find(p => p.key === state.pair) : null;
    const pairDetail = picked ? `<div class="note"><b>${nameList(picked.players)}</b> · ${picked.matches} matches together${picked.qualified ? "" : ` (under ${t.minShared}: indicative only)`}<br>
      ${picked.wins}W ${picked.draws}D ${picked.losses}L (${num(picked.winRate, 0)}% wins) · ${num(picked.goalsForPerMatch, 2)} scored and ${num(picked.goalsAgainstPerMatch, 2)} conceded per match · ${num(picked.involvementsPerMatch, 2)} combined goals + assists per match<br>
      <span class="muted small">${esc(picked.players[0].name)} without ${esc(picked.players[1].name)}: ${sampleLine(picked.aWithout, t.minWithout)} · ${esc(picked.players[1].name)} without ${esc(picked.players[0].name)}: ${sampleLine(picked.bWithout, t.minWithout)}</span></div>` : "";

    const q = ch.qualifiedPairs;
    const best = q.slice(0, 5).map(p => pairRow(p, num(p.winRate, 0) + "%")).join("");
    const worst = q.length > 5 ? q.slice(-3).reverse().map(p => pairRow(p, num(p.winRate, 0) + "%")).join("") : "";
    const attack = ch.attacking.map(p => pairRow(p, num(p.involvementsPerMatch, 2) + " G+A")).join("");
    const ww = ch.withWithout.filter(x => x.ready).map(x => `<div class="form-row"><button class="name-link" data-player="${esc(x.id)}">${esc(x.name)}</button>
      <span class="muted small">with: ${recordLine(x.with)} over ${x.with.matches} · without: ${recordLine(x.without)} over ${x.without.matches}</span>
      ${trendChip({ direction: x.diff > 0 ? "up" : x.diff < 0 ? "down" : "steady", good: x.diff > 0 ? true : x.diff < 0 ? false : null }, x.diff, 0, " pts")}</div>`).join("");
    const lineups = ch.lineups.map(l => `<div class="form-row"><span>${nameList(l.players)}</span><span class="muted small">${l.wins}W ${l.draws}D ${l.losses}L · ${l.matches} matches</span><b>${num(l.winRate, 0)}%</b></div>`).join("");
    const combos = ch.combos.map(c => `<div class="form-row"><span>${c.players.map(x => `<button class="name-link" data-player="${esc(x.id)}">${esc(x.name)}</button> <span class="chip grp ${esc(x.group)}">${esc(x.group)}</span>`).join(" + ")}</span><span class="muted small">${c.matches} matches</span><b>${num(c.winRate, 0)}%</b></div>`).join("");

    return `
      <p>Who wins together? Built from shared match ids: two players count as a partnership in every match they both played for the same club. Squad win rate in this filter: <b>${num(ch.overall.winRate, 0)}%</b> over ${ch.overall.matches} matches.</p>
      <div class="award-grid">${ch.awards.map(partnershipCard).join("")}</div>
      <div class="panel"><h3>🧪 Chemistry matrix</h3>
        <p class="small">Win rate when both played; the small number is matches together. Pairs under ${t.minShared} shared matches are greyed out. Tap a cell for the details.</p>
        ${matrix}${pairDetail}
      </div>
      <div class="grid two">
        <div class="panel"><h3>🤜🤛 Best partnerships</h3>${best || `<div class="muted small">No pair has ${t.minShared}+ matches together yet.</div>`}</div>
        <div class="panel"><h3>💔 Struggling partnerships</h3>${worst || '<div class="muted small">Not enough pairs to name the worst yet.</div>'}</div>
      </div>
      <div class="grid two">
        <div class="panel"><h3>⚡ Attacking partnerships</h3><p class="small">Combined goals + assists per match together. EA does not say who assisted whom.</p>${attack || '<div class="muted small">—</div>'}</div>
        <div class="panel"><h3>⚖️ With and without</h3><p class="small">Club results in matches each player played against matches the same clubs played without them (${t.minShared}+ with, ${t.minWithout}+ without).</p>${ww || '<div class="muted small">Nobody has enough matches both ways yet.</div>'}</div>
      </div>
      <div class="grid two">
        <div class="panel"><h3>🌈 Most successful lineups</h3><p class="small">Exact groups of ${t.minLineupSize}+ squad players, ${t.minLineup}+ matches.</p>${lineups || '<div class="muted small">No lineup has repeated enough yet.</div>'}</div>
        <div class="panel"><h3>🧭 Positional pairings</h3><p class="small">Pairs in specific position groups, ${t.minCombo}+ matches.</p>${combos || '<div class="muted small">No positional pairing has repeated enough yet.</div>'}</div>
      </div>
      <p class="small muted">${esc(ch.note)}</p>`;
  }

  function archetypesView() {
    const sa = M.squadArchetypes(prepared, state, new Date());
    const rows = sa.popularity.map(u => `<tr>
      <td>${archetypeLabel(u)}</td><td>${u.appearances} <span class="muted small">(${num(u.share, 0)}%)</span></td>
      <td>${u.players.map(x => `<button class="name-link small" data-player="${esc(x.id)}">${esc(x.name)}</button> <span class="muted small">${x.appearances}</span>`).join(", ")}</td>
      <td>${u.scoreByGroup.map(g => `${esc(g.group)} ${num(g.average, 0)} <span class="muted small">(${g.matches})</span>`).join("<br>") || "—"}</td></tr>`).join("");
    const gaps = sa.gaps.map(g => `<div class="note"><b>${esc(S.GROUP_LABELS[g.group])}s</b> <span class="muted small">· ${g.appearances} appearances</span><br>
      Used: ${g.used.map(u => `${archetypeLabel(u)} <span class="muted small">${u.appearances}</span>`).join(", ") || "—"}<br>
      ${g.untried.length ? `Never tried: ${g.untried.map(u => `${archetypeLabel(u)} <span class="muted small">(${esc(u.focus)})</span>`).join(", ")}` : "Every archetype for this role has been tried."}
      ${g.reliance ? `<br>⚠️ ${num(g.reliance.share, 0)}% of ${esc(S.GROUP_LABELS[g.group].toLowerCase())} appearances use ${archetypeLabel(g.reliance)}: one injury from a crisis.` : ""}</div>`).join("");
    return `
      <p>Observed archetype usage across the squad. Each player's own breakdown and build recommendations are on their card under 🧭 Archetype & Build Advisor.</p>
      <div class="panel"><h3>📊 Popularity</h3><div class="table-wrap"><table class="weights arch"><tr><th>Archetype</th><th>Apps</th><th>Who</th><th>Panda Score by role</th></tr>${rows}</table></div>
        ${rows ? "" : '<div class="muted small">No archetypes recorded in this filter.</div>'}</div>
      <div class="panel"><h3>🕳️ Playing-style gaps</h3><p class="small">For each role the squad plays a lot (15%+ of appearances): which archetypes are used, which nobody has tried, and any over-reliance. "Never tried" is observed from match data; whether a player owns or could build one is not in EA's data.</p>${gaps || '<div class="muted small">Not enough appearances to judge.</div>'}</div>
      <p class="small muted">${esc(sa.note)}</p>`;
  }

  // --------------------------------------------------------------- awards

  function filterLabel() {
    const club = state.club === "all" ? "All clubs" : prepared.clubs[state.club] || state.club;
    const period = (I.PERIODS.find(p => p.key === state.period) || I.PERIODS[0]).label;
    const group = state.group === "all" ? "All positions" : S.GROUP_LABELS[state.group] + "s";
    return [club, period, group].join(" · ");
  }

  function recordsView() {
    const r = M.records(prepared, state, new Date());
    const card = x => `<div class="record-card">
      <div class="muted small">${esc(x.label)}</div>
      <div class="record-value">${x.value === null ? "—" : esc(x.display)}</div>
      ${x.value === null ? '<div class="muted small">No holder yet</div>' : `
        <div><button class="name-link" data-player="${esc(x.id)}">${esc(x.name)}</button> <span class="chip grp ${esc(x.group || "")}">${esc(x.group || "?")}</span></div>
        <div class="muted small">${esc(dateLabel(x.when))} · ${esc(x.club)} ${esc(x.score || "")} vs ${esc(x.opponent || "?")}${x.detail ? " · " + esc(x.detail) : ""}</div>`}
    </div>`;
    const run = x => x ? `${x.length} matches <span class="muted small">${esc(dateLabel(x.from))} – ${esc(dateLabel(x.to))}</span>${x.current ? ' <span class="chip good">Live</span>' : ""}` : '<span class="muted">—</span>';
    const streak = x => `<div class="record-card">
      <div class="muted small">${esc(x.label)}</div>
      <div>${x.player ? `<button class="name-link" data-player="${esc(x.player.id)}">${esc(x.player.name)}</button> · ${run(x.player)}` : '<span class="muted">No player streak yet</span>'}</div>
      ${x.club !== null ? `<div class="small">🏟️ Club: ${x.club ? esc(x.club.club) + " · " + run(x.club) : '<span class="muted">—</span>'}</div>` : ""}
    </div>`;
    return `
      <p>Squad-wide records: the first player to reach the best value keeps it until someone beats it. New records and personal bests are flagged in the Panda Den matchday report; each player's own bests are in the Panda Lab.</p>
      <h3>🏅 Single-match records</h3>
      <div class="record-grid">${r.singleMatch.map(card).join("")}</div>
      <h3>🔥 Streaks</h3>
      <div class="record-grid">${r.streaks.map(streak).join("")}</div>
      <p class="small muted">Streaks are consecutive appearances, oldest first, across every club in the filter; club streaks are consecutive club matches. Pass accuracy needs ${r.minPassAttempts}+ attempts. Event-based records (forward passes, interceptions, aerials, cards) only use matches with a complete event log.</p>`;
  }

  function scopeButtons(active) {
    const button = (key, label, disabled) => `<button data-scope="${key}" class="${active === key ? "active" : ""}" ${disabled ? "disabled" : ""}>${label}</button>`;
    return `<div class="buttons">${button("week", "🎋 Weekly Bamboo", !model.overview.bamboo.week)}${button("period", "📅 Selected period")}${button("records", "🏅 Records")}</div>`;
  }

  function renderAwards() {
    if (state.awardsScope === "records") {
      $("awards").innerHTML = `<h2>🌟 Awards</h2>${scopeButtons("records")}${recordsView()}`;
      bindScopes();
      return;
    }
    const week = model.overview.bamboo;
    const useWeek = state.awardsScope === "week" && !!week.week;
    const set = useWeek ? week.awards : model.awards;
    const persona = useWeek ? week.personalities : model.awards.personalities;
    const club = state.club === "all" ? "All clubs" : prepared.clubs[state.club] || state.club;
    const group = state.group === "all" ? "All positions" : S.GROUP_LABELS[state.group] + "s";
    const scopeLabel = useWeek
      ? `Weekly Bamboo, the same week as the Panda Den noticeboard: ${dateLabel(week.start)} – ${dateLabel(week.end)} · ${club} · ${group} · ${week.minMatches}+ matches that week to qualify`
      : `${filterLabel()} · ${model.awards.minMatches}+ scored matches to qualify`;
    const noWeek = state.awardsScope === "week" && !week.week
      ? `<p class="small muted">No complete week with official matches for ${esc(club)} · ${esc(group)} yet, so these are the selected-period awards.</p>`
      : "";
    const improvedNote = set.comparesPrevious ? "" : " Most Improved and Biggest Decline need a week, month or last-28-days period to compare with.";
    $("awards").innerHTML = `
      <h2>🌟 Awards</h2>
      ${scopeButtons(useWeek ? "week" : "period")}
      ${noWeek}
      <p>${esc(scopeLabel)} · ${set.eligible} eligible players. Awards compare players with others in the same positions where it matters.${improvedNote}</p>
      <h3>🏛️ Hall of Pandas</h3>
      <div class="award-grid">${set.hall.map(awardCard).join("")}</div>
      <h3>💀 Wall of Shame</h3>
      <div class="award-grid">${set.shame.map(awardCard).join("")}</div>
      <h3>🎭 Panda Personalities</h3>
      <p class="small">Just for fun, never part of the Panda Score. Most compare a player's rate with what a typical player produces in the same positions (1.0× = typical) and need ${persona.minMatches}+ matches and a clear margin. Rare moments (red cards, penalties conceded, weak-foot, first-time and off-the-post goals, through-ball assists) go to whoever did it most. Nobody wins on zero. Players keep up to three badges on their profile.</p>
      <div class="award-grid">${persona.awards.map(awardCard).join("")}</div>
      <div class="panel bamboo-strip"><span>🤝 <b>Partnership awards</b> <span class="muted small">Dynamic Duo, Dream Team, Divorce Pending, Better Together and The Carry live next to the chemistry matrix.</span></span>
        <button class="link" data-goto="squad" data-goto-tab="chemistry">Open Chemistry →</button></div>`;
    bindScopes();
  }

  function bindScopes() {
    document.querySelectorAll("[data-scope]").forEach(b => {
      b.onclick = () => { state.awardsScope = b.dataset.scope; render(); };
    });
  }

  // ----------------------------------------------------------------- main

  function render() {
    model = I.build(prepared, state, new Date(), state.player);
    renderNav();
    renderFilters();
    const renderers = { overview: renderOverview, rankings: renderRankings, evolution: renderEvolution,
                        lab: renderLab, squad: renderSquad, awards: renderAwards };
    VIEWS.forEach(([key]) => $(key).classList.toggle("hidden", key !== state.view));
    renderers[state.view]();

    document.querySelectorAll("[data-category]").forEach(b => {
      b.onclick = () => { state.category = b.dataset.category; render(); };
    });
    document.querySelectorAll("[data-player]").forEach(b => {
      b.onclick = () => { state.player = b.dataset.player; state.view = "lab"; render(); window.scrollTo({ top: 0 }); };
    });
    document.querySelectorAll("[data-explain]").forEach(b => {
      b.onclick = () => { state.player = b.dataset.explain; state.view = "lab"; state.scrollTo = "explain"; render(); };
    });
    document.querySelectorAll("[data-goto]").forEach(b => {
      b.onclick = () => {
        state.view = b.dataset.goto;
        if (b.dataset.gotoScope) state.awardsScope = b.dataset.gotoScope;
        if (b.dataset.gotoTab) state.squadTab = b.dataset.gotoTab;
        render();
        window.scrollTo({ top: 0 });
      };
    });
    document.querySelectorAll("[data-subtab]").forEach(b => {
      b.onclick = () => {
        const [key, value] = b.dataset.subtab.split(":");
        if (["rankTab", "squadTab"].includes(key)) state[key] = value;
        render();
      };
    });
    document.querySelectorAll("[data-session]").forEach(b => {
      b.onclick = () => { if (b.dataset.session) { state.session = b.dataset.session; render(); } };
    });
    if ($("sessionPick")) $("sessionPick").onchange = ev => { state.session = ev.target.value; render(); };
    document.querySelectorAll("[data-pair]").forEach(b => {
      b.onclick = () => { state.pair = state.pair === b.dataset.pair ? null : b.dataset.pair; render(); };
    });
    document.querySelectorAll("[data-rival]").forEach(b => {
      b.onclick = () => { state.rivalWindow = b.dataset.rival; render(); };
    });
    if ($("copyShare")) $("copyShare").onclick = copyShare;
    $("updated").textContent = loadedAt ? "Data loaded " + dateLabel(loadedAt, true) : "";
    if (state.scrollTo && $(state.scrollTo)) {
      $(state.scrollTo).scrollIntoView({ behavior: "smooth", block: "start" });
    }
    state.scrollTo = null;
  }

  // The Apps Script sandbox can block the async clipboard API, so fall back to
  // selecting the visible text and execCommand, then to asking for a long-press.
  function copyShare() {
    const box = $("shareText");
    const status = $("copyStatus");
    const done = ok => { status.textContent = ok ? "Copied. Paste it in the group chat." : "Select the message below and copy it."; };
    const fallback = () => {
      box.closest("details").open = true;
      box.focus();
      box.select();
      let ok = false;
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      done(ok);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(box.value).then(() => done(true), fallback);
    } else {
      fallback();
    }
  }

  function load() {
    $("refresh").disabled = true;
    $("loading").classList.remove("hidden");
    google.script.run
      .withSuccessHandler(data => {
        $("refresh").disabled = false;
        if (!data || !data.ok) {
          $("loading").textContent = (data && data.message) || "No data returned.";
          return;
        }
        prepared = I.prepare(data);
        loadedAt = new Date();
        $("loading").classList.add("hidden");
        $("app").classList.remove("hidden");
        render();
      })
      .withFailureHandler(() => {
        $("refresh").disabled = false;
        $("loading").textContent = "Unable to load PandaMetrics right now. Please try again.";
      })
      .getDashboardData();
  }

  $("refresh").onclick = load;
  load();
})();
