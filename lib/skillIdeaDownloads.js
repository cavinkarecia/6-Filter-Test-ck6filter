/** Server-side downloads for skill screenings (PDF and Excel). The browser only receives a finished file,
 *  so a long report can never freeze the Logs page. Reads the same data the Logs page shows. */
import PDFDocument from "pdfkit";
import * as XLSX from "xlsx";

const latin = (v) =>
  String(v ?? "")
    .replace(/₹/g, "Rs ")
    .replace(/[–—−]/g, "-")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/→/g, "->")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/×/g, "x")
    .replace(/✓/g, "ok")
    .replace(/[•·]/g, "-")
    .replace(/[^\x09\x0a\x0d\x20-\x7e -ÿ]/g, "");
const show = (v) => (v == null || v === "" ? "-" : typeof v === "string" ? v : JSON.stringify(v));
const flat = (v) => (v == null ? "" : typeof v === "object" ? JSON.stringify(v) : v);
export const safeName = (s) => String(s || "idea").trim().replace(/[^\w\-]+/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "").slice(0, 48) || "idea";

/** Letters and digits only, max 40 — for 6F_<slug>_… filenames. */
export function propositionSlug(s) {
  return String(s || "idea").replace(/[^a-zA-Z0-9]+/g, "").slice(0, 40) || "idea";
}

export function fileDate(iso) {
  const t = iso ? new Date(iso).getTime() : Date.now();
  if (isNaN(t)) return new Date().toISOString().slice(0, 10);
  return new Date(t + 19800000).toISOString().slice(0, 10);
}

const resubText = (d) => {
  if (!(d.resubmissions > 0)) return "";
  const ch = d.scoreChange > 0 ? `Score up ${d.scoreChange}` : d.scoreChange < 0 ? `Score down ${Math.abs(d.scoreChange)}` : "Score unchanged";
  return `${ch} after ${d.resubmissions} resubmission${d.resubmissions === 1 ? "" : "s"}`;
};

function newDoc() {
  const doc = new PDFDocument({ size: "A4", margin: 40, bufferPages: true });
  const chunks = [];
  doc.on("data", (c) => chunks.push(c));
  const done = new Promise((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  return { doc, done };
}

function head(doc, d, kind) {
  doc.font("Helvetica").fontSize(8).fillColor("#777").text(latin(`CAVINKARE - 6 FILTERS - ${kind}`), { characterSpacing: 1 });
  doc.moveDown(0.2).font("Helvetica-Bold").fontSize(16).fillColor("#222").text(latin(d.proposition || "Untitled idea"));
  doc.font("Helvetica").fontSize(9).fillColor("#555").text(
    latin(
      [
        d.submittedBy || d.ownerName || "",
        d.submittedTeam || d.team || "",
        d.division || "",
        d.version != null ? `v${d.version}` : "",
        d.recordedAt ? `recorded ${fileDate(d.recordedAt)}` : "",
      ]
        .filter(Boolean)
        .join(" - ")
    )
  );
  doc.moveDown(0.6);
}

function footers(doc, d) {
  const id = d.ideaId || d.id || "";
  const ver = d.version != null ? d.version : "";
  const line = latin(`Generated from the saved record ${id}${ver !== "" ? ` v${ver}` : ""}`);
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.font("Helvetica").fontSize(7).fillColor("#888").text(line, 40, 800, { width: 400, lineBreak: false });
    doc.text(`Page ${i - range.start + 1} of ${range.count}`, 40, 812, { align: "right", width: 515, lineBreak: false });
  }
}

function inputsBody(doc, d) {
  const entries = Object.entries(d.inputs || {});
  if (!entries.length) {
    doc.font("Helvetica").fontSize(10).fillColor("#b3261e").text("Input not stored for this version.");
    return;
  }
  for (const [k, v] of entries) {
    doc.font("Helvetica-Bold").fontSize(9).fillColor("#222").text(latin(k), { continued: false });
    doc.font("Helvetica").fontSize(9).fillColor("#333").text(latin(show(v)), { indent: 10 });
    doc.moveDown(0.25);
  }
}

function scoreBlock(doc, scores) {
  const sc = scores && typeof scores === "object" ? scores : {};
  const names = {
    f1: "F1 Success and growth",
    f2: "F2 Net margin",
    f3: "F3 Price resilience",
    f4: "F4 Future readiness",
    f5: "F5 Revenue potential",
  };
  for (const key of ["f1", "f2", "f3", "f4", "f5"]) {
    const f = sc[key] || {};
    const score = f.score != null ? f.score : "-";
    doc.moveDown(0.25).font("Helvetica-Bold").fontSize(10).fillColor("#222").text(latin(`${names[key]}: ${score}/20`));
    if (f.reason) doc.font("Helvetica").fontSize(9).fillColor("#333").text(latin(f.reason), { indent: 8 });
    if (f.parameters && typeof f.parameters === "object") {
      for (const [pk, pv] of Object.entries(f.parameters).slice(0, 20)) {
        doc.font("Helvetica").fontSize(8).fillColor("#555").text(latin(`${pk}: ${show(pv)}`), { indent: 16 });
      }
    }
  }
}

function outputBody(doc, d) {
  const color = { GO: "#1f7a3d", WATCH: "#b7791f", "NO-GO": "#b3261e" }[d.verdict] || "#333";
  doc.font("Helvetica-Bold").fontSize(24).fillColor(color).text(`${d.verdict || ""}  `, { continued: true });
  doc.fontSize(13).fillColor("#444").text(`${d.total} / ${d.totalMax}`);
  doc.moveDown(0.3).font("Helvetica").fontSize(10).fillColor("#222");
  if (d.routedReason) {
    doc.font("Helvetica-Bold").fontSize(10).fillColor("#b3261e").text(latin(`Cutoff / routing: ${d.routedReason}`));
    doc.moveDown(0.3).font("Helvetica").fontSize(10).fillColor("#222");
  }
  if (d.verdictBasis === "awaiting_business_head") doc.text("Waiting for the Business Head's decision.");
  doc.font("Helvetica-Bold").text("Biggest gap: ", { continued: true }).font("Helvetica").text(latin(d.biggestGap || "none recorded"));
  const fs = d.filterScores || [];
  if (fs.length) doc.moveDown(0.3).text(latin(fs.map((s, i) => `F${i + 1}: ${s}/20`).join("   ")));
  if (d.scores && typeof d.scores === "object") {
    doc.moveDown(0.4);
    scoreBlock(doc, d.scores);
  }
  if (d.resubmissions > 0) {
    doc.moveDown(0.5).font("Helvetica-Bold").fontSize(10).fillColor("#b7791f").text(latin(resubText(d)));
    doc.font("Helvetica").fontSize(9).fillColor("#333").text(latin((d.trail || []).map((t) => `v${t.version}: ${t.total} ${t.verdict}`).join("  ->  ")));
    for (const c of d.changeLog || []) {
      doc.moveDown(0.2).font("Helvetica-Bold").text(latin(`Version ${c.version} (${c.verdict})`));
      doc.font("Helvetica");
      for (const f of c.changedFields || []) {
        doc.text(latin(`${f.field}: ${f.old || "-"} -> ${f.new || "-"}. Reason: ${c.notes?.[f.field] || "none recorded"}`), { indent: 10 });
      }
      if (!(c.changedFields || []).length) doc.text("No input values changed.", { indent: 10 });
    }
  }
  if (d.decision) {
    doc.moveDown(0.4).font("Helvetica-Bold").fontSize(9).fillColor("#222").text(latin(`Business Head decision: ${d.decision.decision} by ${d.decision.by}. ${d.decision.comment || ""}`));
  }
  doc.moveDown(0.6).font("Helvetica-Bold").fontSize(11).fillColor("#222").text("Report");
  doc.font("Helvetica").fontSize(9).fillColor("#222").text(latin(d.reportMarkdown || JSON.stringify(d.scores, null, 2)), { lineGap: 1.5 });
}

async function pdfFor(docs, kind) {
  const { doc, done } = newDoc();
  docs.forEach((d, i) => {
    if (i > 0) doc.addPage();
    head(doc, d, kind === "inputs" ? "ENTERED INPUTS" : "GO / NO-GO OUTPUT");
    if (kind === "inputs") inputsBody(doc, d);
    else outputBody(doc, d);
  });
  // One footer pass after all pages exist (per-doc footers in the loop blew memory on month exports).
  const last = docs[docs.length - 1] || {};
  footers(doc, last);
  doc.end();
  return done;
}

function xlsxFor(docs, single) {
  const wb = XLSX.utils.book_new();
  if (single) {
    const d = docs[0];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Field", "Value"], ...Object.entries(d.inputs || {}).map(([k, v]) => [k, flat(v)])]), "Inputs");
  } else {
    const rows = docs.map((d) => ({
      Proposition: d.proposition, "Submitted by": d.submittedBy, Team: d.submittedTeam, Recorded: d.recordedAt,
      ...Object.fromEntries(Object.entries(d.inputs || {}).map(([k, v]) => [k, flat(v)])),
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), "Inputs");
  }
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
}

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function singlePdfName(one, kind) {
  const slug = propositionSlug(one.proposition);
  const day = fileDate(one.recordedAt);
  if (kind === "inputs") return `6F_${slug}_${day}_Input.pdf`;
  return `6F_${slug}_${day}_Report.pdf`;
}

/** kind: output | inputs | inputs-xlsx | month-output | month-inputs | month-inputs-xlsx */
export async function buildSkillDownload(kind, docs, monthKey = "") {
  if (!docs.length) throw Object.assign(new Error("Nothing to export."), { userFacing: true });
  const month = safeName(monthKey || "month");
  const one = docs[0];
  switch (kind) {
    case "output":
      return { type: "application/pdf", name: singlePdfName(one, "output"), body: await pdfFor([one], "output") };
    case "inputs":
      return { type: "application/pdf", name: singlePdfName(one, "inputs"), body: await pdfFor([one], "inputs") };
    case "inputs-xlsx":
      return { type: XLSX_TYPE, name: `inputs_${safeName(one.proposition)}.xlsx`, body: xlsxFor([one], true) };
    case "month-output":
      return { type: "application/pdf", name: `6-filter-month-${month}-output.pdf`, body: await pdfFor(docs, "output") };
    case "month-inputs":
      return { type: "application/pdf", name: `6-filter-month-${month}-inputs.pdf`, body: await pdfFor(docs, "inputs") };
    case "month-inputs-xlsx":
      return { type: XLSX_TYPE, name: `skill-inputs-${month}.xlsx`, body: xlsxFor(docs, false) };
    default:
      throw Object.assign(new Error("Unknown download."), { userFacing: true });
  }
}

export const BULK_MAX_IDEAS = 25;

/** Rank by score desc (stored totals only — no recomputation). */
export function rankIdeasForBulk(docs) {
  return [...docs].sort((a, b) => {
    const sa = Number(a.total) || 0;
    const sb = Number(b.total) || 0;
    if (sb !== sa) return sb - sa;
    return String(a.proposition || "").localeCompare(String(b.proposition || ""));
  });
}

function fatalLine(d) {
  return String(d.biggestGap || d.routedReason || d.criticalGaps?.[0] || "none recorded").slice(0, 160);
}

function drawSummaryTable(doc, ranked) {
  doc.font("Helvetica").fontSize(8).fillColor("#777").text("CAVINKARE - 6 FILTERS - BULK SUMMARY", { characterSpacing: 1 });
  doc.moveDown(0.2).font("Helvetica-Bold").fontSize(16).fillColor("#222").text(`Bulk report · ${ranked.length} idea${ranked.length === 1 ? "" : "s"}`);
  doc.font("Helvetica").fontSize(9).fillColor("#555").text(`Ranked by stored score · generated ${fileDate(new Date().toISOString())}`);
  doc.moveDown(0.6);
  const cols = [
    { h: "Rank", w: 32 },
    { h: "Proposition", w: 170 },
    { h: "Division", w: 80 },
    { h: "Score", w: 48 },
    { h: "Verdict", w: 48 },
    { h: "Fatal flaw", w: 137 },
  ];
  const x0 = 40;
  let y = doc.y;
  doc.font("Helvetica-Bold").fontSize(8).fillColor("#222");
  let x = x0;
  for (const c of cols) {
    doc.text(c.h, x, y, { width: c.w, lineBreak: false });
    x += c.w;
  }
  y += 14;
  doc.moveTo(x0, y - 2).lineTo(x0 + 515, y - 2).strokeColor("#ccc").stroke();
  doc.font("Helvetica").fontSize(8).fillColor("#222");
  ranked.forEach((d, i) => {
    if (y > 760) {
      doc.addPage();
      y = 40;
    }
    const row = [
      String(i + 1),
      latin(d.proposition || "Untitled"),
      latin(d.division || ""),
      `${d.total ?? "-"} / ${d.totalMax ?? 100}`,
      String(d.verdict || ""),
      latin(fatalLine(d)),
    ];
    x = x0;
    let rowH = 12;
    cols.forEach((c, ci) => {
      const h = doc.heightOfString(row[ci], { width: c.w - 2 });
      if (h > rowH) rowH = h;
    });
    cols.forEach((c, ci) => {
      doc.text(row[ci], x, y, { width: c.w - 2 });
      x += c.w;
    });
    y += rowH + 4;
  });
  doc.y = y + 8;
}

/** Combined PDF: summary page + one Output section per idea (optional Input page after each). */
export async function buildBulkReportPdf(docs, { includeInput = false } = {}) {
  if (!docs.length) throw Object.assign(new Error("Nothing to export."), { userFacing: true });
  if (docs.length > BULK_MAX_IDEAS) throw Object.assign(new Error(`At most ${BULK_MAX_IDEAS} ideas per download.`), { userFacing: true });
  const ranked = rankIdeasForBulk(docs);
  const { doc, done } = newDoc();
  drawSummaryTable(doc, ranked);
  for (const d of ranked) {
    doc.addPage();
    head(doc, d, "GO / NO-GO OUTPUT");
    outputBody(doc, d);
    if (includeInput) {
      doc.addPage();
      head(doc, d, "ENTERED INPUTS");
      inputsBody(doc, d);
    }
  }
  footers(doc, { ideaId: `bulk-${ranked.length}`, version: "" });
  doc.end();
  const day = fileDate(new Date().toISOString());
  return {
    type: "application/pdf",
    name: `6F_Bulk_Report_${day}_${ranked.length}-ideas.pdf`,
    body: await done,
  };
}

/** Excel sheet name: first 28 chars of proposition, unique within the workbook. */
export function bulkSheetName(proposition, used) {
  let base = String(proposition || "Idea")
    .replace(/[\\/*?:\[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 28);
  if (!base) base = "Idea";
  let name = base;
  let n = 2;
  while (used.has(name.toLowerCase())) {
    const suffix = `_${n++}`;
    name = (base.slice(0, Math.max(1, 31 - suffix.length)) + suffix).slice(0, 31);
  }
  used.add(name.toLowerCase());
  return name;
}

function ideaSheetRows(d) {
  const names = {
    f1: "F1 Success and growth",
    f2: "F2 Net margin",
    f3: "F3 Price resilience",
    f4: "F4 Future readiness",
    f5: "F5 Revenue potential",
  };
  const rows = [
    ["Field", "Value"],
    ["Proposition", d.proposition || ""],
    ["Division", d.division || ""],
    ["Score", `${d.total ?? ""} / ${d.totalMax ?? 100}`],
    ["Verdict", d.verdict || ""],
    ["Biggest gap / fatal flaw", fatalLine(d)],
    ["Report", d.reportMarkdown || ""],
  ];
  const sc = d.scores && typeof d.scores === "object" ? d.scores : {};
  for (const key of ["f1", "f2", "f3", "f4", "f5"]) {
    const f = sc[key] || {};
    rows.push([names[key], f.score != null ? `${f.score}/20` : "-"]);
    if (f.reason) rows.push([`${names[key]} — what works / needs improvement`, f.reason]);
    if (f.parameters && typeof f.parameters === "object") {
      for (const [pk, pv] of Object.entries(f.parameters)) {
        rows.push([`${names[key]} · ${pk}`, flat(pv)]);
      }
    }
  }
  rows.push(["", ""]);
  rows.push(["Inputs", ""]);
  for (const [k, v] of Object.entries(d.inputs || {})) {
    rows.push([k, flat(v)]);
  }
  return rows;
}

/** Workbook: Summary sheet + one sheet per idea (stored scorecard/report/inputs only). */
export function buildBulkReportXlsx(docs) {
  if (!docs.length) throw Object.assign(new Error("Nothing to export."), { userFacing: true });
  if (docs.length > BULK_MAX_IDEAS) throw Object.assign(new Error(`At most ${BULK_MAX_IDEAS} ideas per download.`), { userFacing: true });
  const ranked = rankIdeasForBulk(docs);
  const wb = XLSX.utils.book_new();
  const summary = [
    ["Rank", "Proposition", "Division", "Score", "Verdict", "Fatal flaw"],
    ...ranked.map((d, i) => [
      i + 1,
      d.proposition || "",
      d.division || "",
      `${d.total ?? ""} / ${d.totalMax ?? 100}`,
      d.verdict || "",
      fatalLine(d),
    ]),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summary), "Summary");
  const used = new Set(["summary"]);
  for (const d of ranked) {
    const name = bulkSheetName(d.proposition, used);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(ideaSheetRows(d)), name);
  }
  const day = fileDate(new Date().toISOString());
  return {
    type: XLSX_TYPE,
    name: `6F_Bulk_Report_${day}.xlsx`,
    body: XLSX.write(wb, { type: "buffer", bookType: "xlsx" }),
  };
}
