import assert from "node:assert/strict";
import { buildLogsPayload, buildHomePayload, LOGS_HTML, LOGS_URI } from "../lib/skillLogsView.js";
assert.equal(LOGS_URI, "ui://six-filter-test/logs-v32.html");
assert.match(LOGS_HTML, /Stats at a glance/);
assert.match(LOGS_HTML, /Filter strength · marker is the critical line at 10/);
assert.match(LOGS_HTML, /Insights:/);
assert.doesNotMatch(LOGS_HTML, /More breakdowns/);
assert.doesNotMatch(LOGS_HTML, /Recommendation:/);
assert.doesNotMatch(LOGS_HTML, /Top 5 people by ideas screened/);
assert.doesNotMatch(LOGS_HTML, /Needs rescue/);
assert.doesNotMatch(LOGS_HTML, /Insights for you/);
assert.doesNotMatch(LOGS_HTML, /Reality check/);
assert.doesNotMatch(LOGS_HTML, /The two boxes above use every idea you can see/);
assert.match(LOGS_HTML, /No ideas yet/);
assert.match(LOGS_HTML, /function gaugeSvg/);
assert.match(LOGS_HTML, /0 0 1/); // SVG arc flags: large-arc=0, sweep=1 (upper semicircle)
assert.match(LOGS_HTML, /arc\(0,40/);
assert.match(LOGS_HTML, /arc\(40,60/);
assert.match(LOGS_HTML, /arc\(60,100/);
assert.match(LOGS_HTML, /Screening summary/);
assert.match(LOGS_HTML, /Most critical gap/);
assert.match(LOGS_HTML, /Input PDF/);
assert.match(LOGS_HTML, /Output PDF/);
assert.match(LOGS_HTML, /Input not stored/);
assert.match(LOGS_HTML, /Ghost votes/);
assert.match(LOGS_HTML, /Share anonymously/);
assert.match(LOGS_HTML, /Brand or product names can reveal the team/);
assert.match(LOGS_HTML, /ghemails/);
assert.match(LOGS_HTML, /Select all shown/);
assert.match(LOGS_HTML, /Download selected/);
assert.match(LOGS_HTML, /get_bulk_files/);
assert.match(LOGS_HTML, /Include Input page/);
const R = (email, name, team, role, boss) => [email, { email, name, team, orgRole: role, reportsToEmail: boss || null }];
const roster = new Map([
  R("bh@x.com", "Bhavna BH", "PC", "Business Head"), R("tl@x.com", "Tara Lead", "PC", "Team Lead", "bh@x.com"),
  R("a@x.com", "Asha", "PC", "Member", "tl@x.com"), R("b@x.com", "Ben", "PC", "Member", "tl@x.com"),
  R("r@x.com", "Ravi", "R&D", "Member", "bh2@x.com"), R("bh2@x.com", "Other BH", "R&D", "Business Head"),
]);
let n = 0;
const idea = (email, by, team, verdict, total, extra = {}) => ({ ideaId: "i" + n++, proposition: "P" + n, verdict, total, totalMax: 100, filterScores: [8, 9, 10, 11, 12], submittedBy: by, submittedTeam: team, effectiveOwner: email, category: "Hair oils", division: "Personal Care", recordedAt: "2026-12-0" + (1 + (n % 5)) + "T00:00:00Z", resubmissions: 0, scoreChange: 0, trail: [], verdictBasis: "skill", biggestGap: "F2: margin short", ...extra });
const rows = [idea("a@x.com", "Asha", "PC", "GO", 70), idea("a@x.com", "Asha", "PC", "NO-GO", 20), idea("b@x.com", "Ben", "PC", "WATCH", 50, { resubmissions: 2, scoreChange: 12 }), idea("tl@x.com", "Tara Lead", "PC", "NO-GO", 30), idea("r@x.com", "Ravi", "R&D", "NO-GO", 25)];
const sum = (h) => h.reduce((x, k) => x + k.n, 0);
// Business Head sees the whole PC tree plus the R&D person grouped under a team node (division view)
let p = buildLogsPayload({ rows, me: { name: "Bhavna", canSeeAll: false }, origin: "o", args: { view: "stats" }, roster, viewerEmail: "bh@x.com" });
let h = p.stats.hierarchy;
assert.equal(sum(h), 5);
const bh = h.find((x) => x.you); assert.equal(bh.name, "Bhavna BH"); assert.equal(bh.n, 4, "BH rollup = tl + a + b");
assert.equal(bh.kids[0].name, "Tara Lead"); assert.equal(bh.kids[0].n, 4); assert.equal(bh.kids[0].kids.length, 2);
assert.ok(h.some((x) => x.name === "R&D"), "person outside the reporting line grouped under the team");
// Team lead sees only their own subtree
p = buildLogsPayload({ rows: rows.slice(0, 4), me: { name: "Tara", canSeeAll: false }, origin: "o", args: { view: "stats" }, roster, viewerEmail: "tl@x.com" });
assert.equal(p.stats.hierarchy.length, 1); assert.equal(p.stats.hierarchy[0].you, true); assert.equal(p.stats.hierarchy[0].n, 4);
// a contributor sees just themselves
p = buildLogsPayload({ rows: rows.slice(0, 2), me: { name: "Asha", canSeeAll: false }, origin: "o", roster, viewerEmail: "a@x.com" });
assert.equal(p.stats.hierarchy.length, 1); assert.equal(p.stats.hierarchy[0].name, "Asha"); assert.equal(p.stats.hierarchy[0].kids.length, 0);
// admin: roots are the tops of the chains; nothing lost
p = buildLogsPayload({ rows, me: { name: "Admin", canSeeAll: true }, origin: "o", roster, viewerEmail: "admin@x.com" });
assert.equal(sum(p.stats.hierarchy), 5); assert.ok(p.stats.hierarchy.length >= 2);
// idea with a typed name that is not in the roster still appears
p = buildLogsPayload({ rows: [idea("", "Typed Name", "PC", "GO", 65)], me: { canSeeAll: true }, origin: "o", roster, viewerEmail: "x" });
assert.equal(sum(p.stats.hierarchy), 1);
// insights are plain sentences
assert.ok(p.stats.insights.length >= 3 && p.stats.insights.every((x) => typeof x === "string"));
// a reporting loop cannot hang it
const loop = new Map([R("l1@x.com", "L1", "PC", "M", "l2@x.com"), R("l2@x.com", "L2", "PC", "M", "l1@x.com")]);
p = buildLogsPayload({ rows: [idea("l1@x.com", "L1", "PC", "GO", 65)], me: { canSeeAll: true }, origin: "o", roster: loop, viewerEmail: "x" });
assert.equal(sum(p.stats.hierarchy), 1);
assert.equal(buildHomePayload({ me: null }).view, "verify"); assert.equal(buildHomePayload({ me: { name: "A" } }).view, "menu");
// Stats object: empty / one / twenty ideas — totals match payload
const empty = buildLogsPayload({ rows: [], me: { name: "A", canSeeAll: true }, origin: "o", args: { view: "stats" }, roster, viewerEmail: "x" });
assert.equal(empty.stats.total, 0); assert.equal(empty.stats.go, 0); assert.equal(empty.stats.avgScore, 0);
const one = buildLogsPayload({ rows: [idea("a@x.com", "Asha", "PC", "GO", 62)], me: { name: "A", canSeeAll: true }, origin: "o", args: { view: "stats" }, roster, viewerEmail: "x" });
assert.equal(one.stats.total, 1); assert.equal(one.stats.go, 1); assert.equal(one.stats.avgScore, 62); assert.equal(one.stats.filterAvg.length, 5);
const many = [];
for (let i = 0; i < 20; i++) many.push(idea("a@x.com", "Asha", "PC", i % 3 === 0 ? "GO" : i % 3 === 1 ? "WATCH" : "NO-GO", 40 + (i % 50)));
const twenty = buildLogsPayload({ rows: many, me: { name: "A", canSeeAll: true }, origin: "o", args: { view: "stats" }, roster, viewerEmail: "x" });
assert.equal(twenty.stats.total, 20);
assert.equal(twenty.stats.go + twenty.stats.watch + twenty.stats.nogo, 20);
assert.equal(twenty.stats.goRate, Math.round((twenty.stats.go / 20) * 100));
console.log("logs view ok");
