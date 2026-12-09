/**
 * Converts reply text from the model into safe HTML for an email body.
 *
 * Models write replies as plain text, Markdown-ish text, or HTML (often with styles),
 * so all are accepted:
 *  - Plain text: blank line -> paragraph, single break -> <br>,
 *    "- x" / "* x" lines -> bullets, "1. x" lines -> numbered list, **x** -> bold.
 *  - HTML: only p br b strong i em u ul ol li are kept, with ALL attributes removed.
 *    Any other tag is removed but its text kept (div/h1/table... become line breaks).
 *    <script> and <style> are removed with their contents.
 *
 * Result: no links, images, styles or event handlers can reach a draft, whatever the
 * model (possibly steered by a malicious email) writes. All text is HTML-escaped.
 */

const ALLOWED = new Set(["p", "br", "b", "strong", "i", "em", "u", "ul", "ol", "li"]);
const BLOCKISH = new Set([
  "div", "section", "article", "header", "footer", "blockquote", "pre", "hr",
  "h1", "h2", "h3", "h4", "h5", "h6", "table", "tr", "tbody", "thead",
]);
const STRUCTURE = /^<\/?(p|ul|ol|li)>$/;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isFinite(code) || code > 0x10ffff) return m;
      if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return ""; // control chars
      if (code === 0x7f || (code >= 0x80 && code < 0xa0)) return "";
      return String.fromCodePoint(code);
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function escape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function textToHtml(text: string): string {
  // 1. Pull out tags before anything is decoded, so "&lt;b&gt;" can never become a tag.
  //    Kept tags become placeholders (\u0000n\u0001); input can't contain those chars.
  const kept: string[] = [];
  const s = text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^<>]*>/g, (_m, slash: string, name: string) => {
      const t = name.toLowerCase();
      if (ALLOWED.has(t)) {
        kept.push(t === "br" ? "<br>" : `<${slash}${t}>`);
        return `\u0000${kept.length - 1}\u0001`;
      }
      return BLOCKISH.has(t) ? "\n" : "";
    })
    .trim();

  // 2. Text between tags: decode entities, escape, **bold**, then restore kept tags.
  const inline = (x: string) =>
    escape(decodeEntities(x))
      .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, "<b>$1</b>")
      .replace(/\u0000(\d+)\u0001/g, (_m, i: string) => kept[Number(i)] ?? "");

  // 3. The model structured it with paragraphs/lists itself: keep that, newlines are layout.
  if (kept.some((t) => STRUCTURE.test(t))) {
    return `<div>${inline(s).replace(/\s*\n\s*/g, "\n")}</div>`;
  }

  // 4. Plain text: build paragraphs and lists from line structure.
  const out: string[] = [];
  for (const block of s.split(/\n[ \t]*\n+/)) {
    const lines = block.split("\n").map((l) => l.trim()).filter((l) => l !== "");
    if (lines.length === 0) continue;
    if (lines.every((l) => /^[-*•]\s+/.test(l))) {
      out.push(`<ul>${lines.map((l) => `<li>${inline(l.replace(/^[-*•]\s+/, ""))}</li>`).join("")}</ul>`);
    } else if (lines.every((l) => /^\d+[.)]\s+/.test(l))) {
      out.push(`<ol>${lines.map((l) => `<li>${inline(l.replace(/^\d+[.)]\s+/, ""))}</li>`).join("")}</ol>`);
    } else {
      out.push(`<p>${lines.map(inline).join("<br>")}</p>`);
    }
  }
  return `<div>${out.join("\n")}</div>`;
}

/** Puts `html` at the top of an existing HTML document's body (above the quoted original). */
export function prependToHtmlBody(existing: string, html: string): string {
  const m = /<body[^>]*>/i.exec(existing);
  if (!m) return html + existing;
  const at = m.index + m[0].length;
  return existing.slice(0, at) + html + existing.slice(at);
}
