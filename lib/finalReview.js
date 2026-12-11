/** Public page behind Approve / Reject on the Filter 6 final-approval Slack message. */
import { decideFinalApproval, finalApprovalForToken } from "./finalApproval.js";

const esc = (s) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const CSS = `body{margin:0;background:#faf8f3;color:#222;font:15px/1.5 system-ui,Segoe UI,sans-serif}main{max-width:720px;margin:24px auto;padding:0 16px}
.card{background:#fff;border:1px solid #d9d2c3;border-radius:12px;padding:18px 20px;margin-bottom:14px}h1{font-size:19px;margin:0 0 4px}h2{font-size:15px;margin:12px 0 6px}
dl{display:grid;grid-template-columns:140px 1fr;gap:6px 12px;margin:10px 0}dt{color:#6b6558}dd{margin:0;font-weight:600}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{border-bottom:1px solid #e8e2d6;padding:6px 8px;text-align:left;vertical-align:top}th{color:#6b6558;font-weight:600}
textarea{width:100%;min-height:90px;border:1px solid #d9d2c3;border-radius:8px;padding:8px;font:inherit;box-sizing:border-box}
.row{display:flex;gap:10px;margin-top:10px}button{flex:1;border:0;border-radius:9px;padding:11px;font:600 15px system-ui;color:#fff;cursor:pointer}
.ok{background:#1f7a3d}.no{background:#b3261e}.mu{color:#6b6558;font-size:13px}.msg{padding:10px 12px;border-radius:8px;background:#f4f1ea}.err{background:#fde8e6;color:#8c1d18}
.pre{white-space:pre-wrap;word-break:break-word;font:13px/1.45 ui-monospace,Consolas,monospace;margin:0}`;

const page = (body) =>
  `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>6 Filters Test - final approval</title><style>${CSS}</style></head><body><main>${body}</main></body></html>`;

function send(res, status, html) {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(html);
}

function reportCard(e) {
  const s = e.summary || { tests: [], counts: {}, values: [], finalReview: "" };
  const values = (s.values || [])
    .slice(0, 80)
    .map(
      (r) =>
        `<tr><td>${esc(r.name || r.label || r.field || r.path || "—")}</td><td>${esc(r.value ?? r.declared ?? "—")}</td><td>${esc(r.status || r.checkStatus || "—")}</td></tr>`
    )
    .join("");
  const tests = (s.tests || [])
    .map((t) => `<tr><td>${esc(t.name)}</td><td>${esc(t.result)}</td><td>${esc(t.detail)}</td></tr>`)
    .join("");
  return `<div class="card"><h1>${esc(e.proposition)}</h1>
<div class="mu">Final approval after Filter 6 · version ${esc(e.row?.version)}</div>
<dl>
<dt>Division</dt><dd>${esc(e.division || "-")}</dd>
<dt>Submitter</dt><dd>${esc(e.submitter || "-")}</dd>
<dt>Team</dt><dd>${esc(e.team || "-")}</dd>
<dt>Filters 1–5</dt><dd>${esc(e.score)} · ${esc(e.skillVerdict)}</dd>
<dt>Filter 6</dt><dd>${esc(e.filter6Verdict)}</dd>
<dt>Evidence</dt><dd>VERIFIED ${esc(s.counts?.VERIFIED ?? 0)} · CONTRADICTED ${esc(s.counts?.CONTRADICTED ?? 0)} · NOT EVIDENCED ${esc(s.counts?.["NOT EVIDENCED"] ?? 0)}</dd>
</dl>
<h2>Value table</h2>
${values ? `<table><thead><tr><th>Value</th><th>Declared</th><th>Status</th></tr></thead><tbody>${values}</tbody></table>` : `<div class="mu">No value rows were stored in the Filter 6 payload.</div>`}
<h2>Three tests</h2>
<table><thead><tr><th>Test</th><th>Result</th><th>Detail</th></tr></thead><tbody>${tests}</tbody></table>
<h2>Final review</h2>
<pre class="pre">${esc(s.finalReview || "No final review text was stored.")}</pre>
</div>`;
}

function form(t, d, comment) {
  const pre = d === "REJECT" ? "REJECT" : d === "APPROVE" ? "APPROVE" : "";
  return `<form class="card" method="post" action="/final-review"><input type="hidden" name="t" value="${esc(t)}">
<h2>Your decision${pre ? ": " + (pre === "APPROVE" ? "Approve" : "Reject") : ""}</h2>
<label class="mu" for="c">Comment (required, at least 10 characters). It is saved and sent to the submitter.</label>
<textarea id="c" name="comment" required minlength="10">${esc(comment || "")}</textarea>
<div class="row"><button class="ok" type="submit" name="d" value="APPROVE">Approve</button><button class="no" type="submit" name="d" value="REJECT">Reject</button></div>
<p class="mu">This does not change any stored Filter 1–5 score. Approve means the idea may proceed after Filter 6; Reject means it stops here.</p></form>`;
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

export async function handleFinalReview(req, res) {
  const url = new URL(req.url || "/", "http://x");
  if (url.pathname !== "/final-review") return false;
  try {
    if (req.method === "POST") {
      const f = await readForm(req);
      let outcome;
      try {
        outcome = await decideFinalApproval(f.t, f.d, f.comment);
      } catch (e) {
        const e2 = await finalApprovalForToken(f.t).catch(() => null);
        if (!e2) return send(res, 400, page(`<div class="card msg err">${esc(e.message)}</div>`)), true;
        return (
          send(
            res,
            400,
            page(`<div class="card msg err">${esc(e.message)}</div>${reportCard(e2)}${form(f.t, f.d, f.comment)}`)
          ),
          true
        );
      }
      send(
        res,
        200,
        page(
          `<div class="card"><h1>${outcome.decision === "approved" ? "Approved" : "Rejected"}</h1><p>Your decision on <b>${esc(outcome.proposition)}</b> is recorded. The submitter is notified on Slack when possible. You can close this page.</p></div>`
        )
      );
      return true;
    }
    if (req.method !== "GET") return send(res, 405, page('<div class="card msg err">Not allowed.</div>')), true;
    const e = await finalApprovalForToken(url.searchParams.get("t"));
    if (!e) return send(res, 404, page('<div class="card msg err">This link is not valid.</div>')), true;
    if (e.decision) {
      return (
        send(
          res,
          200,
          page(
            `${reportCard(e)}<div class="card msg">Already decided: <b>${e.decision.approved ? "Approved" : "Rejected"}</b> by ${esc(e.decision.by)}. Comment: ${esc(e.decision.comment)}</div>`
          )
        ),
        true
      );
    }
    if (e.superseded) {
      return send(res, 200, page(`${reportCard(e)}<div class="card msg err">This request was replaced by a newer one.</div>`)), true;
    }
    if (e.expired) {
      return (
        send(
          res,
          200,
          page(
            `${reportCard(e)}<div class="card msg err">This link has expired. Ask the person to send the request again.</div>`
          )
        ),
        true
      );
    }
    send(res, 200, page(`${reportCard(e)}${form(url.searchParams.get("t"), url.searchParams.get("d"), "")}`));
    return true;
  } catch {
    send(res, 500, page('<div class="card msg err">Something went wrong. Try the link again.</div>'));
    return true;
  }
}
