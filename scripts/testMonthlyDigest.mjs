/**
 * Monthly digest: last-day IST timing, idempotent month table, recipient routing, admin-only send-now.
 */
import assert from "node:assert/strict";
import {
  istParts,
  isLastDayOfIstMonth,
  shouldSendDigestNow,
  buildDigestSections,
  formatDigestMessage,
  ensureDigestSchema,
  runMonthlyDigest,
  sendDigestToSelfNow,
} from "../lib/monthlyDigest.js";
import { SKILL_TOOLS } from "../lib/skillScreenings.js";

assert.ok(SKILL_TOOLS.some((t) => t.name === "send_monthly_digest_now"));

// 31 Jan 2026 09:00 IST = 03:30 UTC
const jan31_9ist = new Date(Date.UTC(2026, 0, 31, 3, 30, 0));
assert.equal(istParts(jan31_9ist).isoMonth, "2026-01");
assert.equal(istParts(jan31_9ist).h, 9);
assert.equal(isLastDayOfIstMonth(jan31_9ist), true);
assert.equal(shouldSendDigestNow(jan31_9ist), true);

// 30 Jan 09:00 IST — not last day
const jan30_9ist = new Date(Date.UTC(2026, 0, 30, 3, 30, 0));
assert.equal(isLastDayOfIstMonth(jan30_9ist), false);
assert.equal(shouldSendDigestNow(jan30_9ist), false);

// Feb 28 2026 09:00 IST (non-leap) — last day even without a 30th
const feb28_9ist = new Date(Date.UTC(2026, 1, 28, 3, 30, 0));
assert.equal(isLastDayOfIstMonth(feb28_9ist), true);
assert.equal(shouldSendDigestNow(feb28_9ist), true);

// Last day but wrong hour
const jan31_10ist = new Date(Date.UTC(2026, 0, 31, 4, 30, 0));
assert.equal(shouldSendDigestNow(jan31_10ist), false);

const now = jan31_9ist;
const ideas = [
  {
    proposition: "New oil",
    division: "Personal Care",
    team: "R&D",
    owner: "Asha",
    verdict: "GO",
    score: 70,
    recordedAt: new Date(Date.UTC(2026, 0, 10, 5, 0, 0)),
    pendingEsc: null,
  },
  {
    proposition: "Watch soap",
    division: "Personal Care",
    team: "R&D",
    owner: "Ben",
    verdict: "WATCH",
    score: 55,
    recordedAt: new Date(Date.UTC(2025, 11, 1, 5, 0, 0)), // >30 days before Jan 31
    pendingEsc: { created_at: new Date(Date.UTC(2026, 0, 20, 5, 0, 0)) },
  },
  {
    proposition: "DM campaign",
    division: "Marketing",
    team: "Digital Marketing",
    owner: "Cy",
    verdict: "WATCH",
    score: 50,
    recordedAt: new Date(Date.UTC(2026, 0, 5, 5, 0, 0)),
    pendingEsc: null,
  },
];

const rd = buildDigestSections(ideas, { teams: ["R&D"], label: "R&D", now });
assert.equal(rd.newThisMonth.length, 1);
assert.equal(rd.watchPending.length, 1);
assert.equal(rd.escalationsPending.length, 1);
assert.equal(rd.staleWatchOwners.length, 1);
assert.equal(rd.staleWatchOwners[0].owner, "Ben");

const orphan = buildDigestSections(ideas, { teams: ["Digital Marketing"], label: "Digital Marketing", now });
assert.equal(orphan.newThisMonth.length, 1);
assert.equal(orphan.watchPending[0].proposition, "DM campaign");

const msg = formatDigestMessage(rd, { forAdmin: false });
assert.match(msg.text, /Ideas new this month/);
assert.match(msg.text, /WATCH not resubmitted/);
assert.ok(msg.blocks.length >= 2);

const url = process.env.TEST_DATABASE_URL || "";
if (process.env.RUN_SKILL_SCREENINGS !== "1" || !/@(127\.0\.0\.1|localhost)[:/]/.test(url)) {
  console.log("monthly digest timing ok (DB checks skipped)");
  process.exit(0);
}

process.env.DATABASE_URL = url;
const { initDb, query } = await import("../lib/db.js");
await initDb();
await ensureDigestSchema();
await query(`DELETE FROM sf_monthly_digest_sent WHERE month = '2026-01'`);

const sent = [];
const deps = {
  lookupSlackMemberByEmail: async (email) => ({ member: { id: "U" + String(email).slice(0, 6) } }),
  sendSlackBlocksDm: async (id, text) => {
    sent.push({ id, text });
    return { ok: true };
  },
};

await query(`DELETE FROM business_head_teams`);
await query(`INSERT INTO business_head_teams (email, team) VALUES ('bh@t.test','R&D')`);
await query(`DELETE FROM users WHERE email IN ('bh@t.test','admin@t.test')`);
await query(`INSERT INTO users (id,name,email,role,team) VALUES
  ('bh1','BH','bh@t.test','BH FORUM','R&D'),
  ('ad1','Admin','admin@t.test','ADMIN','CIA')`);

// Tables may refuse DELETE (append-only triggers); empty digests are fine for routing checks.
const first = await runMonthlyDigest({ now: jan31_9ist, force: false, deps });
assert.equal(first.skipped, false);
assert.ok(sent.length >= 2, "BH + admin");

const again = await runMonthlyDigest({ now: jan31_9ist, force: false, deps });
assert.equal(again.skipped, true);
assert.equal(again.reason, "already-sent");

const before = sent.length;
await sendDigestToSelfNow({ email: "admin@t.test", role: "ADMIN" }, deps);
assert.ok(sent.length > before, "admin self-send still DMs");

await assert.rejects(
  () => sendDigestToSelfNow({ email: "bh@t.test", role: "BH FORUM" }, deps),
  /Only an Admin/
);

console.log("monthly digest ok");
process.exit(0);
