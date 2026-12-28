import { icon } from "./icons.js";

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderInline(input) {
  let text = escapeHtml(input);
  const codeTokens = [];
  text = text.replace(/`([^`\n]+)`/g, (_m, code) => {
    const idx = codeTokens.length;
    codeTokens.push(`<code>${code}</code>`);
    return `\u0000C${idx}\u0000`;
  });
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => {
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  const linkTokens = [];
  text = text.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (m, prefix, url) => {
    const idx = linkTokens.length;
    linkTokens.push(`<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);
    return `${prefix}\u0000L${idx}\u0000`;
  });
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  text = text.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  text = text.replace(/\u0000L(\d+)\u0000/g, (_m, i) => linkTokens[Number(i)] || "");
  text = text.replace(/\u0000C(\d+)\u0000/g, (_m, i) => codeTokens[Number(i)] || "");
  return text;
}

function renderCodeBlock(code, lang) {
  const language = (lang || "text").trim() || "text";
  return `<div class="code-block"><div class="code-head"><span class="code-lang">${escapeHtml(language)}</span><button type="button" class="code-copy" data-action="copy-code">${icon("copy", 12)}<span>Copy</span></button></div><pre><code>${escapeHtml(code.replace(/\n$/, ""))}</code></pre></div>`;
}

function splitTableRow(line) {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|")) row = row.slice(0, -1);
  return row.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line) {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

function renderTable(headerLine, separatorLine, bodyLines) {
  const headers = splitTableRow(headerLine);
  const aligns = splitTableRow(separatorLine).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    return "left";
  });
  const rows = bodyLines.map(splitTableRow);
  const head = headers
    .map((cell, i) => `<th style="text-align:${aligns[i] || "left"}">${renderInline(cell)}</th>`)
    .join("");
  const body = rows
    .map(
      (cells) =>
        `<tr>${headers
          .map((_, i) => `<td style="text-align:${aligns[i] || "left"}">${renderInline(cells[i] || "")}</td>`)
          .join("")}</tr>`,
    )
    .join("");
  return `<div class="md-table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function isListLine(line) {
  return /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.test(line);
}

function parseListItems(lines) {
  const items = [];
  for (const line of lines) {
    const match = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (!match) continue;
    const indent = match[1].replace(/\t/g, "  ").length;
    const ordered = /\d/.test(match[2]);
    items.push({ indent, ordered, text: match[3] });
  }
  return items;
}

function renderListItems(items, start, indent) {
  const ordered = items[start].ordered;
  const tag = ordered ? "ol" : "ul";
  let html = `<${tag}>`;
  let i = start;
  while (i < items.length) {
    const item = items[i];
    if (item.indent < indent) break;
    if (item.indent > indent) {
      const nested = renderListItems(items, i, item.indent);
      html += nested.html;
      i = nested.next;
      continue;
    }
    let text = item.text;
    let prefix = "";
    const task = text.match(/^\[([ xX])\]\s+(.*)$/);
    if (task) {
      const checked = task[1].toLowerCase() === "x";
      prefix = `<span class="task-box${checked ? " checked" : ""}" aria-hidden="true">${checked ? "✓" : ""}</span>`;
      text = task[2];
    }
    html += `<li>${prefix}${renderInline(text)}`;
    if (i + 1 < items.length && items[i + 1].indent > indent) {
      const nested = renderListItems(items, i + 1, items[i + 1].indent);
      html += nested.html;
      i = nested.next;
    } else {
      i += 1;
    }
    html += "</li>";
  }
  html += `</${tag}>`;
  return { html, next: i };
}

function lineStartsBlock(line) {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^#{1,6}\s+/.test(trimmed)) return true;
  if (/^```/.test(trimmed) || /^~~~/.test(trimmed)) return true;
  if (/^([-*_])\1{2,}\s*$/.test(trimmed)) return true;
  if (/^>\s?/.test(trimmed)) return true;
  if (isListLine(line)) return true;
  return false;
}

export function renderMarkdown(source) {
  const input = String(source ?? "").replace(/\r\n/g, "\n");
  const lines = input.split("\n");
  const blocks = [];
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    const fence = trimmed.match(/^(```+|~~~+)\s*([^\s`]*)\s*$/);
    if (fence) {
      const marker = fence[1][0];
      const fenceLen = fence[1].length;
      const lang = fence[2] || "";
      i += 1;
      const codeLines = [];
      while (i < lines.length) {
        const current = lines[i];
        const close = current.trim().match(/^(`{3,}|~{3,})$/);
        if (close && close[1][0] === marker && close[1].length >= fenceLen) {
          i += 1;
          break;
        }
        codeLines.push(current);
        i += 1;
      }
      const idx = blocks.length;
      blocks.push(renderCodeBlock(codeLines.join("\n"), lang));
      out.push(`\u0000B${idx}\u0000`);
      continue;
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = Math.min(6, heading[1].length);
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^([-*_])\1{2,}\s*$/.test(trimmed)) {
      out.push("<hr>");
      i += 1;
      continue;
    }

    if (/^>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^>\s?/, ""));
        i += 1;
      }
      out.push(`<blockquote>${renderInline(quoteLines.join(" "))}</blockquote>`);
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headerLine = line;
      const sep = lines[i + 1];
      i += 2;
      const body = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        body.push(lines[i]);
        i += 1;
      }
      out.push(renderTable(headerLine, sep, body));
      continue;
    }

    if (isListLine(line)) {
      const listLines = [];
      let j = i;
      while (j < lines.length) {
        if (isListLine(lines[j])) {
          listLines.push(lines[j]);
          j += 1;
          continue;
        }
        if (!lines[j].trim() && j + 1 < lines.length && isListLine(lines[j + 1])) {
          j += 1;
          continue;
        }
        break;
      }
      const items = parseListItems(listLines);
      if (items.length) {
        out.push(renderListItems(items, 0, items[0].indent).html);
        i = j;
        continue;
      }
    }

    const para = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !lineStartsBlock(lines[i])) {
      if (lines[i].includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) break;
      para.push(lines[i]);
      i += 1;
    }
    out.push(`<p>${para.map(renderInline).join("<br>")}</p>`);
  }

  return out
    .join("\n")
    .replace(/\u0000B(\d+)\u0000/g, (_m, idx) => blocks[Number(idx)] || "");
}

export function stripFrontmatter(text) {
  const src = String(text ?? "");
  if (!src.startsWith("---")) return src;
  const end = src.indexOf("\n---", 3);
  if (end < 0) return src;
  return src.slice(end + 4).replace(/^\s*\n/, "");
}
