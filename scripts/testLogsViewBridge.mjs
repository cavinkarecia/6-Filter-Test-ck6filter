/** The in-chat page: every button works through the host (tools/call), falls back to the chat message, and says so on screen. */
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { buildLogsPayload, buildHomePayload, LOGS_HTML } from "../lib/skillLogsView.js";

const mk = (i, s, team, by) => ({ ideaId: "i" + i, proposition: "Idea " + i, verdict: s > 60 ? "GO" : s >= 40 ? "WATCH" : "NO-GO", total: s, totalMax: 100, filterScores: [8, 9, 10, 11, 12], submittedBy: by, submittedTeam: team, effectiveOwner: by.toLowerCase() + "@x.com", category: "Hair oils", division: "Personal Care", recordedAt: new Date(i % 2 ? "2025-11-05T05:00:00Z" : "2026-12-02T05:00:00Z").toISOString(), resubmissions: 0, scoreChange: 0, trail: [], verdictBasis: "skill", biggestGap: "F2: margin", mine: i <= 1, skillVerdict: s > 60 ? "GO" : s >= 40 ? "WATCH" : "NO-GO" });
const rows = [mk(0, 70, "PC", "Asha"), mk(1, 30, "R&D", "Ravi"), mk(2, 55, "PC", "Ben"), mk(3, 15, "CC", "Cy"), mk(4, 82, "PC", "Dee")];
const me = { name: "Asha", team: "PC", role: "ADMIN", verified: true, canSeeAll: true };
const logs = (view) => buildLogsPayload({ rows, me, origin: "o", args: { view, limit: 500 }, roster: new Map(), viewerEmail: "asha@x.com" });

async function run(hostMode) {
  const b = await chromium.launch();
  const pg = await b.newPage({ viewport: { width: 900, height: 900 } });
  const errs = []; pg.on("pageerror", (e) => errs.push(String(e)));
  await pg.setContent(LOGS_HTML);
  await pg.evaluate(({ mode, menu, lg, st }) => {
    window.__log = { msgs: [], ctx: [], calls: [], args: [] };
    window.addEventListener("message", (e) => {
      const m = e.data; if (!m || m.jsonrpc !== "2.0" || m.id == null || !m.method) return;
      const reply = (result, error) => window.postMessage(error ? { jsonrpc: "2.0", id: m.id, error } : { jsonrpc: "2.0", id: m.id, result }, "*");
      const txt = (o, isError) => ({ content: [{ type: "text", text: JSON.stringify(o) }], isError: !!isError });
      if (m.method === "ui/initialize") return reply({ hostCapabilities: { message: {}, serverTools: {} } });
      if (m.method === "ui/message") {
        window.__log.msgs.push(m.params);
        if (!Array.isArray(m.params.content)) return reply(null, { code: -32602, message: "content must be an array" });
        return reply({});
      }
      if (m.method === "ui/update-model-context") { window.__log.ctx.push(m.params); return reply({}); }
      if (m.method === "tools/call") {
        window.__log.calls.push(m.params.name);
        if (mode === "nodirect") return reply(null, { code: -32601, message: "Method not found" });
        const a = m.params.arguments || {};
        window.__log.args.push({ n: m.params.name, a });
        if (m.params.name === "escalate_to_business_head") return reply(txt(a.confirm ? { recorded: true, sentTo: [{ name: "Boss", email: "b@x.com" }], failed: [] } : { needsConfirmation: true, businessHeads: [{ name: "Boss", email: "b@x.com" }], alreadySent: null }));
        if (m.params.name === "get_idea") return reply(txt({ version: 2, reportMarkdown: "REPORT BODY" }));
        if (m.params.name === "request_identity_code") return reply(txt({ sent: true }));
        if (m.params.name === "verify_identity_code") return a.code === "123456" ? reply(txt({ verified: true, name: "Asha", team: "PC", email: a.email, identityToken: "tok123" })) : reply(txt({ error: "Invalid email or code." }, true));
        if (m.params.name === "open_home") return reply({ content: [{ type: "text", text: "{}" }], structuredContent: menu });
        if (m.params.name === "open_logs_view") return reply({ content: [{ type: "text", text: "{}" }], structuredContent: a.view === "stats" ? st : lg });
      }
      reply(null, { code: -32601, message: "no" });
    });
  }, { mode: hostMode, menu: buildHomePayload({ me: { name: "Asha", team: "PC", email: "asha@x.com", role: "ADMIN" } }), lg: logs("logs"), st: logs("stats") });
  await pg.evaluate((d) => window.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: d } }, "*"), buildHomePayload({ me: null }));
  await pg.waitForTimeout(300);
  return { b, pg, errs };
}
const wait = (pg, ms = 400) => pg.waitForTimeout(ms);
const text = (pg) => pg.evaluate(() => document.body.innerText);

// 1) host that supports tools/call: everything happens inside the page
{
  const { b, pg, errs } = await run("direct");
  assert.match(await text(pg), /Verify your email/);
  await pg.fill("#em", "asha@x.com"); await pg.click("#vsend"); await wait(pg);
  assert.match(await text(pg), /Code sent on Slack/); assert.ok(await pg.$("#cd"), "code box shown");
  await pg.fill("#cd", "000000"); await pg.click("#vver"); await wait(pg);
  assert.match(await text(pg), /Invalid email or code/);
  await pg.fill("#cd", "123456"); await pg.click("#vver"); await wait(pg);
  assert.match(await text(pg), /Submit an idea/); assert.match(await text(pg), /Verified/);
  const ctx = await pg.evaluate(() => window.__log.ctx.map((c) => c.content[0].text).join("|"));
  assert.match(ctx, /identityToken: tok123/, "token handed to Claude privately");
  await pg.click('[data-go="logs"]'); await wait(pg);
  assert.ok((await pg.$$("tr.row")).length === 5, "logs table shows all ideas");
  // filters: year, month, team, verdict
  await pg.selectOption("#year", "2025"); await wait(pg, 150);
  assert.equal((await pg.$$("tr.row")).length, 2, "year filter");
  await pg.selectOption("#year", ""); await pg.selectOption("#team", "PC"); await wait(pg, 150);
  assert.equal((await pg.$$("tr.row")).length, 3, "team filter");
  await pg.click('[data-p="GO"]'); await wait(pg, 150);
  assert.equal((await pg.$$("tr.row")).length, 2, "verdict pill");
  await pg.click("#ts"); await wait(pg, 500);
  assert.match(await text(pg), /Score distribution/);
  await pg.selectOption("#syear", "2026"); await wait(pg, 150);
  assert.match(await text(pg), /Ideas screened/);
  await pg.selectOption("#smonth", "2026-12"); await wait(pg, 150);
  await pg.click('[data-sv="G"]'); await wait(pg, 150);
  await pg.selectOption("#steam", "CC"); await wait(pg, 150); // nothing matches: must not break
  assert.ok(!errs.length, "no page errors: " + errs.join("|"));
  await pg.click("#tm"); await wait(pg);
  assert.match(await text(pg), /Submit an idea/);
  await pg.click('[data-go="submit"]'); await wait(pg);
  assert.equal(await pg.evaluate(() => window.__log.msgs.length), 0, "Submit opens the form itself, no chat message");
  assert.ok(await pg.$("#sff2"), "form is shown at once");
  assert.ok((await pg.inputValue("#sff0")).length > 0, "verified name is filled");
  assert.equal(await pg.$eval("#sff4", (e) => e.tagName), "SELECT", "Division is a real dropdown");
  assert.ok((await pg.$$eval("#sff4 option", (o) => o.length)) > 10, "Division list has its options");
  await pg.selectOption("#sff4", "__other"); assert.ok(await pg.isVisible("#sff4o"), "Other opens a typing box");
  await pg.fill("#sff4o", "Home Care"); await pg.selectOption("#sff5", "South"); await pg.selectOption("#sff14", "Mature or cluttered category");
  await pg.fill("#sff2", "Test oil");
  assert.equal(await pg.textContent("#sfsend"), "Send");
  await pg.click("#sfsend"); await wait(pg);
  const msgs = await pg.evaluate(() => window.__log.msgs);
  assert.ok(msgs.length === 1 && Array.isArray(msgs[0].content), "Send posts one chat message in the list format");
  const t0 = msgs[0].content[0].text;
  assert.match(t0, /=== 6 FILTERS TEST - INPUT FORM ===/); assert.match(t0, /Proposition name: Test oil/); assert.match(t0, /Division: Home Care/); assert.match(t0, /Launch geography: South/);
  assert.match(t0, /identityToken is tok123/); assert.match(t0, /do not ask me to verify again/);
  assert.equal(await pg.textContent("#sfsend"), "Sent");
  await pg.click("#fback"); await wait(pg); assert.match(await text(pg), /Submit an idea/);

  // escalate an exception to the Business Head, and read a saved report, all inside the page
  await pg.click('[data-go="logs"]'); await wait(pg);
  await pg.click('[data-p="ALL"]'); await pg.selectOption("#team", ""); await wait(pg, 150);
  await pg.click('tr.row[data-id="i1"]'); await wait(pg, 150);
  assert.equal(await pg.$('[data-a="esc"][data-id="i0"]'), null);
  await pg.click('[data-a="esc"]'); await wait(pg);
  assert.match(await text(pg), /Notify Boss \(b@x.com\) on Slack/);
  await pg.click("#esgo"); await wait(pg, 150); assert.match(await text(pg), /at least 10 characters/);
  await pg.selectOption("#esf", "F2"); await pg.fill("#esr", "The margin used the wrong deductions"); await pg.click("#esgo"); await wait(pg);
  const sent = await pg.evaluate(() => window.__log.args.filter((x) => x.n === "escalate_to_business_head").at(-1).a);
  assert.equal(sent.confirm, true); assert.equal(sent.filter, "F2"); assert.equal(sent.identityToken, "tok123"); assert.match(sent.reason, /wrong deductions/);
  assert.match(await text(pg), /Sent on Slack to Boss/);
  await pg.click("#escx"); await wait(pg, 150); assert.match(await text(pg), /Escalated to Boss: waiting/);
  await pg.click('[data-a="view"]'); await wait(pg); assert.match(await text(pg), /REPORT BODY/);
  assert.equal(await pg.evaluate(() => window.__log.msgs.length), 1, "no chat message was needed for escalate or view (only the form Send)");
  assert.ok(!errs.length, "no page errors: " + errs.join("|"));
  await b.close();
}
// 2) host without tools/call: falls back to chat messages, and tells the person
{
  const { b, pg, errs } = await run("nodirect");
  await pg.fill("#em", "asha@x.com"); await pg.click("#vsend"); await wait(pg, 600);
  const msgs = await pg.evaluate(() => window.__log.msgs.map((m) => m.content[0].text));
  assert.ok(msgs.some((t) => /^Verify my email: asha@x.com/.test(t)), "chat fallback for the code");
  assert.ok(await pg.$("#cd"), "code box still shown");
  assert.ok(!errs.length);
  await b.close();
}
console.log("logs view bridge ok");
