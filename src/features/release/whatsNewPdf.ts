// The What's new release notes: the same comparison as the video, laid out as an A4 PDF and saved straight from the
// browser. jsPDF is loaded only when a PDF is made, so the page itself stays light.
import { cleanTitle, KIND_COLOR, type WhatsNew, type WhatsNewItem, type WhatsNewKind } from "./whatsNewVideo";

// Translated text the PDF prints; {name} placeholders are filled here.
export type NotesText = {
  title: string;
  production: string;
  stage: string;
  generated: string;
  stats: string;
  by: string;
  merged: string;
  commits: string;
  none: string;
  page: string;
  status: string | null;
  kinds: Record<WhatsNewKind, string>;
};

// Features first, maintenance last.
const ORDER: WhatsNewKind[] = ["feature", "improvement", "fix", "chore"];
const MARGIN = 18;
const NAVY = "#0a1430";
const INK = "#0f172a";
const MUTED = "#64748b";
const RULE = "#e2e8f0";

export async function downloadReleaseNotes(data: WhatsNew, text: NotesText, fileName: string) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const width = doc.internal.pageSize.getWidth();
  const height = doc.internal.pageSize.getHeight();
  const inner = width - 2 * MARGIN;
  let y = 0;

  // Starts a new page when the next block of the given height would run into the footer.
  const room = (needed: number) => {
    if (y + needed <= height - MARGIN - 6) return;
    doc.addPage();
    y = MARGIN;
  };
  const font = (size: number, color: string, style: "normal" | "bold" = "normal") => {
    doc.setFont("helvetica", style);
    doc.setFontSize(size);
    doc.setTextColor(color);
  };
  // Sets the font and returns the value wrapped to the width.
  const write = (value: string, size: number, color: string, style: "normal" | "bold" = "normal", maxWidth = inner) => {
    font(size, color, style);
    return doc.splitTextToSize(plain(value), maxWidth) as string[];
  };
  const lineHeight = (size: number) => size * 0.42;

  // Header band: repository, the two tags, when it was made.
  doc.setFillColor(NAVY);
  doc.rect(0, 0, width, 46, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.setTextColor(KIND_COLOR.feature);
  doc.text(plain(text.title.toUpperCase()), MARGIN, 14);
  doc.setFontSize(22);
  doc.setTextColor("#f8fafc");
  doc.text(plain(data.repo.split("/")[1] ?? data.repo), MARGIN, 25);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(11);
  doc.setTextColor("#a5b4d0");
  doc.text(plain(`${text.production} ${data.production.label}  ->  ${text.stage} ${data.stage.label}`), MARGIN, 33);
  doc.setFontSize(9);
  doc.text(plain(`${data.repo}  ·  ${fill(text.generated, { date: new Date().toLocaleDateString() })}`), MARGIN, 40);
  y = 58;

  const count = (kind: WhatsNewKind) => data.items.filter((item) => item.kind === kind).length;
  const stats = fill(text.stats, {
    prs: data.items.length,
    features: count("feature") + count("improvement"),
    fixes: count("fix"),
    commits: data.totalCommits,
    files: data.changedFiles,
    authors: data.authors.length
  });
  for (const line of write(stats, 10, INK)) {
    doc.text(line, MARGIN, y);
    y += lineHeight(10);
  }
  if (text.status) {
    y += 2;
    for (const line of write(text.status, 9, "#b45309")) {
      doc.text(line, MARGIN, y);
      y += lineHeight(9);
    }
  }
  y += 4;

  if (!data.items.length) {
    doc.text(write(text.none, 10, MUTED), MARGIN, y);
    y += 8;
  }

  for (const kind of ORDER) {
    const items = data.items.filter((item) => item.kind === kind);
    if (!items.length) continue;
    room(24);
    y += 4;
    doc.setFillColor(KIND_COLOR[kind]);
    doc.circle(MARGIN + 1.6, y - 1.4, 1.6, "F");
    font(13, INK, "bold");
    doc.text(plain(`${text.kinds[kind]} (${items.length})`), MARGIN + 6, y);
    y += 3;
    doc.setDrawColor(RULE);
    doc.setLineWidth(0.3);
    doc.line(MARGIN, y, width - MARGIN, y);
    y += 6;
    for (const item of items) entry(item);
  }

  // One pull request: linked title, its summary, then who, when and how big.
  function entry(item: WhatsNewItem) {
    const title = write(`#${item.number}  ${cleanTitle(item.title)}`, 10.5, INK, "bold");
    const summary = item.summary ? write(item.summary, 9, MUTED) : [];
    room((title.length + summary.length + 1) * lineHeight(10.5) + 4);
    font(10.5, INK, "bold");
    title.forEach((line, n) => {
      if (n === 0) doc.textWithLink(line, MARGIN, y, { url: item.url });
      else doc.text(line, MARGIN, y);
      y += lineHeight(10.5);
    });
    if (summary.length) {
      font(9, MUTED);
      for (const line of summary) {
        doc.text(line, MARGIN, y);
        y += lineHeight(9);
      }
    }
    const meta = [
      item.author ? fill(text.by, { author: `@${item.author}` }) : null,
      item.mergedAt ? fill(text.merged, { date: new Date(item.mergedAt).toLocaleDateString() }) : null,
      `+${item.additions} -${item.deletions}`,
      item.labels.length ? item.labels.join(", ") : null
    ].filter(Boolean);
    for (const line of write(meta.join("  ·  "), 8, MUTED)) {
      doc.text(line, MARGIN, y);
      y += lineHeight(8);
    }
    y += 3.5;
  }

  if (data.commits.length) {
    room(20);
    y += 4;
    font(13, INK, "bold");
    doc.text(plain(fill(text.commits, { count: data.commits.length })), MARGIN, y);
    y += 3;
    doc.setDrawColor(RULE);
    doc.line(MARGIN, y, width - MARGIN, y);
    y += 6;
    for (const commit of data.commits) {
      const lines = write(`${commit.title}${commit.author ? `  (${commit.author})` : ""}`, 9, INK, "normal", inner - 18);
      room(lines.length * lineHeight(9) + 2);
      doc.setFont("courier", "normal");
      doc.setTextColor(MUTED);
      doc.text(commit.sha.slice(0, 7), MARGIN, y);
      doc.setFont("helvetica", "normal");
      doc.setTextColor(INK);
      doc.text(lines, MARGIN + 18, y);
      y += lines.length * lineHeight(9) + 1.5;
    }
  }

  // Page numbers last, once the page count is known.
  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(MUTED);
    doc.text(plain(`${data.repo}  ·  ${data.production.label} -> ${data.stage.label}`), MARGIN, height - 10);
    doc.text(fill(text.page, { page, pages }), width - MARGIN, height - 10, { align: "right" });
  }

  doc.save(`${fileName}.pdf`);
}

// The built-in PDF fonts only know Latin-1: common typography is mapped to look-alikes and anything else dropped.
function plain(value: string) {
  return value
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—−]/g, "-")
    .replace(/→/g, "->")
    .replace(/…/g, "...")
    .replace(/`/g, "")
    .replace(/[^\n\x20-\x7e\xa0-\xff]/g, "");
}

function fill(text: string, values: Record<string, string | number>) {
  return text.replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? String(values[name]) : match));
}
