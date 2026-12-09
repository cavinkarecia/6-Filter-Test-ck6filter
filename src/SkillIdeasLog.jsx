import { useEffect, useMemo, useState } from "react";
import { Download, FileDown, Loader2, RefreshCw, Search, Trash2 } from "lucide-react";
import * as XLSX from "xlsx";
import { CATEGORY_GROUPS, rowCategoryGroup } from "../lib/categoryGroup.js";
import { SUBMITTER_DEPARTMENTS } from "../lib/propositionFields.js";

const monthOf = (iso) => (iso ? String(iso).slice(0, 7) : "");
const monthLabel = (k) => {
  const [y, m] = String(k).split("-");
  return y && m ? new Date(Number(y), Number(m) - 1, 1).toLocaleString(undefined, { month: "long", year: "numeric" }) : k;
};
const tone = (s) => (s >= 14 ? "pass" : s >= 10 ? "review" : "fail");
const safe = (s) => String(s || "idea").replace(/[^A-Za-z0-9]+/g, "_").slice(0, 60);
const mgrReview = (r) =>
  r.escalation
    ? r.escalation.status === "pending"
      ? `Escalated to ${(r.escalation.sentTo || []).join(", ")}: waiting`
      : `${r.escalation.status === "approved" ? "Approved" : "Rejected"} by ${r.escalation.decidedBy}${r.escalation.decidedAt ? " on " + String(r.escalation.decidedAt).slice(0, 10) : ""}`
    : r.verdictBasis === "awaiting_business_head" ? "Waiting for business head" : r.verdictBasis && r.verdictBasis !== "skill" ? "Decided by business head" : "Not needed";

const PILLS = [
  { id: "ALL", label: "Ideas submitted" },
  { id: "GO", label: "GO" },
  { id: "NO-GO", label: "NO-GO" },
  { id: "WATCH", label: "WATCH" },
  { id: "BH", label: "Waiting for business head's approval" },
  { id: "RS", label: "Resubmitted" },
];
const trailText = (r) => (r.trail || []).map((t) => `v${t.version} ${t.total} ${t.verdict}`).join(" → ");
const changeText = (r) => {
  const n = r.resubmissions || 0;
  if (!n) return "";
  const d = r.scoreChange || 0;
  const word = d > 0 ? `Score up ${d}` : d < 0 ? `Score down ${Math.abs(d)}` : "Score unchanged";
  return `${word} after ${n} resubmission${n === 1 ? "" : "s"}`;
};

/**
 * Ideas screened with the Claude skill, with the same options and filters as the Proposition log.
 * The server decides what each person can see (own ideas, team lead's team, Business Head's division,
 * Admin all). Only the platform admin gets a Delete button; a delete hides the idea and keeps an audit record.
 */
export default function SkillIdeasLog({ currentUser = null }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("ALL");
  const [scope, setScope] = useState("all");
  const [team, setTeam] = useState("");
  const [person, setPerson] = useState("");
  const [month, setMonth] = useState("");
  const [cat, setCat] = useState("");
  const [busy, setBusy] = useState("");
  const [confirm, setConfirm] = useState(null);
  const [typed, setTyped] = useState("");

  const load = () => {
    setError("");
    fetch("/api/skill-ideas", { credentials: "include" })
      .then((r) => r.json().then((j) => ({ ok: r.ok, j })))
      .then(({ ok, j }) => (ok ? setRows(j.ideas || []) : setError(j.error || "Could not load.")))
      .catch(() => setError("Could not load."));
  };
  useEffect(load, []);

  const isAdmin = String(currentUser?.role || "").trim() === "ADMIN" || (rows || []).some((r) => r.canDelete);
  const myTeams = [currentUser?.team, currentUser?.rosterTeam].map((t) => String(t || "").trim()).filter(Boolean);
  const people = useMemo(() => [...new Set((rows || []).map((r) => r.submittedBy).filter(Boolean))].sort(), [rows]);
  const months = useMemo(() => [...new Set((rows || []).map((r) => monthOf(r.recordedAt)).filter(Boolean))].sort().reverse(), [rows]);
  const groupOf = (r) => rowCategoryGroup({ category: r.category }) || "";

  const base = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (rows || []).filter(
      (r) =>
        (scope === "all" || (scope === "mine" ? r.mine : r.mine || myTeams.includes(r.submittedTeam))) &&
        (!team || r.submittedTeam === team) &&
        (!person || r.submittedBy === person) &&
        (!month || monthOf(r.recordedAt) === month) &&
        (!cat || groupOf(r) === cat) &&
        (!q || [r.proposition, r.submittedBy, r.submittedTeam, r.division, r.category, r.verdict].join(" ").toLowerCase().includes(q))
    );
  }, [rows, query, scope, team, person, month, cat]);

  const counts = useMemo(() => {
    const c = { ALL: base.length, GO: 0, WATCH: 0, "NO-GO": 0, BH: 0, RS: 0 };
    for (const r of base) {
      if (r.resubmissions > 0) c.RS += 1;
      c[r.verdict] = (c[r.verdict] || 0) + 1;
      if (r.verdictBasis === "awaiting_business_head") c.BH += 1;
    }
    return c;
  }, [base]);
  const shown = useMemo(
    () => base.filter((r) => status === "ALL" || (status === "BH" ? r.verdictBasis === "awaiting_business_head" : status === "RS" ? r.resubmissions > 0 : r.verdict === status)),
    [base, status]
  );
  const monthRows = useMemo(() => (month ? shown : []), [shown, month]);
  const filtered = Boolean(query.trim() || team || person || month || cat || status !== "ALL" || scope !== "all");

  const run = async (key, fn) => {
    setBusy(key);
    setError("");
    try { await fn(); } catch (e) { setError(e.message || "Export failed."); } finally { setBusy(""); }
  };
  const save = (wb, name) => XLSX.writeFile(wb, name);
  const summaryRow = (r) => ({
    "Idea ID": r.ideaId, Proposition: r.proposition, "Submitted by": r.submittedBy, Team: r.submittedTeam,
    Division: r.division, Category: r.category, Verdict: r.verdict, Score: r.total, "Out of": r.totalMax,
    F1: r.filterScores?.[0], F2: r.filterScores?.[1], F3: r.filterScores?.[2], F4: r.filterScores?.[3], F5: r.filterScores?.[4],
    "Manager review": mgrReview(r), Version: r.version, Resubmissions: r.resubmissions || 0,
    "First score": r.firstTotal, "Score change": r.scoreChange || 0, "Score trail": trailText(r), Identity: r.identityBasis, Recorded: r.recordedAt,
  });
  const exportExcel = () => run("excel", async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(shown.map(summaryRow)), "Skill screenings");
    save(wb, `skill-screenings-${new Date().toISOString().slice(0, 10)}.xlsx`);
  });
  // Files are built on the server and arrive finished, so a long report cannot freeze this page.
  const serverMonth = (key, kind) => run(key, async () => {
    const res = await fetch("/api/skill-ideas", {
      method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ download: kind, ids: monthRows.map((r) => r.ideaId), month }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Export failed.");
    const blob = await res.blob();
    const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") || "")?.[1] || `6-filter-${kind}-${month}`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  });
  const monthInputsExcel = () => serverMonth("m-xl", "month-inputs-xlsx");
  const monthInputsPdf = () => serverMonth("m-in", "month-inputs");
  const monthOutputPdf = () => serverMonth("m-out", "month-output");
  const dl = (id, kind) => `/api/skill-ideas?id=${encodeURIComponent(id)}&download=${kind}`;

  const doDelete = async () => {
    const r = confirm;
    setBusy(`del-${r.ideaId}`);
    setError("");
    try {
      const res = await fetch(`/api/skill-ideas?id=${encodeURIComponent(r.ideaId)}`, { method: "DELETE", credentials: "include" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Could not delete.");
      setConfirm(null);
      setTyped("");
      load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  };

  const anyBusy = Boolean(busy);
  const spin = (key, icon) => (busy === key ? <Loader2 size={13} className="spin" /> : icon);

  return (
    <section className="log-card" data-testid="skill-ideas-log" style={{ marginBottom: 16 }}>
      <div className="log-card-head">
        <div>
          <p className="mono log-stat-kicker">Screened in Claude (6 Filters skill)</p>
          <h2 className="log-title">Skill screenings</h2>
          <p className="log-sub">
            Every idea screened with the Claude skill is saved here automatically, by who submitted it and their team.
            You see your own ideas; team leads see their team; Business Heads see their division. Only the platform admin can delete an idea.
          </p>
        </div>
        <div className="log-head-actions">
          <button type="button" className="log-btn" onClick={load} disabled={anyBusy}><RefreshCw size={15} /> Refresh</button>
          <button type="button" className="log-btn" onClick={exportExcel} disabled={anyBusy || !shown.length} title="Export matching ideas to Excel">
            {spin("excel", <Download size={15} />)}
            {shown.length && filtered ? `Export Excel (${shown.length})` : "Export Excel"}
          </button>
          {isAdmin ? (
            <>
              <button type="button" className="log-btn" onClick={monthInputsExcel} disabled={anyBusy || !month || !monthRows.length} title={month ? `Export all ${monthLabel(month)} entered inputs to Excel` : "Choose a month first"}>
                {spin("m-xl", <Download size={15} />)} Month Inputs Excel{month ? ` (${monthRows.length})` : ""}
              </button>
              <button type="button" className="log-btn" onClick={monthInputsPdf} disabled={anyBusy || !month || !monthRows.length} title={month ? `Export all ${monthLabel(month)} entered inputs as one PDF` : "Choose a month first"}>
                {spin("m-in", <FileDown size={15} />)} Month Inputs PDF{month ? ` (${monthRows.length})` : ""}
              </button>
              <button type="button" className="log-btn" onClick={monthOutputPdf} disabled={anyBusy || !month || !monthRows.length} title={month ? `Export ${monthLabel(month)} Go/No-Go outputs as one PDF` : "Choose a month first"}>
                {spin("m-out", <FileDown size={15} />)} Month Output PDF
              </button>
            </>
          ) : null}
        </div>
      </div>

      {confirm ? (
        <form className="log-delete-all" onSubmit={(e) => { e.preventDefault(); if (typed === "DELETE") doDelete(); }}>
          <p className="log-sub">
            Delete “{confirm.proposition}” ({confirm.submittedBy}, {confirm.submittedTeam})? It disappears from every view. An audit record is kept.
          </p>
          <label className="log-lock-label">
            Confirmation
            <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} aria-label="Type DELETE" placeholder="Type DELETE" />
          </label>
          <div className="log-delete-all-actions">
            <button type="submit" className="log-btn log-btn-danger" disabled={typed !== "DELETE" || anyBusy}>
              {spin(`del-${confirm.ideaId}`, <Trash2 size={15} />)} Delete idea
            </button>
            <button type="button" className="log-btn" onClick={() => { setConfirm(null); setTyped(""); }}>Cancel</button>
          </div>
        </form>
      ) : null}

      <div className="log-toolbar">
        <label className="log-search">
          <Search size={15} aria-hidden="true" />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name, team, or idea" aria-label="Search name, team, or idea" />
        </label>
        <div className="log-scoped-filters">
          <label><span className="sr-only">View</span>
            <select value={scope} onChange={(e) => setScope(e.target.value)} aria-label="View">
              <option value="mine">Mine</option>
              <option value="team">My team's</option>
              <option value="all">All I can see</option>
            </select>
          </label>
          <label><span className="sr-only">Team-wise ideas</span>
            <select value={team} onChange={(e) => setTeam(e.target.value)} aria-label="Team-wise ideas submitted">
              <option value="">Team-wise ideas — all teams</option>
              {SUBMITTER_DEPARTMENTS.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </label>
          <label><span className="sr-only">Month-wise ideas</span>
            <select value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month-wise ideas submitted">
              <option value="">Month-wise ideas — all months</option>
              {months.map((k) => <option key={k} value={k}>{monthLabel(k)}</option>)}
            </select>
          </label>
          <label><span className="sr-only">Submitter</span>
            <select value={person} onChange={(e) => setPerson(e.target.value)} aria-label="Filter by submitter">
              <option value="">All submitters</option>
              {people.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
          <label><span className="sr-only">Category</span>
            <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Filter by category">
              <option value="">All categories</option>
              {CATEGORY_GROUPS.map((g) => <option key={g} value={g}>{g}</option>)}
            </select>
          </label>
        </div>
        <div className="log-pills" role="tablist" aria-label="Skill screening status filter">
          {PILLS.map((p) => (
            <button key={p.id} type="button" role="tab" aria-selected={status === p.id}
              className={`skill-pill${status === p.id ? " is-active" : ""}`}
              onClick={() => setStatus(status === p.id ? "ALL" : p.id)}>
              {p.label}<span className="mono">{counts[p.id] ?? 0}</span>
            </button>
          ))}
        </div>
        <div className="log-toolbar-meta">
          <span className="mono log-sort">Sorted by last updated</span>
          <div className="log-legend" aria-label="Filter bar colour key">
            <span><i className="tone-pass" /> 14+ of 20</span>
            <span><i className="tone-review" /> 10–13</span>
            <span><i className="tone-fail" /> Below 10</span>
          </div>
        </div>
      </div>

      {error ? <p style={{ color: "#b3261e" }}>{error}</p> : null}
      {rows === null && !error ? <p><Loader2 size={14} className="spin" /> Loading…</p> : null}
      {rows && !shown.length ? (
        <div className="log-empty">{rows.length === 0 ? "No skill-screened ideas yet." : "No rows match this search or filter."}</div>
      ) : null}
      {shown.length ? (
        <div className="log-table-wrap">
          <table className="log-table" aria-rowcount={shown.length}>
            <thead>
              <tr>
                <th>Status</th><th>Proposition</th><th>Team</th><th>Created by</th>
                <th title="Manager review">Mgr review</th><th>Filters</th><th>Submitted</th>
                <th className="log-th-actions">Export</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const when = r.recordedAt ? new Date(r.recordedAt) : null;
                const pct = r.totalMax ? Math.round((r.total / r.totalMax) * 100) : null;
                const group = groupOf(r);
                return (
                  <tr key={r.ideaId} className="log-tr">
                    <td>
                      <div className="log-status-cell">
                        <span className={`research-badge log-verdict used tone-${r.verdict}`}>{r.verdict}</span>
                        {pct != null ? <span className="log-score-chip">Score {pct}%</span> : null}
                        <span className="log-score-chip" data-testid="resubmission-count">
                          {r.resubmissions > 0 ? `${r.resubmissions} resubmission${r.resubmissions === 1 ? "" : "s"}` : "No resubmission"}
                        </span>
                        {r.resubmissions > 0 ? (
                          <span
                            className={`research-badge ${r.scoreChange > 0 ? "incomplete" : ""}`}
                            title={trailText(r)}
                            data-testid="resubmitted-chip"
                          >
                            {changeText(r)}
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td>
                      <div className="log-open log-prop-cell">
                        <span className="log-prop-name">{r.proposition || "Untitled idea"}</span>
                        <span className="log-prop-owner">{r.submittedBy || "—"}</span>
                        {r.category || group ? <span className="log-prop-group">{r.category && group ? `${r.category} · ${group}` : r.category || group}</span> : null}
                      </div>
                    </td>
                    <td className="mono log-dept-cell">
                      <span className="log-dept-team">{r.submittedTeam || "—"}</span>
                      {r.division && r.division !== r.submittedTeam ? <span className="log-dept-division">{r.division}</span> : null}
                    </td>
                    <td>
                      {r.submittedBy || "—"}
                      {r.identityBasis === "verified" ? <span title="Identity confirmed with a Slack code" style={{ color: "#1f7a3d" }}> ✓ verified</span> : (
                        <span className="log-sub" title="Name was typed, not confirmed by a Slack code"> (not verified)</span>
                      )}
                    </td>
                    <td><span className="log-mgr-review">{mgrReview(r)}</span></td>
                    <td>
                      <div className="log-filters-cell">
                        <div className="log-seg" title={(r.filterScores || []).map((s, i) => `F${i + 1}: ${s}/20`).join("  ")}>
                          {(r.filterScores || []).map((s, i) => <span key={i} className={`log-seg-bit tone-${tone(s)}`} />)}
                        </div>
                        <div className="log-stage">{r.total} / {r.totalMax}</div>
                      </div>
                    </td>
                    <td className="mono log-submitted">
                      <span>{when ? when.toLocaleDateString() : ""}</span>
                      <span>{when ? when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : ""}</span>
                    </td>
                    <td className="log-actions-cell">
                      <div className="log-row-actions">
                        <a className="log-export-btn log-export-btn-output" style={{ textDecoration: "none" }} href={dl(r.ideaId, "output")} download title="Download the Go/No-Go output as a PDF">
                          <FileDown size={13} /><span>Output PDF</span>
                        </a>
                        <a className="log-export-btn" style={{ textDecoration: "none" }} href={dl(r.ideaId, "inputs")} download title="Download the entered inputs as a PDF">
                          <FileDown size={13} /><span>Inputs PDF</span>
                        </a>
                        <a className="log-export-btn" style={{ textDecoration: "none" }} href={dl(r.ideaId, "inputs-xlsx")} download title="Download the entered inputs as an Excel file">
                          <Download size={13} /><span>Inputs Excel</span>
                        </a>
                        {r.canDelete ? (
                          <button type="button" className="log-del" title="Delete this idea" disabled={anyBusy} onClick={() => { setConfirm(r); setTyped(""); }}>
                            <Trash2 size={13} /><span>Delete</span>
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
