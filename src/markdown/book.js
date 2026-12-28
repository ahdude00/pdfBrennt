// Writes the text that the e-book tool finds in a PDF (see ../epub/layout) as Markdown. Each page
// begins with its number, so that an answer can name the place.
import { decodeXml } from "./completeness.js";
import { inline, joinBlocks, pictureShelf, plainCell, preface, table } from "./write.js";

const plainText = runs => (runs ?? []).map(({ text }) => text).join("");

function writeBlocks(book, model, pictures, markOf) {
  const spansOf = runs => (runs ?? []).flatMap(run => {
    if (run.note && markOf(run.note)) return [{ text: `[^${markOf(run.note)}]`, raw: true }];
    return [{ text: run.text, bold: run.bold, italic: run.italic, strike: run.strike, sup: run.sup, sub: run.sub, code: run.mono, href: run.href }];
  });
  const out = [];
  let page = 0;
  let drawings = 0;

  function list(items, block, depth) {
    items.forEach((item, index) => {
      const number = (block.start ?? 1) + index;
      const letter = /^[aA]$/.test(block.numbering ?? "") && number <= 26 ? String.fromCharCode((block.numbering === "a" ? 96 : 64) + number) : null;
      const sign = !block.ordered ? "-" : letter ? `- ${letter})` : `${number}.`;
      const indent = "    ".repeat(depth);
      const text = inline(spansOf(item.runs)).replaceAll("\n", `\n${indent}    `);
      if (text || item.children) out.push({ list: `${indent}${sign} ${text}` });
      if (item.children) list(item.children.items, item.children, depth + 1);
    });
  }

  for (const block of book.blocks) {
    if (block.type === "note" && markOf(block.id)) continue;
    // Text that ran over a page end stands on the page it began on.
    if (block.page > page) {
      page = block.page;
      out.push(`*Sayfa ${page}*`);
    }
    const caption = block.caption ? inline(spansOf(block.caption)) : "";
    switch (block.type) {
      case "heading": {
        const text = inline(spansOf(block.runs.map(run => ({ ...run, bold: false }))));
        if (text) out.push(`${"#".repeat(Math.min(6, block.level))} ${text.replace(/\s*\n\s*/g, " ")}`);
        break;
      }
      case "paragraph": out.push(inline(spansOf(block.runs))); break;
      case "note": out.push(`${block.marker ? `${block.marker} ` : ""}${inline(spansOf(block.runs))}`); break;
      case "list": list(block.items, block, 0); break;
      case "code": {
        const fence = "`".repeat(Math.max(3, ...block.lines.map(line => (/`+/.exec(line)?.[0].length ?? 0) + 1)));
        out.push(`${fence}\n${block.lines.join("\n")}\n${fence}`);
        break;
      }
      case "table": {
        if (caption) out.push(caption);
        const rows = block.rows.map(row => row.filter(Boolean).map(cell => ({ ...cell, render: (form, head) => inline(spansOf(cell.runs.map(run => (head ? { ...run, bold: false } : run))), form) }))).filter(row => row.length);
        if (!rows.length) break;
        const heads = rows.findIndex(row => !row.every(({ header }) => header));
        const width = rows[0].reduce((sum, cell) => sum + (cell.colSpan ?? 1), 0);
        // Markdown takes the first row for the head. A table without one gets an empty row there; HTML,
        // which merged cells need, can do without.
        const merged = rows.some(row => row.some(({ colSpan, rowSpan }) => colSpan > 1 || rowSpan > 1));
        out.push(...(heads === 0 && merged ? table(rows, { heads: 0 }) : heads === 0 ? table([Array.from({ length: width }, () => plainCell("")), ...rows]) : table(rows, { heads: heads < 0 ? 1 : heads })));
        break;
      }
      case "image": out.push(pictures.add(block.name, model.images.get(block.name), block.alt)); if (caption) out.push(caption); break;
      case "drawing": {
        drawings += 1;
        const words = block.svg.flatMap(svg => [...svg.matchAll(/<text\b[^>]*>([^]*?)<\/text>/g)]).map(([, inner]) => decodeXml(inner.replace(/<[^>]*>/g, "")).trim()).filter(Boolean);
        out.push(`[Çizim${words.length ? `, içindeki yazılar: ${inline([{ text: words.join(" · ") }])}` : ""}]`);
        if (caption) out.push(caption);
        break;
      }
      default:
    }
  }
  return { out, drawings, spansOf };
}

// Returns { markdown, files } for a book from buildBook. folder and extras as in office.js.
export function bookToMarkdown(model, book, { name, folder = null, extras = true }) {
  const pictures = pictureShelf(folder);
  const notes = new Map(book.blocks.filter(({ type, id }) => type === "note" && id).map(block => [block.id, block]));
  const marks = new Map();
  const used = new Set();
  const visit = runs => runs?.forEach(({ note }) => { if (notes.has(note)) used.add(note); });
  const visitItems = items => items.forEach(({ runs, children }) => {
    visit(runs);
    if (children) visitItems(children.items);
  });
  for (const block of book.blocks) {
    visit(block.runs);
    visit(block.caption);
    if (block.type === "list") visitItems(block.items);
    if (block.type === "table") block.rows.flat().forEach(cell => visit(cell?.runs));
  }
  for (const id of used) marks.set(id, String(marks.size + 1));

  const { out, drawings, spansOf } = writeBlocks(book, model, pictures, id => marks.get(id));
  const { removed, words } = book.report;
  if (extras && removed.heads.length) {
    out.push("## Üstbilgi ve altbilgi", ...removed.heads.map(({ text, pages }) => ({ list: `- ${inline([{ text }])} (${pages.length} sayfada)` })));
  }
  if (words.missing.length) {
    out.push("## Yeri belirlenemeyen metin");
    const pages = new Map();
    for (const { page, text } of words.missing) pages.set(page, [...(pages.get(page) ?? []), text]);
    for (const [page, texts] of pages) out.push({ list: `- Sayfa ${page}: ${inline([{ text: texts.join(" ") }])}` });
  }
  for (const [id, mark] of marks) out.push(`[^${mark}]: ${inline(spansOf(notes.get(id).runs), "cell").replaceAll("\\|", "|")}`);
  const details = [["sayfa_sayısı", model.pages.length]];
  if (model.author) details.push(["yazar", model.author]);
  if (book.title && book.title !== name.replace(/\.pdf$/i, "")) details.unshift(["başlık", book.title]);
  return { markdown: `${preface({ name, kind: "PDF", details })}\n\n${joinBlocks(out)}\n`, files: pictures.files, pictures: pictures.count, drawings, hasText: Boolean(book.blocks.some(block => plainText(block.runs).trim() || block.type === "list" || block.type === "table" || block.type === "code")) };
}
