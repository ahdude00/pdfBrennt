// The Markdown itself: escaped text, styles, tables. Word, Excel, PowerPoint and PDF all use it, so
// that a language model meets the same forms whatever the file was.

// A table with more rows is cut into parts that repeat the head. Programs that feed a model cut long
// texts anyway, and a part without the head would say nothing.
export const rowsPerPart = 100;

// Only what Markdown would read as a sign of its own. Needless strokes make the text harder to read
// and cost tokens.
export function escapeText(text) {
  return text
    .replace(/\\(?=[!-/:-@[-`{-~])/g, "\\\\")
    .replace(/[*`]/g, "\\$&")
    .replace(/~~/g, "\\~~")
    .replace(/(?<!_)_{1,2}(?!_)/g, (sign, at) => {
      const inside = /[\p{L}\p{N}]/u.test(text[at - 1] ?? "") && /[\p{L}\p{N}]/u.test(text[at + sign.length] ?? "");
      return inside ? sign : sign.replaceAll("_", "\\_");
    })
    .replace(/<(?=[a-z/!?])/gi, "\\<")
    .replace(/\](?=[([:])/g, "\\]")
    .replace(/\[(?=\^)/g, "\\[");
}

// A line of text must not become a heading, a quotation or a rule.
export const guardStart = text => text.replace(/^(\s*)(#{1,6}(?=\s|$)|>|={3,}\s*$|-{3,}\s*$|_{3,}\s*$)/, "$1\\$2");

const escapeHtml = text => text.replace(/[&<>]/g, sign => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[sign]);
const styles = [["code", "`", "code"], ["italic", "*", "i"], ["bold", "**", "b"], ["strike", "~~", "s"], ["sup", null, "sup"], ["sub", null, "sub"]];
const sameLook = (a, b) => !a.raw && !b.raw && a.href === b.href && styles.every(([name]) => Boolean(a[name]) === Boolean(b[name]));
const webAddress = /^(https?:|mailto:)/i;

function dress(span, form) {
  const html = form === "html";
  const [, before, middle, after] = /^(\s*)([^]*?)(\s*)$/.exec(span.text);
  if (!middle) return span.text;
  // Signs inside code stand for themselves.
  const code = span.code && !html && !middle.includes("`");
  let text = html ? escapeHtml(middle) : code ? middle : escapeText(middle);
  for (const [name, sign, tag] of styles) {
    if (!span[name] || (name === "code" && !code && !html)) continue;
    text = html || !sign ? `<${tag}>${text}</${tag}>` : `${sign}${text}${sign}`;
  }
  if (span.href && webAddress.test(span.href)) {
    const address = /[\s()<>]/.test(span.href) ? `<${span.href.replace(/[<>\s]/g, encodeURIComponent)}>` : span.href;
    text = html ? `<a href="${escapeHtml(span.href).replaceAll('"', "%22")}">${text}</a>` : `[${text}](${address})`;
  }
  return before + text + after;
}

// spans: [{ text, bold, italic, strike, sup, sub, code, href }], or { text, raw: true } for finished
// Markdown such as the mark of a note. form: "text", "cell" for a table of Markdown, "html".
export function inline(spans, form = "text") {
  const joined = [];
  for (const span of spans) {
    if (!span.text) continue;
    const last = joined.at(-1);
    // A space has no look of its own, so it does not cut a bold sentence in two.
    if (last && !span.raw && !last.raw && (sameLook(last, span) || (!span.text.trim() && !span.href))) last.text += span.text;
    else joined.push({ ...span });
  }
  const text = joined.map(span => (span.raw ? span.text : dress(span, form))).join("").replace(/[ \t\u00a0]+/g, " ").trim();
  if (form === "text") return guardStart(text.replace(/ *\n */g, "  \n"));
  const line = text.replace(/\s*\n\s*/g, "<br>");
  return form === "cell" ? line.replaceAll("|", "\\|") : line;
}

function pipeTable(rows, width) {
  const lines = rows.map((row, index) => {
    const cells = row.map(cell => cell.render("cell", index === 0));
    while (cells.length < width) cells.push("");
    return `| ${cells.join(" | ")} |`;
  });
  lines.splice(1, 0, `|${" --- |".repeat(width)}`);
  return lines.join("\n");
}

// Markdown has no cells over several rows or columns. HTML has, and models know it.
function htmlTable(rows, heads) {
  const row = (cells, head) => `<tr>${cells.map(cell => {
    const spans = `${cell.colSpan > 1 ? ` colspan="${cell.colSpan}"` : ""}${cell.rowSpan > 1 ? ` rowspan="${cell.rowSpan}"` : ""}`;
    const tag = head ? "th" : "td";
    return `<${tag}${spans}>${cell.render("html", head)}</${tag}>`;
  }).join("")}</tr>`;
  return ["<table>", ...rows.map((cells, index) => row(cells, index < heads)), "</table>"].join("\n");
}

// rows: lists of cells { render(form, head), colSpan, rowSpan }; places under a larger cell are left out.
// heads: how many rows at the top name the columns. `part` words the line above each part.
export function table(rows, { heads = 1, part = (from, to) => `*Satır ${from}–${to}*` } = {}) {
  const merged = rows.some(row => row.some(cell => cell.colSpan > 1 || cell.rowSpan > 1));
  const width = rows.reduce((most, row) => Math.max(most, row.reduce((sum, cell) => sum + (cell.colSpan ?? 1), 0)), 0);
  const write = list => (merged ? htmlTable(list, heads) : pipeTable(list, width));
  const body = rows.slice(heads);
  if (body.length <= rowsPerPart * 1.5) return [write(rows)];
  const parts = [];
  for (let from = 0; from < body.length;) {
    let to = Math.min(body.length, from + rowsPerPart);
    // A cell over several rows stays in one part.
    for (let row = from; row < to; row += 1) for (const cell of body[row]) to = Math.min(body.length, Math.max(to, row + (cell.rowSpan ?? 1)));
    parts.push(part(from + 1, to), write([...rows.slice(0, heads), ...body.slice(from, to)]));
    from = to;
  }
  return parts;
}

export const plainCell = text => ({ render: form => inline([{ text: String(text ?? "") }], form) });

// Blocks are strings, or { list: string } for items that follow each other without an empty line.
export function joinBlocks(blocks) {
  let result = "";
  let list = false;
  for (const block of blocks) {
    const text = typeof block === "string" ? block : block.list;
    if (!text?.trim()) continue;
    const goesOn = typeof block !== "string" && list;
    result += `${result ? (goesOn ? "\n" : "\n\n") : ""}${text}`;
    list = typeof block !== "string";
  }
  return result;
}

// The first lines of a file: what it was made from.
export function preface({ name, kind, details = [] }) {
  const quoted = value => JSON.stringify(String(value));
  return ["---", `kaynak: ${quoted(name)}`, `tür: ${quoted(kind)}`, ...details.map(([label, value]) => `${label}: ${typeof value === "number" ? value : quoted(value)}`), "---"].join("\n");
}

const extensions = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/bmp": "bmp", "image/tiff": "tif", "image/jp2": "jp2" };

// Collects the pictures of a document. `folder` is where they go beside the Markdown file; without
// one the text only says that there was a picture.
export function pictureShelf(folder) {
  const files = new Map();
  const names = new Map();
  let count = 0;
  return {
    files,
    get count() { return count; },
    // `key` names a picture that can stand in several places. Without bytes it could not be read.
    add(key, { type, bytes } = {}, alt = "") {
      count += 1;
      const label = alt.replace(/\s+/g, " ").trim();
      if (!folder || !bytes || !extensions[type]) return `[Resim${label ? `: ${escapeText(label)}` : ""}]`;
      if (!names.has(key)) {
        names.set(key, `${folder}/${names.size + 1}.${extensions[type]}`);
        files.set(names.get(key), bytes);
      }
      return `![${escapeText(label)}](${names.get(key)})`;
    },
  };
}
