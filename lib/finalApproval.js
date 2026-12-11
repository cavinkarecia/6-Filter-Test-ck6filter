/**
 * Final approval after Filter 6 PASS: Slack DM to Business Head + /final-review page.
 * Platform stores decisions only — no scoring.
 */
import { createHash, randomBytes } from "node:crypto";
import { query } from "./db.js";
import { normalizeEmail } from "./auth.js";
import { MIN_REVIEW_COMMENT } from "./managerReview.js";
import { lookupSlackMemberByEmail, sendSlackBlocksDm } from "./slackAuth.js";

const STATUS = { PENDING: "Pending", APPROVED: "Approved", REJECTED: "Rejected", SUPERSEDED: "Superseded" };
const hashToken = (t) => createHash("sha256").update(String(t || "")).digest("hex");
const newId = (p) => `${p}_${randomBytes(8).toString("hex")}`;
const text = (s, n) => String(s ?? "").trim().slice(0, n);
const escSlack = (t) => String(t ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const FINAL_APPROVAL_STATUS = STATUS;

export async function ensureFinalApprovalSchema() {
  await query(`CREATE TABLE IF NOT EXISTS sf_final_approval (
    id TEXT PRIMARY KEY,
    idea_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    requested_by_email TEXT NOT NULL,
    requested_by_name TEXT NOT NULL DEFAULT '',
    bh_email TEXT NOT NULL,
    bh_name TEXT NOT NULL DEFAULT '',
    token_hash TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'Pending',
    decided_at TIMESTAMPTZ,
    comment TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL
  )`);
  await query(`CREATE INDEX IF NOT EXISTS sf_final_approval_idea_idx ON sf_final_approval (idea_id, created_at DESC)`);
  await query(
    `CREATE UNIQUE INDEX IF NOT EXISTS sf_final_approval_one_pending
     ON sf_final_approval (idea_id) WHERE status = 'Pending'`
  );
}

export function isFilter6Pass(verdict) {
  return String(verdict || "").trim().toUpperCase() === "PASS";
}

/** Pull three tests + evidence counts from the stored Filter 6 payload (flexible shape). */
export function summarizeFilter6Payload(payload = {}) {
  const p = payload && typeof payload === "object" ? payload : {};
  let tests = [];
  if (Array.isArray(p.tests)) tests = p.tests;
  else if (Array.isArray(p.testResults)) tests = p.testResults;
  else {
    for (const key of ["lab", "consumer", "pack", "labPanel", "consumerPanel", "packPanel"]) {
      if (p[key] && typeof p[key] === "object") tests.push({ name: key, ...p[key] });
    }
  }
  tests = tests.slice(0, 3).map((t, i) => ({
    name: text(t.name || t.label || t.title || `Test ${i + 1}`, 80),
    result: text(t.result || t.verdict || t.outcome || t.status || "-", 120),
    detail: text(t.detail || t.summary || t.note || "", 400),
  }));
  while (tests.length < 3) tests.push({ name: `Test ${tests.length + 1}`, result: "—", detail: "" });

  const values = Array.isArray(p.values)
    ? p.values
    : Array.isArray(p.valueTable)
      ? p.valueTable
      : Array.isArray(p.evidence)
        ? p.evidence
        : [];
  const counts = { VERIFIED: 0, CONTRADICTED: 0, "NOT EVIDENCED": 0 };
  for (const row of values) {
    const st = String(row?.status || row?.checkStatus || row?.evidenceStatus || "")
      .trim()
      .toUpperCase()
      .replace(/_/g, " ");
    if (st === "VERIFIED") counts.VERIFIED += 1;
    else if (st === "CONTRADICTED") counts.CONTRADICTED += 1;
    else if (st === "NOT EVIDENCED" || st === "NOT EVIDENCE" || st === "UNEVIDENCED") counts["NOT EVIDENCED"] += 1;
  }
  if (p.counts && typeof p.counts === "object") {
    counts.VERIFIED = Number(p.counts.VERIFIED ?? p.counts.verified ?? counts.VERIFIED) || 0;
    counts.CONTRADICTED = Number(p.counts.CONTRADICTED ?? p.counts.contradicted ?? counts.CONTRADICTED) || 0;
    counts["NOT EVIDENCED"] =
      Number(p.counts["NOT EVIDENCED"] ?? p.counts.NOT_EVIDENCED ?? p.counts.notEvidenced ?? counts["NOT EVIDENCED"]) || 0;
  }

  const finalReview = text(p.finalReview || p.final_review || p.review || p.summary || "", 4000);
  return { tests, counts, values, finalReview, raw: p };
}

export async function latestFilter6(ideaId, version = null) {
  const rows = version
    ? await query(
        `SELECT * FROM sf_filter6 WHERE idea_id = $1 AND version = $2 ORDER BY created_at DESC LIMIT 1`,
        [ideaId, version]
      )
    : await query(`SELECT * FROM sf_filter6 WHERE idea_id = $1 ORDER BY created_at DESC LIMIT 1`, [ideaId]);
  return rows[0] || null;
}

export async function pendingFinalApproval(ideaId) {
  const rows = await query(
    `SELECT * FROM sf_final_approval WHERE idea_id = $1 AND status = 'Pending' ORDER BY created_at DESC LIMIT 1`,
    [ideaId]
  );
  return rows[0] || null;
}

export async function latestFinalApproval(ideaId) {
  const rows = await query(
    `SELECT * FROM sf_final_approval WHERE idea_id = $1 AND status IN ('Pending','Approved','Rejected')
     ORDER BY CASE status WHEN 'Pending' THEN 0 WHEN 'Approved' THEN 1 ELSE 2 END, created_at DESC LIMIT 1`,
    [ideaId]
  );
  // Prefer Pending if any; else most recent decided
  const pending = await pendingFinalApproval(ideaId);
  if (pending) return pending;
  const decided = await query(
    `SELECT * FROM sf_final_approval WHERE idea_id = $1 AND status IN ('Approved','Rejected') ORDER BY decided_at DESC NULLS LAST, created_at DESC LIMIT 1`,
    [ideaId]
  );
  return decided[0] || null;
}

export function finalApprovalSummary(row) {
  if (!row) return null;
  return {
    status: row.status,
    by: row.status === STATUS.PENDING ? row.bh_name || row.bh_email : row.bh_name || row.bh_email,
    bhEmail: row.bh_email,
    requestedBy: row.requested_by_name || row.requested_by_email,
    comment: row.comment || "",
    at: row.decided_at || row.created_at,
    version: row.version,
  };
}

function parseScores(scoresJson) {
  try {
    return JSON.parse(scoresJson || "{}");
  } catch {
    return {};
  }
}

export function finalApprovalBlocks({
  idea,
  ver,
  submitter,
  f6Verdict,
  summary,
  requestedBy,
  head,
  linkApprove,
  linkReject,
}) {
  const scores = parseScores(ver.scores_json);
  const fLine = ["f1", "f2", "f3", "f4", "f5"]
    .map((k, i) => `F${i + 1}: ${scores?.[k]?.score ?? "—"}`)
    .join(" · ");
  const testsLine = summary.tests.map((t) => `${t.name}: ${t.result}`).join(" · ");
  const countsLine = `VERIFIED ${summary.counts.VERIFIED} · CONTRADICTED ${summary.counts.CONTRADICTED} · NOT EVIDENCED ${summary.counts["NOT EVIDENCED"]}`;
  const f = (label, value) => ({ type: "mrkdwn", text: `*${label}*\n${escSlack(value || "-")}` });
  return [
    { type: "header", text: { type: "plain_text", text: "Final approval after Filter 6" } },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `Hi ${escSlack(head.name || "there")}, *${escSlack(requestedBy)}* asks for final approval on *${escSlack(idea.proposition)}* after Filter 6 PASS.`,
      },
    },
    {
      type: "section",
      fields: [
        f("Division", idea.division),
        f("Submitter", submitter),
        f("Team", idea.team),
        f("Filters 1–5", `${ver.total} / ${ver.total_max} · ${ver.verdict}`),
        f("Filter scores", fLine),
        f("Filter 6", f6Verdict),
      ],
    },
    { type: "section", text: { type: "mrkdwn", text: `*Three tests*\n${escSlack(testsLine)}` } },
    { type: "section", text: { type: "mrkdwn", text: `*Evidence counts*\n${escSlack(countsLine)}` } },
    {
      type: "actions",
      elements: [
        { type: "button", style: "primary", text: { type: "plain_text", text: "Approve" }, url: linkApprove },
        { type: "button", style: "danger", text: { type: "plain_text", text: "Reject" }, url: linkReject },
      ],
    },
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: "Each button opens the full Filter 6 report. Add a comment of at least 10 characters. The link works for 14 days and only once.",
        },
      ],
    },
  ];
}

/**
 * @param {object} ctx - idea, ver, f6, user, me, heads from skillScreenings
 */
export async function sendFinalReportToBusinessHead(ctx) {
  await ensureFinalApprovalSchema();
  const { idea, ver, f6, user, me, heads, confirm, resend, publicBase } = ctx;
  if (!isFilter6Pass(f6.verdict)) {
    const err = new Error("Final approval is only for ideas with a recorded Filter 6 PASS.");
    err.status = 400;
    throw err;
  }
  const payload = (() => {
    try {
      return JSON.parse(f6.payload_json || "{}");
    } catch {
      return {};
    }
  })();
  const summary = summarizeFilter6Payload(payload);
  const pending = await pendingFinalApproval(idea.id);
  const card = {
    ideaId: idea.id,
    proposition: idea.proposition,
    version: ver.version,
    filter6Verdict: f6.verdict,
  };
  if (!confirm) {
    return {
      needsConfirmation: true,
      idea: card,
      businessHeads: heads.map((h) => ({ name: h.name, email: h.email })),
      alreadySent: pending
        ? { to: [pending.bh_name || pending.bh_email], at: pending.created_at, status: pending.status }
        : null,
      note:
        "Ask the person to confirm notifying the Business Head on Slack for final approval after Filter 6. " +
        (pending ? "A request is already Pending; send again only if they ask (resend true). " : "") +
        "Then call again with confirm true.",
    };
  }
  if (pending && !resend) {
    const err = new Error(
      "A final approval request is already Pending. Pass resend true only if the person asked to send it again."
    );
    err.status = 400;
    throw err;
  }
  if (pending && resend) {
    await query(`UPDATE sf_final_approval SET status = $2 WHERE id = $1 AND status = 'Pending'`, [
      pending.id,
      STATUS.SUPERSEDED,
    ]);
  }

  const submitter = idea.submitted_name || idea.owner_name || idea.owner_email;
  const requestedBy = String(user.name || me);
  const base = String(publicBase || "").replace(/\/+$/, "");
  const sent = [];
  const failed = [];

  for (const h of heads) {
    const token = randomBytes(24).toString("hex");
    const lk = await lookupSlackMemberByEmail(h.email);
    if (!lk.ok) {
      failed.push({ name: h.name, email: h.email, reason: lk.reason });
      continue;
    }
    const link = (d) => `${base}/final-review?t=${token}&d=${d}`;
    const blocks = finalApprovalBlocks({
      idea,
      ver,
      submitter,
      f6Verdict: f6.verdict,
      summary,
      requestedBy,
      head: h,
      linkApprove: link("APPROVE"),
      linkReject: link("REJECT"),
    });
    const r = await sendSlackBlocksDm(
      lk.member.id,
      `Final approval: ${idea.proposition} (Filter 6 PASS)`,
      blocks
    );
    if (!r.ok) {
      failed.push({ name: h.name, email: h.email, reason: r.error });
      continue;
    }
    try {
      await query(
        `INSERT INTO sf_final_approval
          (id, idea_id, version, requested_by_email, requested_by_name, bh_email, bh_name, token_hash, status, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Pending', NOW() + INTERVAL '14 days')`,
        [newId("fa"), idea.id, ver.version, me, requestedBy, h.email, h.name || "", hashToken(token)]
      );
    } catch (e) {
      if (/unique|duplicate/i.test(String(e?.message))) {
        const err = new Error("A final approval request is already Pending for this idea.");
        err.status = 400;
        throw err;
      }
      throw e;
    }
    sent.push({ name: h.name, email: h.email });
    break; // one BH pending row per idea
  }

  if (!sent.length) {
    const err = new Error(
      "The Slack message could not be delivered (" +
        failed.map((f) => `${f.name || f.email}: ${f.reason}`).join("; ") +
        "). Nothing was recorded."
    );
    err.status = 400;
    throw err;
  }
  return {
    recorded: true,
    idea: card,
    sentTo: sent,
    failed,
    note: "Tell the person who was notified. The decision will show in the Logs as Approved or Rejected.",
  };
}

export async function finalApprovalForToken(token) {
  await ensureFinalApprovalSchema();
  if (!/^[a-f0-9]{48}$/.test(String(token || ""))) return null;
  const rows = await query(`SELECT * FROM sf_final_approval WHERE token_hash = $1`, [hashToken(token)]);
  const row = rows[0];
  if (!row) return null;
  const ideas = await query(`SELECT * FROM sf_idea WHERE id = $1 AND deleted_at IS NULL`, [row.idea_id]);
  const idea = ideas[0];
  if (!idea) return null;
  const vers = await query(`SELECT * FROM sf_idea_version WHERE idea_id = $1 AND version = $2`, [
    idea.id,
    row.version,
  ]);
  const ver = vers[0];
  const f6 = await latestFilter6(idea.id, row.version);
  const payload = (() => {
    try {
      return JSON.parse(f6?.payload_json || "{}");
    } catch {
      return {};
    }
  })();
  const summary = summarizeFilter6Payload(payload);
  const expired = new Date(row.expires_at).getTime() < Date.now();
  const decided = row.status === STATUS.APPROVED || row.status === STATUS.REJECTED;
  return {
    row,
    idea,
    ver,
    f6,
    summary,
    expired,
    superseded: row.status === STATUS.SUPERSEDED,
    decided,
    decision: decided
      ? {
          approved: row.status === STATUS.APPROVED,
          by: row.bh_name || row.bh_email,
          at: row.decided_at,
          comment: row.comment,
        }
      : null,
    proposition: idea.proposition,
    division: idea.division,
    team: idea.team,
    submitter: idea.submitted_name || idea.owner_name || idea.owner_email,
    score: ver ? `${ver.total} / ${ver.total_max}` : "",
    skillVerdict: ver?.verdict || "",
    filter6Verdict: f6?.verdict || "",
  };
}

export async function decideFinalApproval(token, decision, comment, deps = {}) {
  await ensureFinalApprovalSchema();
  const d = String(decision || "").toUpperCase();
  if (d !== "APPROVE" && d !== "REJECT") {
    const err = new Error("Choose Approve or Reject.");
    err.status = 400;
    throw err;
  }
  const c = text(comment, 2000);
  if (c.length < MIN_REVIEW_COMMENT) {
    const err = new Error(`Add a comment of at least ${MIN_REVIEW_COMMENT} characters.`);
    err.status = 400;
    throw err;
  }
  const info = await finalApprovalForToken(token);
  if (!info) {
    const err = new Error("This link is not valid.");
    err.status = 400;
    throw err;
  }
  if (info.superseded) {
    const err = new Error("This request was replaced by a newer one.");
    err.status = 400;
    throw err;
  }
  if (info.decided) {
    const err = new Error("A decision was already recorded for this request.");
    err.status = 400;
    throw err;
  }
  if (info.expired) {
    const err = new Error("This link has expired. Ask the person to send the request again.");
    err.status = 400;
    throw err;
  }

  const status = d === "APPROVE" ? STATUS.APPROVED : STATUS.REJECTED;
  const updated = await query(
    `UPDATE sf_final_approval
     SET status = $2, comment = $3, decided_at = NOW()
     WHERE id = $1 AND status = 'Pending'
     RETURNING *`,
    [info.row.id, status, c]
  );
  if (!updated[0]) {
    const err = new Error("A decision was already recorded for this request.");
    err.status = 400;
    throw err;
  }

  // DM the owner
  const ownerEmail = normalizeEmail(info.idea.owner_email);
  const lookup = deps.lookupSlackMemberByEmail || lookupSlackMemberByEmail;
  const sendDm = deps.sendSlackBlocksDm || sendSlackBlocksDm;
  let ownerNotified = false;
  try {
    const lk = await lookup(ownerEmail);
    if (lk?.ok && lk.member?.id) {
      const verb = status === STATUS.APPROVED ? "approved" : "rejected";
      const textMsg = `Final approval ${verb} for "${info.proposition}": ${c}`;
      const blocks = [
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: `Your idea *${escSlack(info.proposition)}* was *${verb}* by the Business Head after Filter 6.\n*Comment:* ${escSlack(c)}`,
          },
        },
      ];
      const r = await sendDm(lk.member.id, textMsg, blocks);
      ownerNotified = Boolean(r.ok);
    }
  } catch {
    ownerNotified = false;
  }

  return {
    recorded: true,
    decision: status === STATUS.APPROVED ? "approved" : "rejected",
    status,
    proposition: info.proposition,
    ownerNotified,
  };
}
