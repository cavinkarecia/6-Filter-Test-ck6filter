/**
 * Ghost Mode: anonymity serializers, access, vote immutability, tokens.
 * Scratch Postgres: RUN_GHOST_MODE=1 and local TEST_DATABASE_URL.
 */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// --- Pure serializer / URI checks (no database) ---
const {
  serializeReceiverIdea,
  serializeReceiverRequest,
  serializeOwnerResults,
  serializeSenderResults,
  assertReceiverClean,
  parseGhostRecipientEmails,
  ghostDomainAllowed,
  GHOST_BANNED_RECEIVER_KEYS,
  GHOST_MIN_COMMENT,
  GHOST_DM_TEXT,
  GHOST_MAX_SHARES_PER_DAY,
} = await import("../lib/ghostMode.js");
const { INPUT_FORM_URI } = await import("../lib/skillInputForm.js");
const { LOGS_URI } = await import("../lib/skillLogsView.js");

assert.equal(INPUT_FORM_URI, "ui://six-filter-test/input-form-v33.html");
assert.equal(LOGS_URI, "ui://six-filter-test/logs-v33.html");
assert.ok(GHOST_BANNED_RECEIVER_KEYS.includes("sender_email"));
assert.ok(GHOST_BANNED_RECEIVER_KEYS.includes("submitterName"));
assert.equal(GHOST_MIN_COMMENT, 10);
assert.deepEqual(parseGhostRecipientEmails("a@cavinkare.com, b@cavinkare.com\nc@cavinkare.com"), [
  "a@cavinkare.com",
  "b@cavinkare.com",
  "c@cavinkare.com",
]);
process.env.MCP_ALLOWED_DOMAINS = "cavinkare.com";
assert.equal(ghostDomainAllowed("ok@cavinkare.com"), true);
assert.equal(ghostDomainAllowed("bad@evil.com"), false);
assert.equal(ghostDomainAllowed("ok@mail.cavinkare.com"), false); // exact domain only
assert.match(GHOST_DM_TEXT, /anonymous GO or NO-GO/);
assert.equal(GHOST_MAX_SHARES_PER_DAY, 5);

const idea = {
  proposition: "Herbal cooling hair oil",
  division: "Personal Care",
  owner_email: "owner@t.test",
  owner_name: "Owner Ow",
  team: "R&D",
};
const ver = {
  version: 1,
  total: 62,
  total_max: 100,
  verdict: "WATCH",
  biggest_gap: "No evidence",
  scores_json: JSON.stringify({
    f1: { score: 14 },
    f2: { score: 12 },
    f3: { score: 12 },
    f4: { score: 12 },
    f5: { score: 12 },
  }),
  input_json: JSON.stringify({ Category: "Hair Oil" }),
  report_md: "# Report\nLooks fine.",
};
const receiverIdea = serializeReceiverIdea({ idea, ver });
assertReceiverClean(receiverIdea, "serializeReceiverIdea");
for (const k of ["owner_email", "owner_name", "team", "sender_email", "submitter"]) {
  assert.equal(Object.prototype.hasOwnProperty.call(receiverIdea, k), false, k);
}
const receiverReq = serializeReceiverRequest(
  { request_id: "sg_x", status: "OPEN", expires_at: new Date(Date.now() + 3600000).toISOString() },
  receiverIdea
);
assertReceiverClean(receiverReq, "serializeReceiverRequest");
assert.match(receiverReq.footer, /other reviewers/);
assert.match(receiverReq.footer, /Admins can see it/);

const openOwner = serializeOwnerResults({ status: "OPEN" }, [{ vote: "GO", comment: "enough text here" }], [
  { voted_at: new Date() },
  { voted_at: null },
]);
assert.equal(openOwner.pending, true);
assert.equal(openOwner.go, undefined);

const closedOwner = serializeOwnerResults({ status: "CLOSED" }, [{ vote: "GO", comment: "enough text here" }], [
  { voted_at: new Date() },
  { voted_at: null },
]);
assert.equal(closedOwner.go, 1);
assert.equal(closedOwner.nogo, 0);
assert.equal(closedOwner.noResponse, 1);
assert.equal(closedOwner.comments, undefined);

const senderLive = serializeSenderResults(
  { status: "OPEN" },
  [{ vote: "NO-GO", comment: "needs more proof", voted_at: new Date(), recipient_email: "bh2@t.test", voterName: "Head Two" }],
  [{ voted_at: new Date() }, { voted_at: null }]
);
assert.equal(senderLive.go, 0);
assert.equal(senderLive.nogo, 1);
assert.equal(senderLive.comments.length, 1);
assert.equal(senderLive.comments[0].voterName, undefined);
assert.equal(senderLive.comments[0].voterEmail, undefined);

const adminLive = serializeSenderResults(
  { status: "OPEN" },
  [{ vote: "GO", comment: "ship it now please", voted_at: new Date(), recipient_email: "bh2@t.test", voterName: "Head Two" }],
  [{ voted_at: new Date() }],
  { admin: true }
);
assert.equal(adminLive.comments[0].voterName, "Head Two");
assert.equal(adminLive.comments[0].voterEmail, "bh2@t.test");

const migration = readFileSync(path.join(root, "scripts/sql/sf_ghost_mode.sql"), "utf8");
assert.match(migration, /sf_ghost_request/);
assert.match(migration, /sf_ghost_recipient/);
assert.match(migration, /sf_ghost_vote/);
assert.match(migration, /votes cannot be updated or deleted/);

console.log("testGhostMode serializers+uris: OK");
console.log(
  JSON.stringify(
    {
      uris: { INPUT_FORM_URI, LOGS_URI },
      serializers: {
        receiverKeys: Object.keys(receiverIdea),
        ownerOpen: openOwner,
        ownerClosed: closedOwner,
        senderCommentKeys: Object.keys(senderLive.comments[0]),
        adminCommentKeys: Object.keys(adminLive.comments[0]),
      },
      migrationBytes: migration.length,
    },
    null,
    2
  )
);

const url = process.env.TEST_DATABASE_URL || "";
const allowRemote = process.env.GHOST_ALLOW_REMOTE_DB === "1" && Boolean(url.trim());
const isLocal = /@(127\.0\.0\.1|localhost)[:/]/.test(url);
if (process.env.RUN_GHOST_MODE !== "1" || (!isLocal && !allowRemote)) {
  console.log(
    "SKIP testGhostMode postgres — set RUN_GHOST_MODE=1 and a local TEST_DATABASE_URL (or GHOST_ALLOW_REMOTE_DB=1 with suite schema)"
  );
  process.exit(0);
}

import os from "node:os";
import pg from "pg";
import { openSuiteDatabase } from "./pgSuiteDb.mjs";

/** Isolated schema for remote DBs that already hold live/restored rows (openSuiteDatabase refuses those). */
async function openGhostRemoteSuite(raw) {
  const name = `primus_suite_${randomBytes(6).toString("hex")}`;
  if (!/^primus_suite_[a-f0-9]{12}$/.test(name)) throw new Error("bad suite name");
  const client = new pg.Client({ connectionString: raw });
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${name}`);
  } finally {
    await client.end();
  }
  return {
    name,
    url: raw,
    async drop() {
      const closer = new pg.Client({ connectionString: raw });
      await closer.connect();
      try {
        await closer.query(`DROP SCHEMA IF EXISTS ${name} CASCADE`);
      } finally {
        await closer.end();
      }
    },
  };
}

delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;
console.log("GHOST_PG_START", { isLocal, allowRemote, schemaPrep: true });
const suite = isLocal ? await openSuiteDatabase(url) : await openGhostRemoteSuite(url);
console.log("GHOST_PG_SCHEMA", suite.name);
process.env.DATABASE_URL = suite.url;
process.env.PRIMUS_SCHEMA = suite.name;
process.env.PRIMUS_DATA_DIR = path.join(os.tmpdir(), `primus-ghost-${process.pid}`);
process.env.REQUIRE_AUTH = "true";
process.env.SESSION_SECRET ||= "ghost-test-secret-ghost-test-secret";
process.env.PUBLIC_BASE_URL = "https://example.test";
process.env.SLACK_BOT_TOKEN = "xoxb-test-token";
process.env.MCP_ALLOWED_DOMAINS = "t.test,cavinkare.com";

// --- Postgres integration (isolated PRIMUS_SCHEMA; never drops public tables) ---
const dmLog = [];
const slackMissing = new Set();
const realFetch = globalThis.fetch;
globalThis.fetch = async (u, opts = {}) => {
  const s = String(u || "");
  if (s.includes("users.lookupByEmail")) {
    const email = (new URL(s).searchParams.get("email") || "").toLowerCase();
    if (slackMissing.has(email) || email.endsWith("@noslack.t.test")) {
      return { ok: true, json: async () => ({ ok: false, error: "users_not_found" }) };
    }
    return {
      ok: true,
      json: async () => ({ ok: true, user: { id: "U" + createHash("sha1").update(email).digest("hex").slice(0, 8) } }),
    };
  }
  if (s.includes("conversations.open")) {
    return { ok: true, json: async () => ({ ok: true, channel: { id: "DTEST" } }) };
  }
  if (s.includes("chat.postMessage")) {
    dmLog.push(JSON.parse(String(opts.body || "{}")));
    return { ok: true, json: async () => ({ ok: true }) };
  }
  if (typeof realFetch === "function") return realFetch(u, opts);
  return { ok: false, json: async () => ({}) };
};

const { initDb, query, closeDatabase } = await import("../lib/db.js");
const { callSkillTool } = await import("../lib/skillScreenings.js");
const {
  ensureGhostSchema,
  ghostListRecipients,
  ghostShareIdea,
  ghostVote,
  ghostGetResults,
  ghostForToken,
  closeExpiredGhostRequests,
  remindGhostNonVoters,
} = await import("../lib/ghostMode.js");
const { handleGhostReview } = await import("../lib/ghostReview.js");

try {
await initDb();
for (const t of [
  "sf_ghost_vote",
  "sf_ghost_recipient",
  "sf_ghost_request",
  "sf_filter6",
  "sf_escalation",
  "sf_decision",
  "sf_idea_version",
  "sf_idea_audit",
  "sf_idea",
  "sf_team_choice",
]) {
  await query(`DROP TABLE IF EXISTS ${t} CASCADE`);
}
await query(`DELETE FROM org_roster`).catch(() => {});
await query(`DELETE FROM business_head_teams`).catch(() => {});
await query(`DELETE FROM users WHERE email LIKE '%@t.test'`).catch(() => {});

const U = (id, name, role, team) => ({ id, name, email: `${id}@t.test`, role, team });
const users = {
  owner: U("owner", "Owner Ow", "BM", "R&D"),
  peer: U("peer", "Peer Pe", "BM", "R&D"),
  bh: U("bh", "Head He", "BH FORUM", "R&D"),
  bh2: U("bh2", "Head Two", "BH FORUM", "CIA"),
  bh3: U("bh3", "Head Three", "BH FORUM", "International"),
  admin: U("admin", "Admin Ad", "ADMIN", "CIA"),
};
for (const u of Object.values(users)) {
  await query(`INSERT INTO users (id,name,email,role,team) VALUES ($1,$2,$3,$4,$5)`, [
    u.id,
    u.name,
    u.email,
    u.role,
    u.team,
  ]);
}
await query(`INSERT INTO business_head_teams (email,team) VALUES ('bh@t.test','R&D'),('bh2@t.test','CIA'),('bh3@t.test','International')`);
const ro = (e, n, t, r, m) =>
  query(`INSERT INTO org_roster (email,name,team,org_role,reports_to_email) VALUES ($1,$2,$3,$4,$5)`, [e, n, t, r, m]);
await ro("bh@t.test", "Head He", "R&D", "BUSINESS_HEAD", null);
await ro("bh2@t.test", "Head Two", "CIA", "BUSINESS_HEAD", null);
await ro("bh3@t.test", "Head Three", "International", "BUSINESS_HEAD", null);
await ro("owner@t.test", "Owner Ow", "R&D", "MEMBER", "bh@t.test");
await ro("peer@t.test", "Peer Pe", "R&D", "MEMBER", "bh@t.test");

const sc = (a, b, c, d, e) => Object.fromEntries([a, b, c, d, e].map((s, i) => [`f${i + 1}`, { score: s, reason: `r${i + 1}` }]));
const payload = (o = {}) => ({
  proposition: "Herbal cooling hair oil",
  division: "Personal Care",
  inputValues: { Idea: "x", Category: "Hair Oil" },
  scores: sc(14, 12, 12, 12, 12),
  total: 62,
  verdict: "WATCH",
  biggestGap: "No evidence",
  skillVersion: "ghost-t1",
  reportMarkdown: "# Report\nLooks fine.",
  ...o,
});
const run = (u, n, a) => callSkillTool(u, n, a);
const rejects = async (p, re) => assert.rejects(p, re);

const submitted = await run(users.owner, "submit_idea", payload());
assert.ok(submitted.ideaId);
await ensureGhostSchema();

// Other team's idea — peer cannot see → 403
const otherIdea = await run(users.admin, "submit_idea", {
  ...payload({ proposition: "Other division serum" }),
});
// Admin owns otherIdea; re-tag team so R&D peer cannot see it
await query(`UPDATE sf_idea SET team = 'CIA', owner_email = 'admin@t.test', effective_owner_email = 'admin@t.test' WHERE id = $1`, [
  otherIdea.ideaId,
]);

// 1. Normal user can share an idea they can see; cannot share one they cannot (403)
await ghostListRecipients(users.owner, submitted.ideaId);
await rejects(ghostShareIdea(users.peer, otherIdea.ideaId, ["bh2@t.test"]), /not allowed to see|403/i);
await rejects(ghostListRecipients(users.peer, otherIdea.ideaId), /not allowed to see/i);

// Non-org / non-Slack skipped; all invalid → error, no request
slackMissing.add("missing@t.test");
const beforeReq = (await query(`SELECT COUNT(*)::int AS n FROM sf_ghost_request`))[0].n;
const skipShare = await ghostShareIdea(users.owner, submitted.ideaId, [
  "friend@gmail.com",
  "missing@t.test",
  "bh2@t.test",
]);
assert.ok(skipShare.requestId);
assert.ok(skipShare.skipped.some((s) => s.email === "friend@gmail.com" && s.reason === "not_in_org"));
assert.ok(skipShare.skipped.some((s) => s.email === "missing@t.test" && s.reason === "not_on_slack"));
assert.ok(skipShare.sent.some((s) => s.email === "bh2@t.test"));
await rejects(
  ghostShareIdea(users.owner, submitted.ideaId, ["nobody@gmail.com", "missing@t.test"]),
  /No valid recipients/i
);
assert.equal((await query(`SELECT COUNT(*)::int AS n FROM sf_ghost_request`))[0].n, beforeReq + 1);

// Sender / submitter excluded
await rejects(ghostShareIdea(users.owner, submitted.ideaId, ["owner@t.test"]), /yourself or the idea's submitter/i);
await rejects(ghostShareIdea(users.bh, submitted.ideaId, ["bh@t.test"]), /yourself or the idea's submitter/i);

// Recipient list excludes caller and submitter (optional suggestions; no BH-only filter)
const listed = await ghostListRecipients(users.bh, submitted.ideaId);
const emails = listed.recipients.map((r) => r.email);
assert.ok(!emails.includes("bh@t.test"), "caller excluded");
assert.ok(!emails.includes("owner@t.test"), "submitter excluded");
assert.ok(emails.includes("bh2@t.test") || emails.includes("peer@t.test") || emails.includes("bh3@t.test"));

const listedAdmin = await ghostListRecipients(users.admin, submitted.ideaId);
assert.ok(!listedAdmin.recipients.map((r) => r.email).includes("owner@t.test"));

// Share to two heads
dmLog.length = 0;
const share = await ghostShareIdea(users.bh, submitted.ideaId, ["bh2@t.test", "bh3@t.test"]);
assert.ok(share.requestId);
assert.equal(share.sent.length + (share.failed || []).length, 2);

// Slack DM must not name sender / submitter / team
const dmBlob = JSON.stringify(dmLog);
assert.doesNotMatch(dmBlob, /bh@t\.test|owner@t\.test|Owner Ow|Head He|\bR&D\b/i);
assert.match(dmBlob, /anonymous GO or NO-GO/i);
assert.doesNotMatch(dmBlob, /sender|submitter/i);

const recRows = await query(`SELECT * FROM sf_ghost_recipient WHERE request_id = $1 ORDER BY recipient_email`, [
  share.requestId,
]);
assert.equal(recRows.length, 2);

// Recover tokens from Slack links
const tokens = dmLog
  .map((m) => {
    const text = JSON.stringify(m);
    const hit = /ghost-review\?t=([a-f0-9]{48})/.exec(text);
    return hit?.[1];
  })
  .filter(Boolean);
assert.equal(tokens.length, 2);
const [tokA, tokB] = tokens;

// 2. Receiver payload + page HTML contain none of the banned fields
const viewA = await ghostForToken(tokA);
assertReceiverClean(viewA, "ghostForToken");
const bannedSnippets = ["owner@t.test", "bh@t.test", "Owner Ow", "Head He", "sender_email", "submitterName"];
const viewJson = JSON.stringify(viewA);
for (const s of bannedSnippets) assert.ok(!viewJson.includes(s), `payload leaked ${s}`);

function mockRes() {
  const out = { statusCode: 0, headers: {}, body: "" };
  return {
    out,
    get statusCode() {
      return out.statusCode;
    },
    set statusCode(v) {
      out.statusCode = v;
    },
    setHeader(k, v) {
      out.headers[k] = v;
    },
    end(b) {
      out.body = String(b || "");
    },
  };
}
const resGet = mockRes();
const handled = await handleGhostReview(
  { method: "GET", url: `/ghost-review?t=${tokA}` },
  resGet
);
assert.equal(handled, true);
assert.equal(resGet.out.statusCode, 200);
assert.match(resGet.out.body, /Ghost Mode review/);
assert.match(resGet.out.body, /Your identity is hidden from other reviewers/);
assert.doesNotMatch(resGet.out.body, /owner@t\.test|bh@t\.test|Owner Ow|Head He|sender_email/i);
assert.doesNotMatch(resGet.out.body, /<title>[^<]*(Owner|Head He|R&amp;D|bh@)/i);

// 3. Comment under 10 chars refused; second vote refused; expired refused
await rejects(ghostVote({ token: tokA, vote: "GO", comment: "short" }), /at least 10/i);
await ghostVote({ token: tokA, vote: "GO", comment: "Enough detail for a GO." });
await rejects(ghostVote({ token: tokA, vote: "NO-GO", comment: "Trying to change my mind now." }), /already voted/i);

// 7. Token for one recipient does not work for another (vote already bound; other token is separate)
await ghostVote({ token: tokB, vote: "NO-GO", comment: "Not ready for market yet." });
await rejects(ghostVote({ token: tokA, vote: "NO-GO", comment: "Cross-token abuse attempt." }), /already voted|not valid/i);

// Cross: forge by using bh3's token against bh2 identity path should still be one-time per token
const forged = randomBytes(24).toString("hex");
await rejects(ghostVote({ token: forged, vote: "GO", comment: "Enough detail for a GO." }), /not valid/i);

// Owner / sender cannot vote via identity
await rejects(
  ghostVote({ user: users.owner, requestId: share.requestId, vote: "GO", comment: "Enough detail for a GO." }),
  /not a recipient|cannot vote/i
);
await rejects(
  ghostVote({ user: users.bh, requestId: share.requestId, vote: "GO", comment: "Enough detail for a GO." }),
  /not a recipient|cannot vote|already/i
);

// 4. Owner sees counts only after close; sender and Admin see live counts + comments
const ownerPending = await ghostGetResults(users.owner, submitted.ideaId);
assert.equal(ownerPending.pending, true);
assert.equal(ownerPending.comments, undefined);

const senderLiveResults = await ghostGetResults(users.bh, submitted.ideaId);
assert.equal(senderLiveResults.go + senderLiveResults.nogo, 2);
assert.ok(Array.isArray(senderLiveResults.comments));
assert.equal(senderLiveResults.comments[0].voterEmail, undefined);
assert.equal(senderLiveResults.comments[0].voterName, undefined);

const adminResults = await ghostGetResults(users.admin, submitted.ideaId);
assert.ok(adminResults.comments.some((c) => c.voterName || c.voterEmail));

await rejects(ghostGetResults(users.peer, submitted.ideaId), /Nothing to see/i);

// Close and re-check owner
await query(`UPDATE sf_ghost_request SET status = 'CLOSED', closed_at = NOW() WHERE request_id = $1`, [
  share.requestId,
]);
const ownerClosed = await ghostGetResults(users.owner, submitted.ideaId);
assert.equal(ownerClosed.go + ownerClosed.nogo, 2);
assert.equal(ownerClosed.comments, undefined);

// 6. Votes cannot be updated or deleted by the app role (trigger and/or REVOKE)
await assert.rejects(
  () => query(`UPDATE sf_ghost_vote SET vote = 'NO-GO' WHERE request_id = $1`, [share.requestId]),
  /locked|cannot|permission denied/i
);
await assert.rejects(
  () => query(`DELETE FROM sf_ghost_vote WHERE request_id = $1`, [share.requestId]),
  /locked|cannot|permission denied/i
);

// Expired request refuses votes
const share2 = await ghostShareIdea(users.admin, submitted.ideaId, ["bh2@t.test"]);
await query(`UPDATE sf_ghost_request SET expires_at = NOW() - INTERVAL '1 minute' WHERE request_id = $1`, [
  share2.requestId,
]);
const tokExpired = (() => {
  const hit = dmLog
    .slice()
    .reverse()
    .map((m) => /ghost-review\?t=([a-f0-9]{48})/.exec(JSON.stringify(m))?.[1])
    .find(Boolean);
  return hit;
})();
assert.ok(tokExpired);
await rejects(ghostVote({ token: tokExpired, vote: "GO", comment: "Enough detail for a GO." }), /expired/i);
const closed = await closeExpiredGhostRequests(new Date());
assert.ok(closed.closed >= 1);

// 12h reminder path: open request older than 12h, non-voter gets reminded_at set
dmLog.length = 0;
const share3 = await ghostShareIdea(users.admin, submitted.ideaId, ["bh3@t.test"]);
await query(`UPDATE sf_ghost_request SET created_at = NOW() - INTERVAL '13 hours' WHERE request_id = $1`, [
  share3.requestId,
]);
const reminded = await remindGhostNonVoters(new Date());
assert.ok(reminded.reminded >= 1);
const remRow = (
  await query(`SELECT reminded_at FROM sf_ghost_recipient WHERE request_id = $1 AND recipient_email = $2`, [
    share3.requestId,
    "bh3@t.test",
  ])
)[0];
assert.ok(remRow?.reminded_at, "12h reminder stamps reminded_at");

// Logs column for Admin is counts only (same ghostVotes summary)
const { listSkillIdeasForWeb } = await import("../lib/skillScreenings.js");
const adminRows = await listSkillIdeasForWeb(users.admin);
const ghostCol = adminRows.find((r) => r.ideaId === submitted.ideaId)?.ghostVotes;
assert.ok(ghostCol);
assert.equal(Object.prototype.hasOwnProperty.call(ghostCol, "voterName"), false);
assert.equal(Object.prototype.hasOwnProperty.call(ghostCol, "comments"), false);
assert.ok(["pending", "closed"].includes(ghostCol.status));

// Audit rows written
const audits = await query(
  `SELECT action FROM sf_idea_audit WHERE idea_id = $1 AND action LIKE 'ghost_%' ORDER BY created_at`,
  [submitted.ideaId]
);
const actions = audits.map((a) => a.action);
assert.ok(actions.includes("ghost_share"));
assert.ok(actions.includes("ghost_view"));
assert.ok(actions.includes("ghost_vote"));
assert.ok(actions.includes("ghost_close"));

// listSkillIdeasForWeb flags — any viewer who can see the idea may share
const bhRows = await listSkillIdeasForWeb(users.bh);
const ownerRows = await listSkillIdeasForWeb(users.owner);
const peerRows = await listSkillIdeasForWeb(users.peer);
assert.equal(bhRows.find((r) => r.ideaId === submitted.ideaId)?.canGhostShare, true);
assert.equal(ownerRows.find((r) => r.ideaId === submitted.ideaId)?.canGhostShare, true);
assert.ok(!peerRows.find((r) => r.ideaId === submitted.ideaId), "peer cannot see teammate's idea");

// Daily share limit: 6th share in a day refused (count existing shares for this sender)
const daySender = users.admin;
const prior = (
  await query(`SELECT COUNT(*)::int AS n FROM sf_ghost_request WHERE sender_email = $1 AND created_at >= NOW() - INTERVAL '1 day'`, [
    "admin@t.test",
  ])
)[0].n;
for (let i = prior; i < 5; i++) {
  await ghostShareIdea(daySender, submitted.ideaId, ["bh2@t.test"]);
}
await rejects(ghostShareIdea(daySender, submitted.ideaId, ["bh2@t.test"]), /at most 5 shares per day/i);

console.log("testGhostMode postgres: OK");
console.log(
  JSON.stringify(
    {
      schema: suite.name,
      shareRequestId: share.requestId,
      reminder: reminded,
      closedExpired: closed,
      adminGhostVotesColumn: ghostCol,
      auditActions: [...new Set(actions)],
    },
    null,
    2
  )
);
} finally {
  try {
    await closeDatabase();
  } catch {
    /* ignore */
  }
  await suite.drop();
}
