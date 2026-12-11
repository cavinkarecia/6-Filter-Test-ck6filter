/**
 * Privacy limits for find_similar_ideas and search_graveyard, plus fatalFlaw fallback.
 * Scratch Postgres only (same gate as testSkillScreenings).
 */
import assert from "node:assert/strict";

const url = process.env.TEST_DATABASE_URL || "";
if (process.env.RUN_SKILL_SCREENINGS !== "1" || !/@(127\.0\.0\.1|localhost)[:/]/.test(url)) {
  console.log("SKIP testGraveyardPrivacy — set RUN_SKILL_SCREENINGS=1 and a local TEST_DATABASE_URL");
  process.exit(0);
}
process.env.DATABASE_URL = url;
process.env.REQUIRE_AUTH = "true";
process.env.SESSION_SECRET ||= "test-secret-test-secret-test-secret";

const { initDb, query } = await import("../lib/db.js");
const {
  callSkillTool,
  SKILL_TOOLS,
  SIMILAR_ITEM_KEYS,
  GRAVEYARD_ITEM_KEYS,
  fatalFlawOf,
} = await import("../lib/skillScreenings.js");
const { LOGS_URI, buildLogsPayload, topFatalFlawsThisQuarter, LOGS_HTML } = await import("../lib/skillLogsView.js");
const { INPUT_FORM_URI } = await import("../lib/skillInputForm.js");

assert.equal(LOGS_URI, "ui://six-filter-test/logs-v23.html");
assert.equal(INPUT_FORM_URI, "ui://six-filter-test/input-form-v23.html");
assert.match(LOGS_HTML, /id="tg"/);
assert.match(LOGS_HTML, /Graveyard/);
assert.match(LOGS_HTML, /Top fatal flaws this quarter/);
assert.ok(SKILL_TOOLS.some((t) => t.name === "find_similar_ideas"));
assert.ok(SKILL_TOOLS.some((t) => t.name === "search_graveyard"));

await initDb();
for (const t of ["sf_filter6", "sf_escalation", "sf_decision", "sf_idea_version", "sf_idea", "sf_team_choice", "sf_identity_session"]) {
  await query(`DROP TABLE IF EXISTS ${t} CASCADE`);
}
await query(`DELETE FROM org_roster`);
await query(`DELETE FROM business_head_teams`);
await query(`DELETE FROM users WHERE email LIKE '%@t.test'`);

const U = (id, name, role, team) => ({ id, name, email: `${id}@t.test`, role, team });
const users = {
  owner: U("owner", "Owner Ow", "BM", "R&D"),
  peer: U("peer", "Peer Pe", "BM", "R&D"),
  admin: U("admin", "Admin Ad", "ADMIN", "CIA"),
};
for (const u of Object.values(users)) {
  await query(`INSERT INTO users (id,name,email,role,team) VALUES ($1,$2,$3,$4,$5)`, [u.id, u.name, u.email, u.role, u.team]);
}
await query(`INSERT INTO business_head_teams (email,team) VALUES ('bh@t.test','R&D')`);
await query(`INSERT INTO org_roster (email,name,team,org_role,reports_to_email) VALUES
  ('bh@t.test','Head He','R&D','BUSINESS_HEAD',null),
  ('owner@t.test','Owner Ow','R&D','MEMBER','bh@t.test'),
  ('peer@t.test','Peer Pe','R&D','MEMBER','bh@t.test')`);

const sc = (a, b, c, d, e) => Object.fromEntries([a, b, c, d, e].map((s, i) => [`f${i + 1}`, { score: s, reason: `r${i + 1}` }]));
const payload = (o = {}) => ({
  proposition: "Herbal cooling hair oil",
  division: "Personal Care",
  inputValues: { Idea: "x", Category: "Hair oils", "F1 Benchmark": "Parachute Cooling" },
  scores: sc(12, 10, 8, 14, 6),
  total: 50,
  verdict: "NO-GO",
  biggestGap: "No evidence",
  skillVersion: "t1",
  ...o,
});
const run = (u, n, a) => callSkillTool(u, n, a);

assert.equal(fatalFlawOf({ biggest_gap: "Old gap", fatal_flaw: "" }), "Old gap");
assert.equal(fatalFlawOf({ biggest_gap: "Old gap", fatal_flaw: "Typed flaw" }), "Typed flaw");

const a = await run(users.owner, "submit_idea", payload({ idempotencyKey: "g1", fatalFlaw: "Margin too thin for mass" }));
const b = await run(users.peer, "submit_idea", payload({
  proposition: "Protein hair mask",
  division: "Personal Care",
  inputValues: { Idea: "y", Category: "Hair oils", "F1 Benchmark": "Dove Hair Ritual" },
  scores: sc(10, 10, 10, 10, 10),
  total: 50,
  verdict: "NO-GO",
  biggestGap: "Weak claim",
  fatalFlaw: "Margin too thin for mass",
  idempotencyKey: "g2",
}));
const c = await run(users.owner, "submit_idea", payload({
  proposition: "Milkshake launch",
  division: "Beverages",
  inputValues: { Idea: "z", Category: "Milkshake", "F1 Benchmark": "Winkin Cow" },
  scores: sc(8, 8, 8, 8, 8),
  total: 40,
  verdict: "NO-GO",
  biggestGap: "Category too small",
  // no fatalFlaw — must fall back
  idempotencyKey: "g3",
}));
const d = await run(users.admin, "submit_idea", payload({
  proposition: "GO shampoo",
  division: "Personal Care",
  inputValues: { Idea: "g", Category: "Hair oils", "F1 Benchmark": "Parachute" },
  scores: sc(16, 16, 16, 16, 16),
  total: 80,
  verdict: "GO",
  biggestGap: "",
  fatalFlaw: "Should not appear in graveyard",
  idempotencyKey: "g4",
}));
assert.ok(a.ideaId && b.ideaId && c.ideaId && d.ideaId);

// Identity for the tools
const { issueIdentityToken } = await (async () => {
  // verify_identity_code needs Slack; mint via direct insert into sf_identity_session through the tool path is hard.
  // Use request+verify only if we can stub; instead call with a forged path: open uses actingUser without token for admin.
  // Spec requires identityToken — seed a session row.
  const crypto = await import("node:crypto");
  const token = "tok-privacy-test-0001";
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  await query(
    `INSERT INTO sf_identity_session (token_hash, account_email, verified_email, verified_name, verified_team, expires_at)
     VALUES ($1,$2,$3,$4,$5, NOW() + INTERVAL '12 hours')`,
    [hash, users.admin.email, users.admin.email, users.admin.name, users.admin.team]
  );
  return { issueIdentityToken: () => token };
})();
const tok = issueIdentityToken();

const sim = await run(users.admin, "find_similar_ideas", { identityToken: tok, category: "hair" });
assert.equal(sim.count, 3, "three Hair oils ideas (incl GO)");
assert.ok(sim.bestScore >= 50);
assert.equal(sim.topFlaw, "Margin too thin for mass");
assert.ok(sim.items.length <= 5);
for (const item of sim.items) {
  assert.deepEqual(Object.keys(item).sort(), [...SIMILAR_ITEM_KEYS].sort());
  assert.equal(item.proposition, undefined);
  assert.equal(item.owner, undefined);
  assert.equal(item.team, undefined);
  assert.equal(item.inputValues, undefined);
  assert.equal(item.inputs, undefined);
  assert.ok(!("proposition" in item));
  assert.ok(!("owner" in item) && !("team" in item) && !("inputs" in item));
}

const gy = await run(users.admin, "search_graveyard", { identityToken: tok, query: "margin" });
assert.ok(gy.count >= 2);
assert.ok(gy.items.length <= 10);
for (const item of gy.items) {
  assert.deepEqual(Object.keys(item).sort(), [...GRAVEYARD_ITEM_KEYS].sort());
  assert.ok(!("proposition" in item));
  assert.ok(!("verdict" in item), "graveyard items omit verdict");
  assert.ok(!("owner" in item) && !("team" in item));
}
const gyDiv = await run(users.admin, "search_graveyard", { identityToken: tok, query: "oil", division: "Beverages" });
assert.ok(gyDiv.items.every((x) => x.division === "Beverages"));

const got = await run(users.admin, "get_idea", { ideaId: c.ideaId });
assert.equal(got.fatalFlaw, "Category too small", "older-style NO-GO falls back to biggestGap");
assert.equal(got.biggestGap, "Category too small");

const rows = [
  { verdict: "NO-GO", fatalFlaw: "Margin too thin for mass", recordedAt: new Date().toISOString() },
  { verdict: "NO-GO", fatalFlaw: "Margin too thin for mass", recordedAt: new Date().toISOString() },
  { verdict: "NO-GO", biggestGap: "Category too small", recordedAt: new Date().toISOString() },
  { verdict: "GO", fatalFlaw: "ignore", recordedAt: new Date().toISOString() },
];
const top = topFatalFlawsThisQuarter(rows);
assert.ok(top.items[0].phrase.toLowerCase().includes("margin"));
assert.equal(top.items[0].n, 2);

const ui = buildLogsPayload({
  rows: [
    {
      ideaId: "1",
      proposition: "X",
      verdict: "NO-GO",
      total: 40,
      totalMax: 100,
      filterScores: [8, 8, 8, 8, 8],
      submittedBy: "A",
      submittedTeam: "R&D",
      division: "Personal Care",
      category: "Hair oils",
      recordedAt: new Date().toISOString(),
      biggestGap: "g",
      fatalFlaw: "Margin too thin for mass",
      resubmissions: 0,
      scoreChange: 0,
      trail: [],
      verdictBasis: "skill",
      mine: true,
    },
  ],
  me: { name: "Admin", canSeeAll: true, role: "ADMIN" },
  origin: "https://example.test",
  args: { view: "stats" },
  roster: new Map(),
  viewerEmail: "admin@t.test",
});
assert.ok(ui.stats.topFatalFlaws);
assert.equal(ui.ideas[0].ff, "Margin too thin for mass");

console.log("graveyard privacy ok");
process.exit(0);
