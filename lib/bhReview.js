/** Public page behind the Approve and Reject buttons in the Business Head's Slack message.
 *  The long random token in the link is the credential: it was sent only to that Business Head, works once per idea
 *  version, and expires. A GET only shows the request; the decision is recorded by the POST after the comment is typed. */
import { decideEscalation, escalationForToken } from "./skillScreenings.js";

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const CSS = `body{margin:0;background:#faf8f3;color:#222;font:15px/1.5 system-ui,Segoe UI,sans-serif}main{max-width:620px;margin:24px auto;padding:0 16px}
.card{background:#fff;border:1px solid #d9d2c3;border-radius:12px;padding:18px 20px;margin-bottom:14px}h1{font-size:19px;margin:0 0 4px}h2{font-size:15px;margin:0 0 6px}
dl{display:grid;grid-template-columns:130px 1fr;gap:6px 12px;margin:10px 0}dt{color:#6b6558}dd{margin:0;font-weight:600}
textarea{width:100%;min-height:90px;border:1px solid #d9d2c3;border-radius:8px;padding:8px;font:inherit;box-sizing:border-box}
.row{display:flex;gap:10px;margin-top:10px}button{flex:1;border:0;border-radius:9px;padding:11px;font:600 15px system-ui;color:#fff;cursor:pointer}
.ok{background:#1f7a3d}.no{background:#b3261e}.mu{color:#6b6558;font-size:13px}.msg{padding:10px 12px;border-radius:8px;background:#f4f1ea}.err{background:#fde8e6;color:#8c1d18}`;

const page = (body) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>6 Filters Test - exception request</title><style>${CSS}</style></head><body><main>${body}</main></body></html>`;

function send(res, status, html) {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(html);
}

function summaryCard(e) {
  return `<div class="card"><h1>${esc(e.proposition)}</h1><div class="mu">Exception request from ${esc(e.requestedBy)}, version ${esc(e.version)}</div>
<dl><dt>Team</dt><dd>${esc(e.team || "-")}</dd><dt>Division</dt><dd>${esc(e.division || "-")}</dd><dt>Score</dt><dd>${esc(e.score)}</dd><dt>Skill verdict</dt><dd>${esc(e.verdict)}</dd>
<dt>Biggest gap</dt><dd>${esc(e.biggestGap || "-")}</dd><dt>Filter in dispute</dt><dd>${esc(e.filter || "ALL")}</dd></dl><h2>Why an exception</h2><div>${esc(e.reason)}</div></div>`;
}

function readForm(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 20000) reject(new Error("too large"));
    });
    req.on("end", () => resolve(Object.fromEntries(new URLSearchParams(raw))));
    req.on("error", reject);
  });
}

export async function handleBhReview(req, res) {
  const url = new URL(req.url || "/", "http://x");
  if (url.pathname !== "/bh-review") return false;
  try {
    if (req.method === "POST") {
      const f = await readForm(req);
      let outcome;
      try {
        outcome = await decideEscalation(f.t, f.d, f.comment);
      } catch (e) {
        const e2 = await escalationForToken(f.t).catch(() => null);
        if (!e2) return send(res, 400, page(`<div class="card msg err">${esc(e.message)}</div>`)), true;
        return send(res, 400, page(`<div class="card msg err">${esc(e.message)}</div>${summaryCard(e2)}${form(f.t, f.d, f.comment)}`)), true;
      }
      send(res, 200, page(`<div class="card"><h1>${outcome.decision === "approved" ? "Approved" : "Rejected"}</h1><p>Your decision on <b>${esc(outcome.proposition)}</b> is recorded. It now shows in the Logs next to the idea. You can close this page.</p></div>`));
      return true;
    }
    if (req.method !== "GET") return send(res, 405, page('<div class="card msg err">Not allowed.</div>')), true;
    const e = await escalationForToken(url.searchParams.get("t"));
    if (!e) return send(res, 404, page('<div class="card msg err">This link is not valid.</div>')), true;
    if (e.decision) {
      return send(res, 200, page(`${summaryCard(e)}<div class="card msg">Already decided: <b>${e.decision.approved ? "Approved" : "Rejected"}</b> by ${esc(e.decision.by)}. Comment: ${esc(e.decision.comment)}</div>`)), true;
    }
    if (e.expired || e.stale) {
      return send(res, 200, page(`${summaryCard(e)}<div class="card msg err">${e.stale ? "This idea has a newer version, so this request is closed." : "This link has expired. Ask the person to send the request again."}</div>`)), true;
    }
    send(res, 200, page(`${summaryCard(e)}${form(url.searchParams.get("t"), url.searchParams.get("d"), "")}`));
    return true;
  } catch (err) {
    send(res, 500, page('<div class="card msg err">Something went wrong. Try the link again.</div>'));
    return true;
  }
}

function form(t, d, comment) {
  const pre = d === "NO-GO" ? "NO-GO" : d === "GO" ? "GO" : "";
  return `<form class="card" method="post" action="/bh-review"><input type="hidden" name="t" value="${esc(t)}"><h2>Your decision${pre ? ": " + (pre === "GO" ? "Approve" : "Reject") : ""}</h2>
<label class="mu" for="c">Comment (required, at least 10 characters). It is saved with the decision and shown to the team.</label>
<textarea id="c" name="comment" required minlength="10">${esc(comment || "")}</textarea>
<div class="row"><button class="ok" type="submit" name="d" value="GO">Approve</button><button class="no" type="submit" name="d" value="NO-GO">Reject</button></div>
<p class="mu">The skill's score does not change. Approve means the exception is granted and the idea goes ahead; Reject means the verdict stands.</p></form>`;
}
