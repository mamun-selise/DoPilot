// The What's new video: a timeline of scenes drawn on a 1280×720 canvas. Pure drawing, no React, so the player can
// show it, scrub it and record it frame by frame.

// Mirrors kora/lib/whatsNew.js.
export type WhatsNewKind = "feature" | "fix" | "improvement" | "chore";
export type WhatsNewItem = {
  number: number;
  title: string;
  url: string;
  author: string | null;
  mergedAt: string | null;
  base: string;
  head: string;
  labels: string[];
  additions: number;
  deletions: number;
  changedFiles: number;
  summary: string;
  kind: WhatsNewKind;
};
export type TagRef = { input: string; ref: string; label: string; build: number | null; version: string | null; sha: string | null };
export type WhatsNew = {
  repo: string;
  production: TagRef;
  stage: TagRef;
  status: "ahead" | "behind" | "diverged" | "identical";
  aheadBy: number;
  behindBy: number;
  totalCommits: number;
  changedFiles: number;
  items: WhatsNewItem[];
  commits: { sha: string; title: string; author: string | null; date: string | null }[];
  authors: string[];
};

// Translated text the scenes print; {name} placeholders are filled here.
export type VideoText = {
  kicker: string;
  production: string;
  stage: string;
  stats: string;
  by: string;
  recap: string;
  more: string;
  commits: string;
  outro: string;
  next: string;
  kinds: Record<WhatsNewKind, string>;
};

export type Scene = { duration: number; draw: (ctx: CanvasRenderingContext2D, ms: number) => void };

export const WIDTH = 1280;
export const HEIGHT = 720;
const PAD = 96;
const FONT = 'Inter, "Segoe UI", system-ui, -apple-system, sans-serif';
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const WHITE = "#f8fafc";
const MUTED = "#a5b4d0";
export const KIND_COLOR: Record<WhatsNewKind, string> = { feature: "#60a5fa", fix: "#fbbf24", improvement: "#a78bfa", chore: "#94a3b8" };
const FADE_OUT = 450;

export function buildScenes(data: WhatsNew, items: WhatsNewItem[], text: VideoText): Scene[] {
  const scenes: Scene[] = [intro(data, items, text)];
  items.forEach((item, index) => scenes.push(itemScene(item, index, items.length, text)));
  if (items.length > 1) scenes.push(recap(items, text));
  if (data.commits.length && items.length < 3) scenes.push(commitsScene(data, text));
  scenes.push(outro(data, text));
  return scenes;
}

export const totalDuration = (scenes: Scene[]) => scenes.reduce((sum, scene) => sum + scene.duration, 0);

// Draws the frame at position ms: the shared background, the scene playing then, and the progress bar.
export function drawFrame(ctx: CanvasRenderingContext2D, scenes: Scene[], position: number) {
  const total = totalDuration(scenes);
  background(ctx, position);
  let start = 0;
  for (const scene of scenes) {
    if (position < start + scene.duration || scene === scenes[scenes.length - 1]) {
      const local = Math.min(position - start, scene.duration);
      ctx.save();
      // Every scene but the last fades out; the last holds its final frame.
      ctx.globalAlpha = scene === scenes[scenes.length - 1] ? 1 : clamp((scene.duration - local) / FADE_OUT);
      scene.draw(ctx, local);
      ctx.restore();
      break;
    }
    start += scene.duration;
  }
  ctx.fillStyle = "rgba(255, 255, 255, 0.12)";
  ctx.fillRect(0, HEIGHT - 6, WIDTH, 6);
  ctx.fillStyle = KIND_COLOR.feature;
  ctx.fillRect(0, HEIGHT - 6, (WIDTH * position) / Math.max(1, total), 6);
}

// ---- scenes ----

function intro(data: WhatsNew, items: WhatsNewItem[], text: VideoText): Scene {
  const count = (kind: WhatsNewKind) => items.filter((item) => item.kind === kind).length;
  const stats = fill(text.stats, {
    features: count("feature") + count("improvement"),
    fixes: count("fix"),
    commits: data.totalCommits,
    authors: data.authors.length
  });
  return {
    duration: 4200,
    draw(ctx, ms) {
      const kicker = enter(ms, 0);
      label(ctx, text.kicker.toUpperCase(), PAD, 230 - 20 * (1 - kicker), KIND_COLOR.feature, kicker);

      const title = enter(ms, 250, 700);
      ctx.save();
      ctx.globalAlpha *= title;
      ctx.fillStyle = WHITE;
      ctx.font = `800 76px ${FONT}`;
      ctx.fillText(ellipsize(ctx, data.repo.split("/")[1] ?? data.repo, WIDTH - 2 * PAD), PAD, 320 + 30 * (1 - title));
      ctx.restore();

      const tags = enter(ms, 800);
      const x = PAD + 40 * (1 - tags);
      ctx.save();
      ctx.globalAlpha *= tags;
      const right = tagPill(ctx, text.production, data.production.label, x, 380, MUTED);
      arrow(ctx, right + 22, 412, 60 * enter(ms, 1100, 600));
      tagPill(ctx, text.stage, data.stage.label, right + 104, 380, KIND_COLOR.feature);
      ctx.restore();

      const line = enter(ms, 1500);
      ctx.globalAlpha *= line;
      ctx.fillStyle = MUTED;
      ctx.font = `500 28px ${FONT}`;
      ctx.fillText(stats, PAD, 520 + 16 * (1 - line));
    }
  };
}

function itemScene(item: WhatsNewItem, index: number, count: number, text: VideoText): Scene {
  const color = KIND_COLOR[item.kind];
  return {
    duration: item.summary ? 5600 : 4200,
    draw(ctx, ms) {
      // Accent bar grows down the left edge.
      ctx.fillStyle = color;
      ctx.fillRect(PAD - 36, 150, 6, 380 * enter(ms, 0, 900));

      const head = enter(ms, 0);
      ctx.save();
      ctx.globalAlpha *= head;
      const badgeRight = badge(ctx, text.kinds[item.kind].toUpperCase(), PAD, 150, color);
      ctx.fillStyle = MUTED;
      ctx.font = `600 26px ${MONO}`;
      ctx.fillText(`#${item.number}`, badgeRight + 18, 178);
      ctx.textAlign = "right";
      ctx.font = `600 24px ${FONT}`;
      ctx.fillText(`${index + 1} / ${count}`, WIDTH - PAD, 178);
      ctx.textAlign = "left";
      ctx.restore();

      ctx.font = `800 52px ${FONT}`;
      const titleLines = wrap(ctx, cleanTitle(item.title), WIDTH - 2 * PAD, 3);
      titleLines.forEach((line, n) => {
        const shown = enter(ms, 200 + n * 140, 650);
        ctx.save();
        ctx.globalAlpha *= shown;
        ctx.fillStyle = WHITE;
        ctx.fillText(line, PAD, 270 + n * 64 + 26 * (1 - shown));
        ctx.restore();
      });

      let y = 270 + titleLines.length * 64 + 20;
      if (item.summary) {
        const summary = enter(ms, 900, 700);
        ctx.save();
        ctx.globalAlpha *= summary;
        ctx.fillStyle = MUTED;
        ctx.font = `400 28px ${FONT}`;
        for (const line of wrap(ctx, item.summary, WIDTH - 2 * PAD, 6 - titleLines.length)) {
          ctx.fillText(line, PAD, y + 12 * (1 - summary));
          y += 40;
        }
        ctx.restore();
      }

      const foot = enter(ms, 1400);
      ctx.globalAlpha *= foot;
      ctx.font = `600 24px ${FONT}`;
      let x = PAD;
      if (item.author) {
        ctx.fillStyle = WHITE;
        const by = fill(text.by, { author: `@${item.author}` });
        ctx.fillText(by, x, 640);
        x += ctx.measureText(by).width + 28;
      }
      ctx.fillStyle = "#4ade80";
      const added = `+${item.additions}`;
      ctx.fillText(added, x, 640);
      x += ctx.measureText(added).width + 12;
      ctx.fillStyle = "#f87171";
      const removed = `−${item.deletions}`;
      ctx.fillText(removed, x, 640);
      x += ctx.measureText(removed).width + 28;
      ctx.font = `600 18px ${FONT}`;
      for (const name of item.labels.slice(0, 4)) {
        const right = chip(ctx, name, x, 616);
        if (right > WIDTH - PAD) break;
        x = right + 10;
      }
    }
  };
}

function recap(items: WhatsNewItem[], text: VideoText): Scene {
  const shown = items.slice(0, 7);
  return {
    duration: 3000 + shown.length * 350,
    draw(ctx, ms) {
      const heading = enter(ms, 0);
      label(ctx, text.recap.toUpperCase(), PAD, 140 - 16 * (1 - heading), KIND_COLOR.feature, heading);
      shown.forEach((item, n) => {
        const p = enter(ms, 300 + n * 220, 550);
        const y = 210 + n * 62;
        ctx.save();
        ctx.globalAlpha *= p;
        ctx.fillStyle = KIND_COLOR[item.kind];
        ctx.beginPath();
        ctx.arc(PAD + 9 - 30 * (1 - p), y - 11, 9, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = WHITE;
        ctx.font = `600 32px ${FONT}`;
        ctx.fillText(ellipsize(ctx, cleanTitle(item.title), WIDTH - 2 * PAD - 140), PAD + 36 - 30 * (1 - p), y);
        ctx.fillStyle = MUTED;
        ctx.font = `500 24px ${MONO}`;
        ctx.textAlign = "right";
        ctx.fillText(`#${item.number}`, WIDTH - PAD, y);
        ctx.textAlign = "left";
        ctx.restore();
      });
      if (items.length > shown.length) {
        const more = enter(ms, 300 + shown.length * 220);
        ctx.globalAlpha *= more;
        ctx.fillStyle = MUTED;
        ctx.font = `600 26px ${FONT}`;
        ctx.fillText(fill(text.more, { count: items.length - shown.length }), PAD + 36, 210 + shown.length * 62);
      }
    }
  };
}

function commitsScene(data: WhatsNew, text: VideoText): Scene {
  const shown = data.commits.slice(0, 7);
  return {
    duration: 3000 + shown.length * 300,
    draw(ctx, ms) {
      const heading = enter(ms, 0);
      label(ctx, text.commits.toUpperCase(), PAD, 140 - 16 * (1 - heading), KIND_COLOR.chore, heading);
      shown.forEach((commit, n) => {
        const p = enter(ms, 300 + n * 200, 500);
        const y = 210 + n * 60;
        ctx.save();
        ctx.globalAlpha *= p;
        ctx.fillStyle = MUTED;
        ctx.font = `500 24px ${MONO}`;
        ctx.fillText(commit.sha.slice(0, 7), PAD, y);
        ctx.fillStyle = WHITE;
        ctx.font = `500 30px ${FONT}`;
        ctx.fillText(ellipsize(ctx, commit.title, WIDTH - 2 * PAD - 150), PAD + 150 + 24 * (1 - p), y);
        ctx.restore();
      });
      if (data.commits.length > shown.length) {
        ctx.globalAlpha *= enter(ms, 300 + shown.length * 200);
        ctx.fillStyle = MUTED;
        ctx.font = `600 26px ${FONT}`;
        ctx.fillText(fill(text.more, { count: data.commits.length - shown.length }), PAD + 150, 210 + shown.length * 60);
      }
    }
  };
}

function outro(data: WhatsNew, text: VideoText): Scene {
  return {
    duration: 3400,
    draw(ctx, ms) {
      const big = enter(ms, 0, 800);
      ctx.textAlign = "center";
      ctx.save();
      ctx.globalAlpha *= big;
      ctx.fillStyle = WHITE;
      ctx.font = `800 84px ${FONT}`;
      const scale = 0.9 + 0.1 * big;
      ctx.save();
      ctx.translate(WIDTH / 2, 330);
      ctx.scale(scale, scale);
      ctx.fillText(text.outro, 0, 0);
      ctx.restore();
      ctx.restore();

      const sub = enter(ms, 500);
      ctx.globalAlpha *= sub;
      ctx.fillStyle = KIND_COLOR.feature;
      ctx.font = `600 32px ${FONT}`;
      ctx.fillText(`${data.stage.label}  ·  ${text.next}`, WIDTH / 2, 410 + 12 * (1 - sub));
      ctx.fillStyle = MUTED;
      ctx.font = `500 24px ${FONT}`;
      ctx.fillText(`${data.repo}  ·  ${new Date().toLocaleDateString()}`, WIDTH / 2, 470 + 12 * (1 - sub));
      ctx.textAlign = "left";
    }
  };
}

// ---- drawing helpers ----

function background(ctx: CanvasRenderingContext2D, position: number) {
  const gradient = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT);
  gradient.addColorStop(0, "#0a1430");
  gradient.addColorStop(1, "#162a55");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  // Two soft lights drifting slowly, so a still scene is never a still frame.
  const s = position / 1000;
  glow(ctx, WIDTH * (0.78 + 0.06 * Math.sin(s * 0.5)), HEIGHT * (0.22 + 0.05 * Math.cos(s * 0.4)), 420, "96, 165, 250");
  glow(ctx, WIDTH * (0.15 + 0.05 * Math.cos(s * 0.35)), HEIGHT * (0.85 + 0.04 * Math.sin(s * 0.45)), 360, "167, 139, 250");
}

function glow(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, rgb: string) {
  const light = ctx.createRadialGradient(x, y, 0, x, y, radius);
  light.addColorStop(0, `rgba(${rgb}, 0.22)`);
  light.addColorStop(1, `rgba(${rgb}, 0)`);
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, alpha: number) {
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.fillStyle = color;
  ctx.font = `700 24px ${FONT}`;
  if ("letterSpacing" in ctx) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = "4px";
  ctx.fillText(text, x, y);
  ctx.restore();
}

// A rounded label with a coloured fill; returns its right edge.
function badge(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string) {
  ctx.font = `800 20px ${FONT}`;
  const width = ctx.measureText(text).width + 32;
  ctx.fillStyle = color;
  roundRect(ctx, x, y, width, 40, 20);
  ctx.fill();
  ctx.fillStyle = "#0a1430";
  ctx.fillText(text, x + 16, y + 27);
  return x + width;
}

// An outlined label in the current font; returns its right edge.
function chip(ctx: CanvasRenderingContext2D, text: string, x: number, y: number) {
  const width = ctx.measureText(text).width + 24;
  ctx.strokeStyle = "rgba(165, 180, 208, 0.5)";
  ctx.lineWidth = 1.5;
  roundRect(ctx, x, y, width, 34, 17);
  ctx.stroke();
  ctx.fillStyle = MUTED;
  ctx.fillText(text, x + 12, y + 23);
  return x + width;
}

// A caption over a value in a rounded box; returns its right edge.
function tagPill(ctx: CanvasRenderingContext2D, caption: string, value: string, x: number, y: number, color: string) {
  ctx.font = `700 34px ${FONT}`;
  const shown = ellipsize(ctx, value, 360);
  ctx.font = `600 16px ${FONT}`;
  const captionWidth = ctx.measureText(caption.toUpperCase()).width;
  ctx.font = `700 34px ${FONT}`;
  const width = Math.max(captionWidth, ctx.measureText(shown).width) + 40;
  ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  roundRect(ctx, x, y, width, 76, 14);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.font = `600 16px ${FONT}`;
  ctx.fillText(caption.toUpperCase(), x + 20, y + 26);
  ctx.fillStyle = WHITE;
  ctx.font = `700 34px ${FONT}`;
  ctx.fillText(shown, x + 20, y + 62);
  return x + width;
}

function arrow(ctx: CanvasRenderingContext2D, x: number, y: number, length: number) {
  if (length <= 0) return;
  ctx.strokeStyle = WHITE;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + length, y);
  if (length > 12) {
    ctx.moveTo(x + length - 12, y - 10);
    ctx.lineTo(x + length, y);
    ctx.lineTo(x + length - 12, y + 10);
  }
  ctx.stroke();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + width, y, x + width, y + height, radius);
  ctx.arcTo(x + width, y + height, x, y + height, radius);
  ctx.arcTo(x, y + height, x, y, radius);
  ctx.arcTo(x, y, x + width, y, radius);
  ctx.closePath();
}

// Lines that fit maxWidth in the current font, at most maxLines, the last one cut with an ellipsis.
function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number) {
  const lines: string[] = [];
  let line = "";
  const words = text.split(/\s+/).filter(Boolean);
  for (const [index, word] of words.entries()) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width <= maxWidth || !line) {
      line = next;
      continue;
    }
    lines.push(line);
    line = word;
    if (lines.length === maxLines) {
      lines[maxLines - 1] = ellipsize(ctx, `${lines[maxLines - 1]} ${words.slice(index).join(" ")}`, maxWidth);
      return lines;
    }
  }
  if (line && lines.length < maxLines) lines.push(ellipsize(ctx, line, maxWidth));
  return lines;
}

function ellipsize(ctx: CanvasRenderingContext2D, text: string, maxWidth: number) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let end = text.length;
  while (end > 1 && ctx.measureText(`${text.slice(0, end)}…`).width > maxWidth) end--;
  return `${text.slice(0, end).trimEnd()}…`;
}

// "feat(login): add SSO" reads better on screen as "Add SSO".
export function cleanTitle(title: string) {
  const stripped = title.replace(/^\s*(feat|feature|fix|chore|refactor|perf|docs|style|test|build|ci)(\([^)]*\))?!?:\s*/i, "").replace(/`/g, "").trim();
  return stripped ? stripped.charAt(0).toUpperCase() + stripped.slice(1) : title;
}

// 0 → 1 over length ms starting at delay, eased out.
function enter(ms: number, delay: number, length = 500) {
  const t = clamp((ms - delay) / length);
  return 1 - (1 - t) ** 3;
}

function clamp(value: number) {
  return Math.min(1, Math.max(0, value));
}

function fill(text: string, values: Record<string, string | number>) {
  return text.replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? String(values[name]) : match));
}
