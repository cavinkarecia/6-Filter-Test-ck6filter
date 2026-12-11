/** The Logs and Stats view that opens inside the Claude chat (an MCP App, ui:// resource).
 *  The server decides what each person may see (listSkillIdeasForWeb applies the hierarchy), so the page
 *  only receives rows that person is allowed to view. Read-only: it stores nothing and never scores. */
import { SUBMITTER_DEPARTMENTS } from "./propositionFields.js";
import { readFileSync } from "node:fs";

export const LOGS_URI = "ui://six-filter-test/logs-v23.html";
export const LOGS_MIME = "text/html;profile=mcp-app";
import { FORM_CSS, FORM_JS } from "./skillInputForm.js";
export const LOGS_HTML = readFileSync(new URL("./skillLogsView.html", import.meta.url), "utf8")
  .replace("/*FORM_CSS*/", () => FORM_CSS)
  .replace("/*FORM_JS*/", () => FORM_JS);

const IST_MS = 19800000; // India time, as on the platform Stats page
const istDate = (d) => (d ? new Date(new Date(d).getTime() + IST_MS).toISOString().slice(0, 10) : "");
const monthOf = (d) => istDate(d).slice(0, 7);
const avg = (a) => (a.length ? Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10 : 0);
const pct = (r) => (r.totalMax ? Math.round((Number(r.total) / Number(r.totalMax)) * 100) : 0);

function group(rows, keyFn, cap) {
  const m = new Map();
  for (const r of rows) {
    const k = keyFn(r) || "Not set";
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return [...m.entries()]
    .map(([k, list]) => ({
      key: k,
      n: list.length,
      go: list.filter((r) => r.verdict === "GO").length,
      watch: list.filter((r) => r.verdict === "WATCH").length,
      nogo: list.filter((r) => r.verdict === "NO-GO").length,
      avg: avg(list.map(pct)),
    }))
    .sort((a, b) => b.n - a.n)
    .slice(0, cap);
}

/** Score bands for the Stats page only. They are labels for a dashboard and are NOT verdicts. */
export const BANDS = [
  { key: "excellent", label: "Excellent", range: "above 80", test: (x) => x > 80 }, // lock-ok: stats-label
  { key: "good", label: "Good", range: "60 to 80", test: (x) => x >= 60 && x <= 80 }, // lock-ok: stats-label
  { key: "average", label: "Average", range: "50 to under 60", test: (x) => x >= 50 && x < 60 }, // lock-ok: stats-label
  { key: "bad", label: "Bad", range: "30 to under 50", test: (x) => x >= 30 && x < 50 }, // lock-ok: stats-label
  { key: "verybad", label: "Very bad", range: "20 to under 30", test: (x) => x >= 20 && x < 30 }, // lock-ok: stats-label
  { key: "pathetic", label: "Pathetic", range: "below 20", test: (x) => x < 20 },
];
const bandOf = (x) => BANDS.findIndex((b) => b.test(x));
const median = (a) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return Math.round((s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) * 10) / 10;
};
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

function bandsFor(kept) {
  const counts = BANDS.map(() => 0);
  for (const r of kept) counts[bandOf(pct(r))] += 1;
  return BANDS.map((b, i) => ({ key: b.key, label: b.label, n: counts[i], pct: kept.length ? Math.round((counts[i] / kept.length) * 100) : 0 }));
}

function bandsByTeam(kept) {
  const m = new Map();
  for (const r of kept) {
    const k = r.submittedTeam || "Not set";
    if (!m.has(k)) m.set(k, { key: k, n: 0, c: BANDS.map(() => 0), sum: 0 });
    const e = m.get(k);
    e.n += 1; e.sum += pct(r); e.c[bandOf(pct(r))] += 1;
  }
  return [...m.values()].map((e) => ({ key: e.key, n: e.n, c: e.c, avg: Math.round((e.sum / e.n) * 10) / 10 })).sort((a, b) => b.n - a.n).slice(0, 15);
}

/** Blunt reading of the numbers. Counts and comparisons only; it never changes a score or a verdict. */
function realityFor(kept, st, scope) {
  const out = [];
  if (!kept.length) return out;
  const sc = kept.map(pct);
  const n = kept.length;
  const b = st.bands;
  const lowN = b[3].n + b[4].n + b[5].n;
  const deadN = b[4].n + b[5].n;
  out.push(`${scope}: ${plural(n, "idea")}. Only ${b[0].n} ${b[0].n === 1 ? "is" : "are"} excellent and ${b[1].n} good. ${lowN} of ${n} (${Math.round((lowN / n) * 100)}%) are bad, very bad or pathetic.`);
  if (deadN) out.push(`${plural(deadN, "idea")} (${Math.round((deadN / n) * 100)}%) are very bad or pathetic. Those were not close calls. They should not have reached a screening.`);
  if (b[5].n) out.push(`${plural(b[5].n, "idea")} fall in the pathetic band. Ask what stopped these being filtered out before anyone spent time on them.`);
  const med = median(sc);
  out.push(`The median idea scores ${med} out of 100. The average is ${st.avgScore}. ${st.avgScore - med > 5 ? "A few strong ideas are lifting the average; the typical idea is weaker than it looks." : med - st.avgScore > 5 ? "A few very weak ideas are dragging the average down." : "The typical idea sits where the average says it does."}`);
  const sorted = [...kept].sort((x, y) => pct(y) - pct(x));
  const best = sorted[0], worst = sorted[sorted.length - 1];
  if (n >= 2) out.push(`Best idea: "${best.proposition}" at ${pct(best)}. Worst: "${worst.proposition}" at ${pct(worst)}. A spread of ${pct(best) - pct(worst)} points means the pipeline has no common quality bar.`);
  const fa = st.filterAvg;
  const lo = fa.indexOf(Math.min(...fa));
  const weakShare = Math.round((kept.filter((r) => Number(r.filterScores?.[lo] ?? 0) < 10).length / n) * 100);
  out.push(`${FN[lo]} is the weak spot: average ${fa[lo]} of 20, and ${weakShare}% of ideas score under 10 there. Fix this before anything else.`);
  const gaps = new Map();
  for (const r of kept) { const k = gapKey(r.biggestGap); if (k) gaps.set(k, (gaps.get(k) || 0) + 1); }
  const top = [...gaps.entries()].sort((x, y) => y[1] - x[1])[0];
  if (top && top[1] >= 2) out.push(`${plural(top[1], "idea")} fail on the same weakness ("${top[0]}"). That is a pattern, not bad luck.`);
  if (st.go && b[0].n < st.go) out.push(`${st.go} GO but only ${b[0].n} excellent: most GO ideas clear the line without a margin to spare.`);
  if (!st.go) out.push(`No idea has cleared GO yet. Filter 6 (prototype data) is harder than anything scored here, so even GO ideas will face a stricter test.`);
  if (st.resub.ideas) {
    const flat = st.resub.ideas - st.resub.improved;
    out.push(`${st.resub.improved} of ${st.resub.ideas} resubmitted idea${st.resub.ideas === 1 ? "" : "s"} improved (average ${st.resub.avgGain >= 0 ? "+" : ""}${st.resub.avgGain} points).${flat > 0 ? ` ${plural(flat, "resubmission")} produced no gain: changing the wording is not changing the product.` : ""}`);
  }
  const m = st.byMonth;
  if (m.length >= 2) {
    const a = m[m.length - 1], c = m[m.length - 2];
    out.push(a.avg > c.avg ? `Quality is moving up: ${a.key} averages ${a.avg}% against ${c.avg}% in ${c.key}.` : a.avg < c.avg ? `Quality is moving down: ${a.key} averages ${a.avg}% against ${c.avg}% in ${c.key}.` : `No movement: ${a.key} and ${c.key} both average ${a.avg}%.`);
  }
  const tm = st.byTeam.filter((t) => t.n >= 2);
  if (tm.length >= 2) {
    const w = [...tm].sort((x, y) => x.avg - y.avg)[0];
    out.push(`Lowest average among teams with 2 or more ideas: ${w.key} at ${w.avg}% across ${w.n} ideas.`);
  }
  return out;
}

/** Insights written for the person looking: contributor, team lead, Business Head or Admin. Counts only. */
function youFor(kept, st, me, roster, viewer) {
  const out = [];
  const n = kept.length;
  const role = me.canSeeAll ? "ADMIN" : String(me.role || "").toUpperCase();
  const bandName = (r) => BANDS[bandOf(pct(r))].label.toLowerCase();
  const own = kept.filter((r) => r.mine || String(r.effectiveOwner || "").toLowerCase() === viewer);
  const downline = (email) => {
    const seen = new Set();
    const q = [email];
    while (q.length) {
      const cur = q.pop();
      for (const [e, r] of roster) if (String(r.reportsToEmail || "").toLowerCase() === cur && !seen.has(e)) { seen.add(e); q.push(e); }
    }
    return seen;
  };
  const byPerson = new Map();
  for (const r of kept) {
    const k = r.submittedBy || "Unknown";
    if (!byPerson.has(k)) byPerson.set(k, []);
    byPerson.get(k).push(r);
  }
  const mine = (list, who) => {
    const sorted = [...list].sort((a, b) => new Date(a.recordedAt || 0) - new Date(b.recordedAt || 0));
    const bestI = [...list].sort((a, b) => pct(b) - pct(a))[0];
    const latest = sorted[sorted.length - 1];
    const first = sorted[0];
    const g = { excellent: 0, good: 0, average: 0, bad: 0, verybad: 0, pathetic: 0 };
    for (const r of list) g[BANDS[bandOf(pct(r))].key] += 1;
    const parts = BANDS.filter((b) => g[b.key]).map((b) => `${g[b.key]} ${b.label.toLowerCase()}`);
    out.push(`${who} submitted ${plural(list.length, "idea")}: ${parts.join(", ")}.`);
    if (list.length >= 2) {
      const d = pct(latest) - pct(first);
      out.push(`${who === "You" ? "Your" : "Their"} latest idea, "${latest.proposition}", scored ${pct(latest)} (${bandName(latest)}), ${d > 0 ? `${d} points above` : d < 0 ? `${-d} points below` : "level with"} ${who === "You" ? "your" : "their"} first. ${d > 0 ? "You are getting sharper." : d < 0 ? "Quality is slipping; go back to the weakest filter before the next idea." : ""}`.trim());
    } else if (latest) {
      out.push(`"${latest.proposition}" scored ${pct(latest)} and sits in the ${bandName(latest)} band.`);
    }
    if (list.length >= 2) out.push(`Best so far: "${bestI.proposition}" at ${pct(bestI)}.`);
    const fa = [0, 1, 2, 3, 4].map((i) => avg(list.map((r) => Number(r.filterScores?.[i] ?? 0))));
    const lo = fa.indexOf(Math.min(...fa));
    out.push(`${who === "You" ? "Your" : "Their"} weakest filter is ${FN[lo]} (average ${fa[lo]} of 20). That is where the next idea should be stronger.`);
    const rs = list.filter((r) => r.resubmissions > 0);
    if (rs.length) out.push(`${rs.filter((r) => r.scoreChange > 0).length} of ${plural(rs.length, "resubmitted idea")} gained points after resubmission.`);
  };
  if (!n) {
    out.push(role === "ADMIN" ? "No ideas have been submitted yet." : "Nothing to read yet. Pick Submit an idea from the menu and your first score will show up here.");
    return out;
  }
  if (role === "ADMIN") {
    out.push(`Across the organisation: ${plural(n, "idea")} from ${byPerson.size} people in ${st.byTeam.length} teams. ${st.goRate}% are GO.`);
    const quiet = SUBMITTER_DEPARTMENTS.filter((t) => !st.byTeam.some((x) => x.key === t));
    if (quiet.length) out.push(`${plural(quiet.length, "team")} ${quiet.length === 1 ? "has" : "have"} not submitted an idea yet: ${quiet.slice(0, 8).join(", ")}${quiet.length > 8 ? " and more" : ""}.`);
    const t2 = st.byTeam.filter((t) => t.n >= 2);
    if (t2.length) {
      const hi = [...t2].sort((a, b) => b.avg - a.avg)[0];
      const lo = [...t2].sort((a, b) => a.avg - b.avg)[0];
      out.push(`${hi.key} leads on quality (average ${hi.avg}). ${lo.key} trails (average ${lo.avg}).`);
    }
    if (st.awaitingBH) out.push(`${plural(st.awaitingBH, "idea")} ${st.awaitingBH === 1 ? "is" : "are"} stuck waiting for a Business Head decision.`);
    return out;
  }
  if (role === "BUSINESS_HEAD" || role === "TEAM_LEAD") {
    const label = role === "BUSINESS_HEAD" ? "division" : "team";
    out.push(`Your ${label} has submitted ${plural(n, "idea")} from ${byPerson.size} ${byPerson.size === 1 ? "person" : "people"}. ${st.goRate}% are GO.`);
    let members = downline(viewer);
    if (role === "BUSINESS_HEAD") for (const [e, r] of roster) if (me.team && r.team === me.team) members.add(e);
    members.delete(viewer);
    const active = new Set(kept.map((r) => String(r.effectiveOwner || "").toLowerCase()));
    const silent = [...members].filter((e) => !active.has(e));
    if (members.size) out.push(`${silent.length} of ${members.size} people in your ${label} have not submitted an idea yet.`);
    const ppl = [...byPerson.entries()].map(([k, l]) => ({ k, n: l.length, a: avg(l.map(pct)) }));
    const top = [...ppl].sort((a, b) => b.n - a.n)[0];
    if (top && ppl.length > 1) out.push(`${top.k} is the most active with ${plural(top.n, "idea")}.`);
    const low = ppl.filter((x) => x.n >= 2).sort((a, b) => a.a - b.a)[0];
    if (low) out.push(`${low.k} has the lowest average among people with 2 or more ideas (${low.a}). A conversation about the weak filter would help.`);
    const weak = kept.filter((r) => bandOf(pct(r)) >= 4).length;
    if (weak) out.push(`${weak} of ${n} ideas in your ${label} (${Math.round((weak / n) * 100)}%) are very bad or pathetic.`);
    if (role === "BUSINESS_HEAD" && st.byTeam.length > 1) {
      const t2 = st.byTeam.filter((t) => t.n >= 2);
      if (t2.length) { const best = [...t2].sort((a, b) => b.avg - a.avg)[0]; out.push(`${best.key} has the best average in your division (${best.avg}).`); }
    }
    if (st.awaitingBH) out.push(`${plural(st.awaitingBH, "idea")} ${st.awaitingBH === 1 ? "is" : "are"} waiting for a Business Head decision.`);
    if (own.length) mine(own, "You");
    return out;
  }
  mine(kept, "You");
  return out;
}

const gapKey = (g) => String(g || "").split(/[:.\n]/)[0].trim().slice(0, 60);
const FN = ["F1 success and growth", "F2 net margin", "F3 price resilience", "F4 survives shifts", "F5 revenue target"];

/** Calendar quarter in India time: 1=Jan–Mar … 4=Oct–Dec. */
function istQuarterBounds(now = new Date()) {
  const ist = new Date(now.getTime() + IST_MS);
  const y = ist.getUTCFullYear();
  const q = Math.floor(ist.getUTCMonth() / 3); // 0..3
  const startMonth = q * 3;
  const start = new Date(Date.UTC(y, startMonth, 1) - IST_MS);
  const end = new Date(Date.UTC(y, startMonth + 3, 1) - IST_MS);
  return { start, end, label: `${y}-Q${q + 1}` };
}

/** Top fatal-flaw phrases among NO-GO ideas recorded this quarter (visible rows only). */
export function topFatalFlawsThisQuarter(rows, now = new Date()) {
  const { start, end, label } = istQuarterBounds(now);
  const m = new Map();
  for (const r of rows) {
    if (String(r.verdict || "") !== "NO-GO") continue;
    const at = r.recordedAt ? new Date(r.recordedAt) : null;
    if (!at || Number.isNaN(at.getTime()) || at < start || at >= end) continue;
    const phrase = gapKey(r.fatalFlaw || r.biggestGap);
    if (!phrase) continue;
    m.set(phrase, (m.get(phrase) || 0) + 1);
  }
  return {
    quarter: label,
    items: [...m.entries()]
      .map(([phrase, n]) => ({ phrase, n }))
      .sort((a, b) => b.n - a.n || a.phrase.localeCompare(b.phrase))
      .slice(0, 8),
  };
}

function insightsFor(kept, st) {
  const out = [];
  if (!kept.length) return ["No ideas yet."];
  out.push(`${st.goRate}% of ideas are GO (${st.go} of ${st.total}). WATCH: ${st.watch}. NO-GO: ${st.nogo}. The average score is ${st.avgScore} out of 100.`);
  const fa = st.filterAvg;
  const lo = fa.indexOf(Math.min(...fa));
  const hi = fa.indexOf(Math.max(...fa));
  out.push(`The weakest filter is ${FN[lo]} (average ${fa[lo]} of 20) and the strongest is ${FN[hi]} (average ${fa[hi]} of 20).`);
  const gaps = new Map();
  for (const r of kept) {
    const k = gapKey(r.biggestGap);
    if (k) gaps.set(k, (gaps.get(k) || 0) + 1);
  }
  const top = [...gaps.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  if (top.length) out.push(`Most common biggest gaps: ${top.map(([k, n]) => `${k} (${n})`).join("; ")}.`);
  const m = st.byMonth;
  if (m.length >= 2) {
    const a = m[m.length - 1], b = m[m.length - 2];
    out.push(`${a.key}: ${a.n} ideas, average ${a.avg}%, against ${b.n} ideas and ${b.avg}% in ${b.key}.`);
  }
  const teams = st.byTeam.filter((t) => t.n >= 2);
  if (teams.length) {
    const best = [...teams].sort((x, y) => y.avg - x.avg)[0];
    out.push(`Highest average score among teams with 2 or more ideas: ${best.key} (${best.avg}%, ${best.n} ideas).`);
  }
  if (st.byTeam.length) out.push(`Most active team: ${st.byTeam[0].key} with ${st.byTeam[0].n} ideas.`);
  if (st.resub.ideas) out.push(`${st.resub.improved} of ${st.resub.ideas} resubmitted idea${st.resub.ideas === 1 ? "" : "s"} scored higher after resubmission (average ${st.resub.avgGain >= 0 ? "+" : ""}${st.resub.avgGain} points); ${st.resub.reachedGo} now GO.`);
  if (st.awaitingBH) out.push(`${st.awaitingBH} idea${st.awaitingBH === 1 ? " is" : "s are"} waiting for a Business Head decision.`);
  return out;
}

/** People tree by reporting line, with each person's own ideas and the total for everyone under them.
 *  A viewer who is not an Admin sees the tree from their own position down; people visible through a
 *  division (outside their reporting line) are grouped under their team. */
function hierarchyFor(kept, roster, viewer, isAdmin) {
  const nodes = new Map();
  const mk = (key, name, role, team, email) => {
    if (!nodes.has(key)) nodes.set(key, { key, email: email || "", name, role: role || "", team: team || "", own: { n: 0, go: 0, watch: 0, nogo: 0, sum: 0 }, kids: new Set(), parent: null });
    return nodes.get(key);
  };
  const person = (email) => {
    const r = roster.get(email);
    return r ? mk(email, r.name || email, r.orgRole, r.team, email) : null;
  };
  for (const r of kept) {
    const email = String(r.effectiveOwner || "").toLowerCase();
    let n = person(email);
    if (!n) n = mk(`name:${r.submittedBy}|${r.submittedTeam}`, r.submittedBy || "Unknown", "", r.submittedTeam, "");
    n.own.n += 1;
    n.own.sum += pct(r);
    if (r.verdict === "GO") n.own.go += 1;
    else if (r.verdict === "WATCH") n.own.watch += 1;
    else if (r.verdict === "NO-GO") n.own.nogo += 1;
  }
  for (const n0 of [...nodes.values()]) {
    let cur = n0;
    for (let depth = 0; depth < 8 && cur.email; depth++) {
      if (!isAdmin && cur.email === viewer) break;
      const boss = roster.get(cur.email)?.reportsToEmail;
      const bn = boss ? person(String(boss).toLowerCase()) : null;
      if (!bn || bn === cur) break;
      let up = bn, loop = false;
      while (up) { if (up === cur) { loop = true; break; } up = up.parent; }
      if (loop) break;
      cur.parent = bn;
      bn.kids.add(cur);
      cur = bn;
    }
  }
  let roots = [...nodes.values()].filter((n) => !n.parent);
  if (!isAdmin) {
    const mine = roots.filter((n) => n.email === viewer);
    const others = roots.filter((n) => n.email !== viewer);
    const groups = new Map();
    for (const o of others) {
      const t = o.team || "Other";
      if (!groups.has(t)) groups.set(t, mk(`team:${t}`, t, "Team (division view)", t, ""));
      const g = groups.get(t);
      o.parent = g;
      g.kids.add(o);
    }
    roots = [...mine, ...groups.values()];
  }
  let budget = 400;
  const roll = (n) => {
    const t = { ...n.own };
    for (const k of n.kids) { const c = roll(k); t.n += c.n; t.go += c.go; t.watch += c.watch; t.nogo += c.nogo; t.sum += c.sum; }
    n.total = t;
    return t;
  };
  roots.forEach(roll);
  const out = (n, depth) => {
    if (budget-- <= 0) return null;
    const kids = [...n.kids].sort((a, b) => b.total.n - a.total.n).slice(0, 40).map((k) => out(k, depth + 1)).filter(Boolean);
    return {
      name: n.name, role: n.role, team: n.team, you: Boolean(n.email && n.email === viewer),
      own: n.own.n, n: n.total.n, go: n.total.go, watch: n.total.watch, nogo: n.total.nogo,
      avg: n.total.n ? Math.round((n.total.sum / n.total.n) * 10) / 10 : 0,
      kids,
    };
  };
  return roots.sort((a, b) => b.total.n - a.total.n).map((r) => out(r, 0)).filter(Boolean);
}

/** rows: output of listSkillIdeasForWeb(user). */
/** First screen of the 6 Filters Test: verify the email, then pick Submit an idea, Logs or Stats. */
export function buildHomePayload({ me, teams = null }) {
  if (!me) return { view: "verify" };
  return me.team ? { view: "menu", me } : { view: "menu", me, needsTeam: true, teams: teams || [] };
}

export function buildLogsPayload({ rows, me, origin, args = {}, roster = new Map(), viewerEmail = "" }) {
  const q = String(args.search || "").trim().toLowerCase();
  const verdict = String(args.verdict || "").toUpperCase();
  const view = args.view === "stats" ? "stats" : "logs";
  const limit = Math.min(Math.max(Number(args.limit) || 250, 20), 500);
  const kept = rows.filter(
    (r) =>
      (!args.team || r.submittedTeam === args.team) &&
      (!args.month || monthOf(r.recordedAt) === args.month) &&
      (!verdict || r.verdict === verdict) &&
      (!q || [r.proposition, r.submittedBy, r.submittedTeam, r.division, r.category, r.verdict].join(" ").toLowerCase().includes(q))
  );
  const sorted = [...kept].sort((a, b) => new Date(b.recordedAt || 0) - new Date(a.recordedAt || 0));
  const resub = kept.filter((r) => r.resubmissions > 0);
  const count = (v) => kept.filter((r) => r.verdict === v).length;
  const stats = {
    total: kept.length,
    go: count("GO"),
    watch: count("WATCH"),
    nogo: count("NO-GO"),
    awaitingBH: kept.filter((r) => r.verdictBasis === "awaiting_business_head").length,
    avgScore: avg(kept.map(pct)),
    goRate: kept.length ? Math.round((count("GO") / kept.length) * 100) : 0,
    filterAvg: [0, 1, 2, 3, 4].map((i) => avg(kept.map((r) => Number(r.filterScores?.[i] ?? 0)))),
    byMonth: group(kept, (r) => monthOf(r.recordedAt), 12).sort((a, b) => (a.key < b.key ? -1 : 1)),
    byTeam: group(kept, (r) => r.submittedTeam, 12),
    byCategory: group(kept, (r) => r.category, 10),
    byDivision: group(kept, (r) => r.division, 10),
    resub: {
      ideas: resub.length,
      avgGain: avg(resub.map((r) => Number(r.scoreChange) || 0)),
      improved: resub.filter((r) => r.scoreChange > 0).length,
      reachedGo: resub.filter((r) => r.verdict === "GO").length,
    },
  };
  stats.bands = bandsFor(kept);
  stats.bandsByTeam = bandsByTeam(kept);
  stats.median = median(kept.map(pct));
  stats.insights = insightsFor(kept, stats);
  const role = String(me.role || "").toUpperCase();
  const scope = me.canSeeAll ? "All ideas" : role === "BUSINESS_HEAD" ? `Division${me.team ? " " + me.team : ""}: all ideas` : role === "TEAM_LEAD" ? `Team${me.team ? " " + me.team : ""}: all ideas` : "Your ideas";
  stats.scope = scope;
  stats.reality = realityFor(kept, stats, scope);
  stats.you = youFor(kept, stats, me, roster, String(viewerEmail || "").toLowerCase());
  stats.hierarchy = hierarchyFor(kept, roster, String(viewerEmail || "").toLowerCase(), Boolean(me.canSeeAll));
  stats.topFatalFlaws = topFatalFlawsThisQuarter(kept);
  const bhOpen = (r) => r.verdictBasis === "awaiting_business_head";
  const pts = [...kept]
    .sort((a, b) => new Date(b.recordedAt || 0) - new Date(a.recordedAt || 0))
    .slice(0, 3000)
    .map((r) => ({
      d: istDate(r.recordedAt),
      s: pct(r),
      v: r.verdict === "GO" ? "G" : r.verdict === "WATCH" ? "W" : "N",
      t: r.submittedTeam || "",
      b: r.submittedBy || "",
      c: r.category || "",
      dv: r.division || "",
      p: r.proposition || "",
      f: (r.filterScores || []).map((x) => Number(x) || 0),
      rs: r.resubmissions || 0,
      f0: r.firstTotal != null && r.totalMax ? Math.round((Number(r.firstTotal) / Number(r.totalMax)) * 100) : null,
      bh: bhOpen(r) ? 1 : 0,
      id: r.ideaId,
    }));
  return {
    view,
    origin,
    pts,
    me: { name: me.name || "", team: me.team || "", role: me.role || "", verified: Boolean(me.verified), canSeeAll: Boolean(me.canSeeAll) },
    shown: Math.min(sorted.length, limit),
    matching: sorted.length,
    truncated: sorted.length > limit,
    filters: { team: args.team || "", month: args.month || "", verdict, search: args.search || "" },
    stats,
    ideas: sorted.slice(0, limit).map((r) => ({
      id: r.ideaId,
      p: r.proposition,
      v: r.verdict,
      t: r.total,
      m: r.totalMax,
      fs: r.filterScores,
      team: r.submittedTeam,
      by: r.submittedBy,
      cat: r.category,
      div: r.division,
      at: r.recordedAt,
      ver: r.version,
      rs: r.resubmissions || 0,
      sc: r.scoreChange || 0,
      first: r.firstTotal ?? null,
      trail: (r.trail || []).map((t) => `v${t.version}: ${t.total} ${t.verdict}`),
      bh: r.verdictBasis || "skill",
      sv: r.skillVerdict,
      esc: r.escalation
        ? { s: r.escalation.status, to: r.escalation.sentTo, at: r.escalation.sentAt, f: r.escalation.filter, rs: r.escalation.reason, by: r.escalation.decidedBy, da: r.escalation.decidedAt, c: r.escalation.comment }
        : null,
      mine: Boolean(r.mine),
      gap: r.biggestGap || "",
      ff: r.fatalFlaw || r.biggestGap || "",
    })),
  };
}
