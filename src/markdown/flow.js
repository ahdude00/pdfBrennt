// Writes reamkit's model of a Word document or a presentation as Markdown.
import { headingLevelOf } from "../../node_modules/reamkit/dist/esm/core/outline.js";
import { detectImageFormat } from "../../node_modules/reamkit/dist/esm/core/images.js";
import { EMPTY_STYLE_SHEET, resolveParagraphProperties } from "../../node_modules/reamkit/dist/esm/core/style-cascade/resolver.js";
import { chartBlocks } from "./chart.js";
import { latex } from "./math.js";
import { inline, table } from "./write.js";

const imageTypes = { jpeg: "image/jpeg", png: "image/png", gif: "image/gif", bmp: "image/bmp", tiff: "image/tiff", jpeg2000: "image/jp2" };
const pageFields = { PAGE: "{sayfa no}", NUMPAGES: "{sayfa sayısı}", SECTION: "{bölüm no}", SECTIONPAGES: "{bölümün sayfa sayısı}" };
// "1.", "a)", "(iv)", "2.1.3" count; every other sign in front of an item is a bullet.
const countingMark = /^\(?(?:\p{N}+|\p{L}{1,5})(?:[.\-]\p{N}+)*[.)\-:]*\)?$/u;

// flow: reamkit's document. pictures: a pictureShelf. extras: whether hidden text and comments are
// written. `counts` tells what was found on the way.
export function flowWriter(flow, { pictures, extras }) {
  const counts = { hidden: 0, unreadPictures: 0, charts: 0 };
  const notes = { footnotes: new Map(), endnotes: new Map(), comments: new Map() };
  const prefixes = { footnotes: "", endnotes: "son", comments: "yorum" };
  let lists = [];

  function noteMark(kind, id) {
    if (!flow[kind]?.has(id)) return "";
    if (!notes[kind].has(id)) notes[kind].set(id, `${prefixes[kind]}${notes[kind].size + 1}`);
    return `[^${notes[kind].get(id)}]`;
  }

  function picture(resource, alt) {
    const bytes = resource === undefined ? undefined : flow.resources.get(resource);
    const type = bytes && imageTypes[detectImageFormat(bytes)];
    if (!type) counts.unreadPictures += 1;
    return pictures.add(resource, { type, bytes }, alt);
  }

  // The heads of a table are bold anyway.
  let plainHead = false;

  function spansOf(runs) {
    const spans = [];
    for (const run of runs) {
      const raw = text => spans.push({ text, raw: true });
      const { properties: look = {} } = run;
      if (run.listMarker || run.listMarkerSpace || run.noteNumber || run.noteSeparator) continue;
      if (run.footnoteRef !== undefined) raw(noteMark("footnotes", run.footnoteRef));
      else if (run.endnoteRef !== undefined) raw(noteMark("endnotes", run.endnoteRef));
      else if (run.commentRef !== undefined) raw(extras ? noteMark("comments", run.commentRef) : "");
      else if (run.math) raw(`$${latex(run.math).replace(/\s+/g, " ").trim()}$`);
      else if (run.inlineImage) raw(picture(run.inlineImage.resource, run.inlineImage.altText));
      else if (run.formCheckBox) raw(run.formCheckBox.checked ? "☑" : "☐");
      else if (run.field) spans.push({ text: pageFields[run.field] ?? run.text });
      else {
        // The sign PowerPoint stores for the number of the slide.
        if (run.text === "‹#›") continue;
        const text = run.text.replace(/[\u200b-\u200d\u2060\ufeff\u00ad]/g, "").replaceAll("\t", " ");
        if (!text) continue;
        if (look.hidden) {
          counts.hidden += 1;
          if (!extras) continue;
        }
        const span = { text, bold: look.bold && !plainHead, italic: look.italic, strike: look.strike, href: run.href, sup: look.verticalAlign === "superscript", sub: look.verticalAlign === "subscript" };
        // Hidden words of one place belong together.
        const last = spans.at(-1);
        if (look.hidden && last?.closes) spans.splice(-1, 0, span);
        else if (look.hidden) spans.push({ text: "[gizli: ", raw: true }, span, { text: "]", raw: true, closes: true });
        else spans.push(span);
      }
    }
    return spans;
  }

  function paragraph(out, { runs, properties }, form) {
    const resolved = resolveParagraphProperties(properties, EMPTY_STYLE_SHEET);
    const level = headingLevelOf(resolved);
    let spans = spansOf(runs);
    const marker = runs.filter(run => run.listMarker).map(run => run.text).join("").trim();
    if (level !== undefined && form === "text") {
      lists = [];
      // A heading is bold anyway, and it is one line.
      spans = spans.map(span => ({ ...span, bold: false, text: span.raw ? span.text : span.text.replace(/\s*\n\s*/g, " ") }));
      const text = inline(spans);
      if (text) out.push(`${"#".repeat(Math.min(level, 6))} ${countingMark.test(marker) ? `${marker} ` : ""}${text}`);
      return;
    }
    const text = inline(spans, form);
    if (!text) return;
    if (!marker) {
      lists = [];
      out.push(text);
      return;
    }
    const counting = countingMark.test(marker) && !/^[o§]$/i.test(marker);
    if (form !== "text") {
      out.push(`${counting ? marker : "•"} ${text}`);
      return;
    }
    // Some styles make a deeper list by the indent alone.
    const step = properties.numbering?.ilvl ?? resolved.numbering?.ilvl ?? properties.numberingLevel ?? 0;
    const place = { level: step, left: resolved.indentLeft };
    lists = [...lists.filter(open => open.level < place.level || (open.level === place.level && open.left < place.left - 9)), place];
    const indent = "    ".repeat(lists.length - 1);
    // Markdown only counts 1. 2. 3.; the text may speak of "b)" or "2.1", so other marks stay.
    const sign = /^\d{1,9}[.)]$/.test(marker) ? marker : counting ? `- ${marker}` : "-";
    out.push({ list: `${indent}${sign} ${text.replaceAll("\n", `\n${indent}    `)}` });
  }

  function shape(out, one, form) {
    for (const element of one.text?.content ?? []) block(out, element, form);
    for (const child of one.children ?? []) shape(out, child.shape, form);
    if (one.altText?.trim() && !one.text && !one.children?.length) out.push(`[Şekil: ${inline([{ text: one.altText }], form)}]`);
  }

  function cellText(cell, form, head = false) {
    const outer = [lists, plainHead];
    lists = [];
    plainHead = head;
    const out = [];
    for (const element of cell.content) block(out, element, form);
    [lists, plainHead] = outer;
    return out.join("<br>");
  }

  function tableRows(source) {
    const rows = [];
    // For each column the cell above that still reaches down.
    const open = [];
    source.rows.forEach(({ cells, properties }) => {
      const row = [];
      let column = 0;
      const gap = count => {
        if (count > 0) row.push({ colSpan: count, rowSpan: 1, render: () => "" });
        column += count;
      };
      gap(properties.gridBefore ?? 0);
      for (const cell of cells) {
        const colSpan = cell.properties.colSpan ?? 1;
        const { merge } = cell.properties;
        if ((merge === "middle" || merge === "end") && open[column]) open[column].rowSpan += 1;
        else {
          const own = { colSpan, rowSpan: 1, source: cell, render: (form, head) => cellText(cell, form, head) };
          row.push(own);
          open[column] = own;
        }
        column += colSpan;
      }
      gap(properties.gridAfter ?? 0);
      rows.push({ row, head: properties.isHeader === true });
    });
    return rows.filter(({ row }) => row.length);
  }

  function writeTable(out, source, form) {
    const rows = tableRows(source);
    if (!rows.length) return;
    if (form !== "text") {
      // A table inside a cell: its rows one under another.
      for (const { row } of rows) out.push(row.map(cell => cell.render(form)).filter(Boolean).join(" · "));
      return;
    }
    lists = [];
    // One cell is a frame around text.
    if (rows.length === 1 && rows[0].row.length === 1) {
      for (const element of rows[0].row[0].source?.content ?? []) block(out, element, form);
      return;
    }
    let heads = rows.findIndex(({ head }) => !head);
    if (heads < 1) heads = 1;
    out.push(...table(rows.map(({ row }) => row), { heads: Math.min(heads, rows.length) }));
    for (const drawing of source.overlay?.drawings ?? []) block(out, drawing, form);
  }

  function block(out, element, form = "text") {
    if (element.kind === "paragraph") return paragraph(out, element.paragraph, form);
    if (element.kind !== "table") lists = [];
    if (element.kind === "table") writeTable(out, element.table, form);
    else if (element.kind === "image") out.push(picture(element.image.resource, element.image.altText));
    else if (element.kind === "shape") shape(out, element.shape, form);
    else if (element.kind === "chart") {
      counts.charts += 1;
      const blocks = chartBlocks(flow.charts?.get(element.chart.chartRelId));
      out.push(...(form === "text" ? blocks : blocks.slice(0, 1)));
    }
  }

  const blocks = elements => {
    lists = [];
    const out = [];
    for (const element of elements) block(out, element);
    return out;
  };
  const oneLine = elements => cellText({ content: elements }, "cell").replaceAll("\\|", "|");

  // What the marks in the text lead to. A note can lead to another note, so the list can grow.
  function noteBlocks() {
    const out = [];
    for (const kind of ["footnotes", "endnotes"]) {
      for (const [id, mark] of notes[kind]) out.push(`[^${mark}]: ${oneLine(flow[kind].get(id))}`);
    }
    if (extras) {
      // Answers to a comment have no mark in the text.
      for (const id of flow.comments?.keys() ?? []) noteMark("comments", id);
      for (const [id, mark] of notes.comments) {
        const { author, date, content, done } = flow.comments.get(id);
        const about = [author, date?.slice(0, 10), done && "çözüldü"].filter(Boolean).join(", ");
        out.push(`[^${mark}]: Yorum${about ? ` (${about})` : ""}: ${oneLine(content)}`);
      }
    }
    return out;
  }

  return { blocks, oneLine, noteBlocks, counts };
}
