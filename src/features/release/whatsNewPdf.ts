// The What's new release notes: the same comparison as the video, laid out as an A4 PDF in the team's release note
// shape (Stories, Tasks, Bugs; one "KEY: what changed" line each) and saved straight from the browser. jsPDF is
// loaded only when a PDF is made, so the page itself stays light.
import { cleanTitle, type WhatsNew, type WhatsNewItem } from "./whatsNewVideo";

// Translated text the PDF prints; {name} placeholders are filled here.
export type NotesText = {
  summary: string;
  stories: string;
  tasks: string;
  bugs: string;
  production: string;
  stage: string;
  generated: string;
  none: string;
  page: string;
};

const MARGIN = 18;
const INK = "#1f2937";
const MUTED = "#6b7280";
const LINK = "#2563eb";
const BODY = 10;
const LINE = BODY * 0.5;

export async function downloadReleaseNotes(data: WhatsNew, text: NotesText, fileName: string) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const width = doc.internal.pageSize.getWidth();
  const height = doc.internal.pageSize.getHeight();
  const inner = width - 2 * MARGIN;
  const repoName = data.repo.split("/")[1] ?? data.repo;
  let y = MARGIN;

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

  // Where it comes from, like the breadcrumb above a release page, then the version as the title.
  font(9, MUTED);
  doc.text(plain(`${data.repo}  ·  ${text.production} ${data.production.label} -> ${text.stage} ${data.stage.label}  ·  ${fill(text.generated, { date: new Date().toLocaleDateString() })}`), MARGIN, y);
  y += 10;
  font(20, "#111827", "bold");
  for (const line of doc.splitTextToSize(plain(`[${repoName}] ${data.stage.label}`), inner) as string[]) {
    doc.text(line, MARGIN, y);
    y += 8;
  }
  y += 4;
  font(13, "#111827", "bold");
  doc.text(plain(text.summary), MARGIN, y);
  y += 4;

  // Stories are features, Tasks improvements and maintenance, Bugs fixes. A release PR (dev into main) only
  // repeats the PRs it carries, so it is left out.
  const items = data.items.filter((item) => !(item.kind === "chore" && /^(dev|develop|stage|stg|release)$/i.test(item.head)));
  const sections: [string, string, WhatsNewItem[]][] = [
    [text.stories, "#16a34a", items.filter((item) => item.kind === "feature")],
    [text.tasks, "#2563eb", items.filter((item) => item.kind === "improvement" || item.kind === "chore")],
    [text.bugs, "#dc2626", items.filter((item) => item.kind === "fix")]
  ];

  if (!items.length) {
    y += 8;
    font(BODY, MUTED);
    doc.text(plain(text.none), MARGIN, y);
  }

  for (const [title, color, list] of sections) {
    if (!list.length) continue;
    room(10 + 2 * LINE);
    y += 6;
    font(12, color, "bold");
    doc.text(plain(title), MARGIN, y);
    y += 7;
    for (const item of list) entry(item);
  }

  // "KEY: description": the key links to the pull request and the description runs on after it, wrapping under it.
  function entry(item: WhatsNewItem) {
    const issue = issueKey(item);
    const key = issue ?? `#${item.number}`;
    const description = describe(item, issue);
    font(BODY, LINK);
    const keyWidth = doc.getTextWidth(key) + 0.4;
    font(BODY, INK);
    const lines = wrap(`: ${description}`, inner - keyWidth, inner);
    room(lines.length * LINE + 1.5);
    font(BODY, LINK);
    doc.textWithLink(key, MARGIN, y, { url: item.url });
    doc.setDrawColor(LINK);
    doc.setLineWidth(0.2);
    doc.line(MARGIN, y + 0.7, MARGIN + keyWidth - 0.4, y + 0.7);
    font(BODY, INK);
    lines.forEach((line, n) => {
      doc.text(line, n === 0 ? MARGIN + keyWidth : MARGIN, y);
      y += LINE;
    });
    y += 1.5;
  }

  // Words into lines in the current font: the first line is narrower, as it follows the key.
  function wrap(value: string, first: number, rest: number) {
    const lines: string[] = [];
    let line = "";
    for (const word of plain(value).split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (!line || doc.getTextWidth(next) <= (lines.length ? rest : first)) line = next;
      else {
        lines.push(line);
        line = word;
      }
    }
    if (line) lines.push(line);
    return lines;
  }

  // Page numbers last, once the page count is known.
  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page);
    font(8, MUTED);
    doc.text(plain(`[${repoName}] ${data.stage.label}`), MARGIN, height - 10);
    doc.text(fill(text.page, { page, pages }), width - MARGIN, height - 10, { align: "right" });
  }

  doc.save(`${fileName}.pdf`);
}

// The ticket a PR is for (IPEXAUDIT-2108), from its title or else its branch.
function issueKey(item: WhatsNewItem) {
  const pattern = /\b[A-Z][A-Z0-9]+-\d+\b/;
  return item.title.match(pattern)?.[0] ?? item.head.toUpperCase().match(pattern)?.[0] ?? null;
}

// What changed, as one sentence: the PR description's first prose, else its title without the key and prefixes.
function describe(item: WhatsNewItem, issue: string | null) {
  const title = cleanTitle(issue ? item.title.replace(new RegExp(`\\[?${issue}\\]?\\s*[:|-]?\\s*`, "i"), "").trim() : item.title);
  const text = (item.summary || title).trim();
  const sentence = text.charAt(0).toUpperCase() + text.slice(1);
  return /[.!?…]$/.test(sentence) ? sentence : `${sentence}.`;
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
