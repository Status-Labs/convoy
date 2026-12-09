// Turns a terminal screen captured with `tmux capture-pane -e -p` into a
// standalone HTML page that looks like a terminal window, for screenshots.sh
// to photograph with headless Chrome. Handles the SGR codes Ink emits: bold,
// dim, italic, underline, inverse, 16/256/true colors, foreground and background.
//
//   tsx scripts/ansi-to-html.ts screen.ansi > screen.html

import { readFileSync } from "node:fs";

const BG = "#0d1117";
const FG = "#d0d7de";
const BASE = [
  "#484f58", "#ff7b72", "#3fb950", "#d29922", "#58a6ff", "#bc8cff", "#39c5cf", "#b1bac4",
  "#6e7681", "#ffa198", "#56d364", "#e3b341", "#79c0ff", "#d2a8ff", "#56d4dd", "#f0f6fc",
];

function color256(n: number): string {
  if (n < 16) return BASE[n]!;
  if (n >= 232) {
    const v = 8 + (n - 232) * 10;
    return `rgb(${v},${v},${v})`;
  }
  const i = n - 16;
  const level = (x: number) => (x === 0 ? 0 : 55 + x * 40);
  return `rgb(${level(Math.floor(i / 36))},${level(Math.floor(i / 6) % 6)},${level(i % 6)})`;
}

interface Style {
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
}

function applySgr(style: Style, params: number[]): Style {
  const s = { ...style };
  for (let i = 0; i < params.length; i++) {
    const p = params[i]!;
    if (p === 0) Object.keys(s).forEach((k) => delete s[k as keyof Style]);
    else if (p === 1) s.bold = true;
    else if (p === 2) s.dim = true;
    else if (p === 3) s.italic = true;
    else if (p === 4) s.underline = true;
    else if (p === 7) s.inverse = true;
    else if (p === 22) s.bold = s.dim = false;
    else if (p === 23) s.italic = false;
    else if (p === 24) s.underline = false;
    else if (p === 27) s.inverse = false;
    else if (p >= 30 && p <= 37) s.fg = BASE[p - 30];
    else if (p >= 90 && p <= 97) s.fg = BASE[p - 90 + 8];
    else if (p === 39) delete s.fg;
    else if (p >= 40 && p <= 47) s.bg = BASE[p - 40];
    else if (p >= 100 && p <= 107) s.bg = BASE[p - 100 + 8];
    else if (p === 49) delete s.bg;
    else if ((p === 38 || p === 48) && params[i + 1] === 5) {
      s[p === 38 ? "fg" : "bg"] = color256(params[i + 2] ?? 0);
      i += 2;
    } else if ((p === 38 || p === 48) && params[i + 1] === 2) {
      s[p === 38 ? "fg" : "bg"] = `rgb(${params[i + 2]},${params[i + 3]},${params[i + 4]})`;
      i += 4;
    }
  }
  return s;
}

function css(style: Style): string {
  let fg = style.fg ?? FG;
  let bg = style.bg;
  if (style.inverse) [fg, bg] = [bg ?? BG, fg];
  const rules = [`color:${fg}`];
  if (bg) rules.push(`background:${bg}`);
  if (style.bold) rules.push("font-weight:700");
  if (style.dim) rules.push("opacity:.55");
  if (style.italic) rules.push("font-style:italic");
  if (style.underline) rules.push("text-decoration:underline");
  return rules.join(";");
}

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const input = readFileSync(process.argv[2]!, "utf8").replace(/\n+$/, "");
let style: Style = {};
let html = "";
for (const part of input.split(/(\x1b\[[0-9;]*m)/)) {
  const sgr = /^\x1b\[([0-9;]*)m$/.exec(part);
  if (sgr) style = applySgr(style, sgr[1] ? sgr[1].split(";").map(Number) : [0]);
  else if (part) html += `<span style="${css(style)}">${escape(part)}</span>`;
}

process.stdout.write(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
  html, body { margin: 0; background: transparent; }
  .window { display: inline-block; margin: 24px; background: ${BG}; border-radius: 10px;
    box-shadow: 0 12px 40px rgba(0,0,0,.45); border: 1px solid #30363d; overflow: hidden; }
  .bar { height: 34px; display: flex; align-items: center; gap: 8px; padding: 0 14px; }
  .bar i { width: 12px; height: 12px; border-radius: 50%; display: block; }
  pre { margin: 0; padding: 4px 20px 18px; color: ${FG}; font: 14px/1.3 "JetBrains Mono", "DejaVu Sans Mono", "Noto Sans Mono", monospace; }
</style></head><body><div class="window">
<div class="bar"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i></div>
<pre>${html}</pre></div></body></html>
`);
