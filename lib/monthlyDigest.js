/**
 * Monthly Slack digest for Business Heads (and Admins).
 * Last calendar day of each month at 09:00 IST; hourly in-process check.
 * No scoring — reports stored scores and verdicts only.
 */
import { query, usingPostgres } from "./db.js";
import { normalizeEmail } from "./auth.js";
import { listBusinessHeadTeams } from "./accessDb.js";
import { lookupSlackMemberByEmail, sendSlackBlocksDm } from "./slackAuth.js";

const isAdmin = (user) => String(user?.role || "").trim() === "ADMIN";
const DECISION_GO = "GO_BH_APPROVED";

async function ensureIdeasSchema() {
  const { ensureSkillSchema } = await import("./skillScreenings.js");
  await ensureSkillSchema();
}

const IST_MS = 19800000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function istParts(now = new Date()) {
  const ist = new Date(now.getTime() + IST_MS);
  return {
    y: ist.getUTCFullYear(),
    m: ist.getUTCMonth() + 1, // 1..12
    d: ist.getUTCDate(),
    h: ist.getUTCHours(),
    min: ist.getUTCMinutes(),
    isoMonth: `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, "0")}`,
  };
}

/** Last calendar day of the IST month (handles 28/29/30/31). */
export function isLastDayOfIstMonth(now = new Date()) {
  const p = istParts(now);
  const nextDay = new Date(Date.UTC(p.y, p.m - 1, p.d + 1));
  return nextDay.getUTCMonth() !== p.m - 1;
}

export function shouldSendDigestNow(now = new Date(), { force = false } = {}) {
  if (force) return true;
  const p = istParts(now);
  return isLastDayOfIstMonth(now) && p.h === 9;
}

export async function ensureDigestSchema() {
  if (!usingPostgres()) throw new Error("Monthly digest needs PostgreSQL.");
  await ensureIdeasSchema();
  await query(`CREATE TABLE IF NOT EXISTS sf_monthly_digest_sent (
    month TEXT PRIMARY KEY,
    sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
}

async function alreadySent(month) {
  const rows = await query(`SELECT month, sent_at FROM sf_monthly_digest_sent WHERE month = $1`, [month]);
  return rows[0] || null;
}

async function markSent(month) {
  await query(
    `INSERT INTO sf_monthly_digest_sent (month, sent_at) VALUES ($1, NOW())
     ON CONFLICT (month) DO NOTHING`,
    [month]
  );
}

function daysBetween(from, to = new Date()) {
  const a = new Date(from).getTime();
  if (Number.isNaN(a)) return 0;
  return Math.max(0, Math.floor((to.getTime() - a) / DAY_MS));
}

function monthBoundsIst(isoMonth) {
  const [y, m] = isoMonth.split("-").map(Number);
  const start = new Date(Date.UTC(y, m - 1, 1) - IST_MS);
  const end = new Date(Date.UTC(y, m, 1) - IST_MS);
  return { start, end };
}

async function loadCurrentIdeas() {
  await ensureIdeasSchema();
  const rows = await query(
    `SELECT i.id, i.proposition, i.division, i.team, i.owner_email, i.owner_name, i.submitted_name, i.submitted_team,
            i.updated_at, v.verdict, v.total, v.total_max, v.created_at AS ver_at, v.version AS ver_no
     FROM sf_idea i
     JOIN sf_idea_version v ON v.idea_id = i.id AND v.version = i.current_version
     WHERE i.deleted_at IS NULL`
  );
  const decisions = await query(`SELECT * FROM sf_decision`);
  const decMap = new Map(decisions.map((d) => [`${d.idea_id}:${d.version}`, d]));
  const escs = await query(
    `SELECT e.* FROM sf_escalation e
     LEFT JOIN sf_decision d ON d.idea_id = e.idea_id AND d.version = e.version
     WHERE d.id IS NULL
     ORDER BY e.created_at ASC`
  );
  const escByIdea = new Map();
  for (const e of escs) {
    const k = e.idea_id;
    if (!escByIdea.has(k)) escByIdea.set(k, e);
  }
  return rows.map((r) => {
    const dec = decMap.get(`${r.id}:${r.ver_no}`);
    let verdict = r.verdict;
    if (verdict !== "GO" && dec) {
      verdict = dec.decision === DECISION_GO ? "GO" : "NO-GO";
    }
    const pendingEsc = escByIdea.get(r.id) || null;
    return {
      id: r.id,
      proposition: r.proposition,
      division: r.division || "",
      team: r.team || "",
      owner: r.submitted_name || r.owner_name || r.owner_email,
      ownerEmail: normalizeEmail(r.owner_email),
      verdict,
      skillVerdict: r.verdict,
      score: Number(r.total) || 0,
      totalMax: Number(r.total_max) || 100,
      recordedAt: r.ver_at,
      updatedAt: r.updated_at,
      version: r.ver_no,
      pendingEsc,
    };
  });
}

function inMonth(idea, start, end) {
  const t = new Date(idea.recordedAt).getTime();
  return !Number.isNaN(t) && t >= start.getTime() && t < end.getTime();
}

export function buildDigestSections(ideas, { teams = null, label = "", now = new Date() } = {}) {
  const set = teams ? new Set(teams.map((t) => String(t))) : null;
  const scoped = set ? ideas.filter((i) => set.has(i.team)) : ideas;
  const isoMonth = istParts(now).isoMonth;
  const { start, end } = monthBoundsIst(isoMonth);
  const neu = scoped.filter((i) => inMonth(i, start, end));
  const watch = scoped.filter((i) => i.verdict === "WATCH");
  const pendingEsc = scoped.filter((i) => i.pendingEsc);
  const staleWatch = scoped.filter((i) => {
    if (i.verdict !== "WATCH") return false;
    return daysBetween(i.recordedAt, now) > 30;
  });
  return {
    label: label || (teams ? [...set].join(", ") : "All divisions"),
    month: isoMonth,
    newThisMonth: neu.map((i) => ({
      proposition: i.proposition,
      score: i.score,
      verdict: i.verdict,
      division: i.division,
      team: i.team,
      owner: i.owner,
    })),
    watchPending: watch.map((i) => ({
      proposition: i.proposition,
      score: i.score,
      daysWaiting: daysBetween(i.recordedAt, now),
      division: i.division,
      owner: i.owner,
    })),
    escalationsPending: pendingEsc.map((i) => ({
      proposition: i.proposition,
      score: i.score,
      daysWaiting: daysBetween(i.pendingEsc.created_at, now),
      division: i.division,
      owner: i.owner,
    })),
    staleWatchOwners: staleWatch.map((i) => ({
      owner: i.owner,
      proposition: i.proposition,
      daysWaiting: daysBetween(i.recordedAt, now),
      division: i.division,
      score: i.score,
    })),
  };
}

function sectionText(title, lines) {
  if (!lines.length) return `*${title}*\n_None._`;
  return `*${title}*\n${lines.join("\n")}`;
}

export function formatDigestMessage(sections, { forAdmin = false } = {}) {
  const head = forAdmin
    ? `6 Filters monthly digest — ${sections.month} (all divisions)`
    : `6 Filters monthly digest — ${sections.month} (${sections.label})`;
  const parts = [
    head,
    sectionText(
      "Ideas new this month",
      sections.newThisMonth.map(
        (i) =>
          `• ${i.proposition} — ${i.score}/100, ${i.verdict}` +
          (forAdmin && i.division ? ` (${i.division}${i.team ? " / " + i.team : ""})` : "")
      )
    ),
    sectionText(
      "WATCH still open",
      sections.watchPending.map((i) => `• ${i.proposition} — ${i.score}/100, waiting ${i.daysWaiting} day(s)`)
    ),
    sectionText(
      "Escalations pending",
      sections.escalationsPending.map((i) => `• ${i.proposition} — waiting ${i.daysWaiting} day(s)`)
    ),
    sectionText(
      "WATCH not resubmitted for over 30 days",
      sections.staleWatchOwners.map((i) => `• ${i.owner}: ${i.proposition} (${i.daysWaiting} days)`)
    ),
  ];
  const text = parts.join("\n\n");
  const blocks = [
    { type: "header", text: { type: "plain_text", text: head.slice(0, 140), emoji: true } },
    ...parts.slice(1).flatMap((p) => [
      { type: "section", text: { type: "mrkdwn", text: p.slice(0, 2900) } },
    ]),
  ];
  return { text, blocks };
}

async function dmEmail(email, text, blocks, deps = {}) {
  const lookup = deps.lookupSlackMemberByEmail || lookupSlackMemberByEmail;
  const sendDm = deps.sendSlackBlocksDm || sendSlackBlocksDm;
  const lk = await lookup(email);
  if (!lk?.member?.id) return { ok: false, email, error: lk?.error || "no-slack-user" };
  const r = await sendDm(lk.member.id, text, blocks);
  return { ok: Boolean(r.ok), email, error: r.error || null };
}

async function adminEmails() {
  const rows = await query(`SELECT email, name FROM users WHERE role = 'ADMIN'`);
  return rows.map((r) => ({ email: normalizeEmail(r.email), name: r.name || "" })).filter((r) => r.email);
}

/**
 * Build recipient map: BH email -> teams[]; orphan teams listed for admins.
 */
export async function digestRecipients() {
  const rows = await listBusinessHeadTeams();
  const byEmail = new Map();
  const covered = new Set();
  for (const r of rows) {
    const email = normalizeEmail(r.email);
    const team = String(r.team || "").trim();
    if (!email || !team) continue;
    if (!byEmail.has(email)) byEmail.set(email, new Set());
    byEmail.get(email).add(team);
    covered.add(team);
  }
  const teamsInIdeas = await query(
    `SELECT DISTINCT team FROM sf_idea WHERE deleted_at IS NULL AND team <> ''`
  );
  const orphanTeams = teamsInIdeas.map((r) => r.team).filter((t) => !covered.has(t));
  return {
    businessHeads: [...byEmail.entries()].map(([email, set]) => ({ email, teams: [...set] })),
    orphanTeams,
    admins: await adminEmails(),
  };
}

export async function runMonthlyDigest({ now = new Date(), force = false, onlyEmail = null, deps = {} } = {}) {
  await ensureDigestSchema();
  const month = istParts(now).isoMonth;
  if (!force) {
    const prior = await alreadySent(month);
    if (prior) return { skipped: true, reason: "already-sent", month, sentAt: prior.sent_at };
    if (!shouldSendDigestNow(now)) return { skipped: true, reason: "not-due", month };
  }
  const ideas = await loadCurrentIdeas();
  const { businessHeads, orphanTeams, admins } = await digestRecipients();
  const results = [];
  const target = onlyEmail ? normalizeEmail(onlyEmail) : null;

  for (const bh of businessHeads) {
    if (target && bh.email !== target) continue;
    const sections = buildDigestSections(ideas, { teams: bh.teams, label: bh.teams.join(", "), now });
    const msg = formatDigestMessage(sections, { forAdmin: false });
    results.push({ role: "business_head", ...(await dmEmail(bh.email, msg.text, msg.blocks, deps)) });
  }

  // Admins: all-divisions summary, plus orphan teams (e.g. Digital Marketing) called out.
  for (const adm of admins) {
    if (target && adm.email !== target) continue;
    const sections = buildDigestSections(ideas, { teams: null, label: "All divisions", now });
    if (orphanTeams.length) {
      const orphan = buildDigestSections(ideas, { teams: orphanTeams, label: orphanTeams.join(", "), now });
      sections.orphanNote = `Teams with no Business Head (${orphanTeams.join(", ")}): ${orphan.newThisMonth.length} new, ${orphan.watchPending.length} WATCH, ${orphan.escalationsPending.length} escalations pending.`;
    }
    const msg = formatDigestMessage(sections, { forAdmin: true });
    if (sections.orphanNote) {
      msg.text += `\n\n*No Business Head*\n${sections.orphanNote}`;
      msg.blocks.push({ type: "section", text: { type: "mrkdwn", text: `*No Business Head*\n${sections.orphanNote}` } });
    }
    results.push({ role: "admin", ...(await dmEmail(adm.email, msg.text, msg.blocks, deps)) });
  }

  // Scheduled run marks the month. Admin "send to myself" (onlyEmail) does not, so a restart can still auto-send once.
  if (!target) await markSent(month);

  return { skipped: false, month, sent: results };
}

/** Admin-only: send this month's digest to the caller's Slack now (does not mark the month sent). */
export async function sendDigestToSelfNow(user, deps = {}) {
  if (!isAdmin(user)) {
    const e = new Error("Only an Admin can send the monthly digest for testing.");
    e.status = 403;
    throw e;
  }
  const email = normalizeEmail(user.email);
  return runMonthlyDigest({ force: true, onlyEmail: email, deps });
}

let started = false;
export function startMonthlyDigestScheduler({ intervalMs = 60 * 60 * 1000 } = {}) {
  if (started) return;
  started = true;
  const tick = async () => {
    try {
      if (!usingPostgres()) return;
      if (!shouldSendDigestNow(new Date())) return;
      const out = await runMonthlyDigest({ force: false });
      if (!out.skipped) console.log(`[primus/digest] sent month=${out.month} recipients=${out.sent?.length || 0}`);
    } catch (e) {
      console.warn(`[primus/digest] tick failed: ${e.message}`);
    }
  };
  setTimeout(tick, 15_000);
  setInterval(tick, intervalMs);
}
