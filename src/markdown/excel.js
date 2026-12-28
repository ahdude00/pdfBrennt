// Writes reamkit's model of a workbook as Markdown: every sheet with its tables, and below them
// what the cells do not show, such as formulas and notes.
import { turkishErrors } from "../excel/convert.js";
import { excelSerialToDate, formatNumberParts, isDateFormat, numberFormatCode, setNumberLocale } from "../excel/number-format.js";
import { chartBlocks } from "./chart.js";
import { decodeXml } from "./completeness.js";
import { flowWriter } from "./flow.js";
import { inline, plainCell, rowsPerPart, table } from "./write.js";

export function columnName(index) {
  let name = "";
  for (let rest = index + 1; rest; rest = Math.floor((rest - 1) / 26)) name = String.fromCharCode(65 + (rest - 1) % 26) + name;
  return name;
}
const columnIndex = name => [...name].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
const address = (column, row) => `${columnName(column)}${row + 1}`;
const rangeOf = ({ startColumn, startRow, endColumn, endRow }) => (startColumn === endColumn && startRow === endRow ? address(startColumn, startRow) : `${address(startColumn, startRow)}:${address(endColumn, endRow)}`);

// [1, 2, 3, 7] → "1–3, 7"
function spansOf(values, name = String) {
  const spans = [];
  for (const value of [...values].sort((a, b) => a - b)) {
    if (spans.at(-1)?.[1] === value - 1) spans.at(-1)[1] = value;
    else spans.push([value, value]);
  }
  return spans.map(([from, to]) => (from === to ? name(from) : `${name(from)}–${name(to)}`)).join(", ");
}

// --- Values ---

const monthFirst = /^[^dhs]*m{1,2}[^a-z]+d/i;
// Excel stores the usual short date under this number and shows it as the computer is set.
const systemDate = 14;

// Whether the shown number says less than the stored one: 1.234,57 for 1234.56789.
function isRounded(shown, raw) {
  const digits = shown.replace(/[^\d.,\-()]/g, "").replaceAll(".", "").replace(",", ".");
  const negative = /[-(]/.test(digits);
  const value = Math.abs(Number(digits.replace(/[-()]/g, ""))) * (negative ? -1 : 1) / (shown.includes("%") ? 100 : 1);
  const exact = Number(Number(raw).toPrecision(15));
  return !(Math.abs(value - exact) <= Math.abs(exact) * 1e-12);
}

function valueReader({ sharedStrings, styles, date1904 }, { exact }) {
  const counts = { rounded: 0, uncalculated: 0 };
  const read = cell => {
    if (cell.uncalculated) counts.uncalculated += 1;
    const { type, rawValue = "", inlineText } = cell;
    if (type === "s") return sharedStrings[Number(rawValue)] ?? "";
    if (type === "str" || type === "inlineStr") return inlineText ?? rawValue;
    if (type === "b") return rawValue === "1" ? "DOĞRU" : "YANLIŞ";
    if (type === "e") return turkishErrors[rawValue] ?? rawValue;
    if (type === "d" || !rawValue.length || !Number.isFinite(Number(rawValue))) return rawValue;
    const format = styles.cellXfs[cell.styleIndex ?? 0]?.numFmtId ?? 0;
    const shown = formatNumberParts(rawValue, format, styles.numFmts, date1904).text.trim();
    const code = numberFormatCode(format, styles.numFmts) ?? "";
    // A format such as ;;; hides the number.
    if (!shown) return exact || /;/.test(code) ? `(${Number(rawValue).toLocaleString("tr", { maximumFractionDigits: 15 })})` : "";
    // 3.7.2026 is the 7th of March where the month comes first. Nobody could tell from the text.
    if (isDateFormat(code) && format !== systemDate && monthFirst.test(code) && !/m{3}/i.test(code)) return `${shown} (${excelSerialToDate(Number(rawValue), date1904).toISOString().slice(0, 10)})`;
    if (isDateFormat(code) || /\[(h+|m+|s+)\]/i.test(code) || !isRounded(shown, rawValue)) return shown;
    counts.rounded += 1;
    return exact ? `${shown} [${Number(Number(rawValue).toPrecision(15)).toLocaleString("tr", { maximumSignificantDigits: 15 })}]` : shown;
  };
  return { read, counts };
}

// --- Formulas ---

// A formula as its cells share it: C5*D5 in row 5 and C6*D6 in row 6 are the same.
function pattern(formula, column, row) {
  return formula.split(/("[^"]*")/).map((part, index) => (index % 2 ? part : part.replace(/(?<![\p{L}\p{N}_.])(\$?)([A-Z]{1,3})(\$?)(\d{1,7})(?![\p{L}\p{N}_(])/gu, (all, fixedColumn, name, fixedRow, number) =>
    `${fixedColumn ? `$${name}` : `C${columnIndex(name) - column}`}${fixedRow ? `$${number}` : `R${number - 1 - row}`}`))).join("");
}

// The formulas in the XML of a sheet as [{ cells: "F5:F16", formula }], in reading order.
export function formulasOf(xml) {
  const groups = new Map();
  const shared = new Map();
  for (const [, attributes, inner, text = ""] of xml.matchAll(/<c\b([^>]*[^>/])>\s*<f\b([^>]*?)(?:\/>|>([^<]*)<\/f>)/g)) {
    const [, name, number] = /\br="([A-Z]+)(\d+)"/.exec(attributes) ?? [];
    if (!name) continue;
    const [column, row] = [columnIndex(name), Number(number) - 1];
    const id = /\bsi="(\d+)"/.exec(inner)?.[1];
    const formula = decodeXml(text).replace(/_xlfn\.(?:_xlws\.)?|_xlpm\./g, "").trim();
    let key;
    if (formula) {
      key = pattern(formula, column, row);
      if (id !== undefined) shared.set(id, key);
    } else key = shared.get(id);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, { formula, places: [] });
    groups.get(key).places.push([column, row]);
  }
  return [...groups.values()].map(({ formula, places }) => {
    // Cells below each other, then equal stretches beside each other.
    const columns = new Map();
    for (const [column, row] of places) {
      if (!columns.has(column)) columns.set(column, []);
      columns.get(column).push(row);
    }
    const stretches = [];
    for (const [column, rows] of [...columns].sort(([a], [b]) => a - b)) {
      let from = null;
      rows.sort((a, b) => a - b).forEach((row, index) => {
        from ??= row;
        if (rows[index + 1] === row + 1) return;
        const before = stretches.find(one => one.endColumn === column - 1 && one.startRow === from && one.endRow === row);
        if (before) before.endColumn = column;
        else stretches.push({ startColumn: column, endColumn: column, startRow: from, endRow: row });
        from = null;
      });
    }
    return { cells: stretches.map(rangeOf).join(", "), formula, several: places.length > 1 };
  });
}

// --- Tables ---

const isNumber = text => /^[^\p{L}]*\d[^\p{L}]*(?:TL|USD|EUR)?$|^(?:DOĞRU|YANLIŞ|#.+)$/u.test(text);

// The rows of a sheet as stretches without an empty row between them. `leftOut` are hidden rows.
function stretches(rows, leftOut) {
  const result = [];
  for (const row of rows) {
    const last = result.at(-1)?.at(-1);
    let next = last && last.row + 1;
    while (leftOut.has(next)) next += 1;
    if (last && (next === row.row || last.reach >= row.row)) result.at(-1).push(row);
    else result.push([row]);
  }
  return result;
}

function writeStretch(rows, merges, linkAt, tableHeads) {
  const inside = merges.filter(({ startRow, endRow }) => endRow >= rows[0].row && startRow <= rows.at(-1).row);
  let [left, right] = [Infinity, 0];
  for (const { cells } of rows) for (const column of cells.keys()) [left, right] = [Math.min(left, column), Math.max(right, column)];
  const out = [];
  let first = 0;
  // Titles stand alone in their rows above the table.
  while (first < rows.length && (right > left || rows.length === 1) && rows[first].cells.size === 1 && !tableHeads.has(rows[first].row)) {
    const [[column, text]] = rows[first].cells;
    const tall = inside.some(range => range.startColumn <= column && range.endColumn >= column && range.startRow <= rows[first].row && range.endRow > rows[first].row);
    if (tall) break;
    out.push(inline([{ text, bold: first < rows.length - 1 || inside.length > 0, href: linkAt(column, rows[first].row) }]));
    first += 1;
  }
  const own = rows.slice(first);
  if (!own.length) return out;
  const [top, bottom] = [own[0].row, own.at(-1).row];
  const spans = inside.filter(range => range.startRow >= top && range.startColumn >= left && range.startColumn <= right && (range.endColumn > range.startColumn || range.endRow > range.startRow));
  // Tables as large as this stay plain Markdown. The value of a merged cell stands in each place.
  const large = own.length > rowsPerPart * 1.5;
  const starts = new Map();
  const covered = new Map();
  for (const range of spans) {
    starts.set(address(range.startColumn, range.startRow), range);
    for (let row = range.startRow; row <= Math.min(bottom, range.endRow); row += 1) {
      for (let column = range.startColumn; column <= Math.min(right, range.endColumn); column += 1) covered.set(address(column, row), range);
    }
  }
  const values = new Map(own.map(row => [row.row, row]));
  const cellAt = (column, row) => {
    const text = values.get(row)?.cells.get(column) ?? "";
    const href = linkAt(column, row);
    return { text, render: form => inline([{ text, href }], form) };
  };
  const written = own.map(({ row }) => {
    const cells = [];
    for (let column = left; column <= right; column += 1) {
      const range = covered.get(address(column, row));
      if (range && large) cells.push(cellAt(range.startColumn, range.startRow));
      else if (starts.has(address(column, row))) {
        cells.push({ ...cellAt(column, row), colSpan: Math.min(right, range.endColumn) - column + 1, rowSpan: own.filter(other => other.row >= row && other.row <= range.endRow).length });
      } else if (!range || !values.has(range.startRow)) cells.push(cellAt(column, row));
    }
    return cells;
  });
  const texts = [...own[0].cells.values()];
  const named = tableHeads.has(top) || (own.length > 1 && texts.length > 1 && texts.length >= (right - left + 1) * 0.6 && !texts.some(isNumber));
  const block = named ? written : [Array.from({ length: right - left + 1 }, (_, index) => plainCell(columnName(left + index))), ...written];
  out.push(`*Hücreler ${rangeOf({ startColumn: left, startRow: top, endColumn: right, endRow: bottom })}*`);
  const body = named ? own.slice(1) : own;
  out.push(...table(block, { heads: 1, part: (from, to) => `*Satır ${body[from - 1].row + 1}–${body[to - 1].row + 1}*` }));
  return out;
}

// Codes such as &L, &P or &"Arial,Bold" arrange the head of a printed page.
const headText = code => (code ?? "").replace(/&"[^"]*"|&K[\dA-F]{6}|&\d+|&[LCRBIUSEXYGOH]/gi, " ").replace(/&P/gi, "{sayfa no}").replace(/&N/gi, "{sayfa sayısı}").replace(/&D/gi, "{tarih}")
  .replace(/&T/gi, "{saat}").replace(/&F/gi, "{dosya adı}").replace(/&A/gi, "{sayfa adı}").replace(/&Z/gi, "").replaceAll("&&", "&").replace(/\s+/g, " ").trim();

const paperNames = /^_xlnm\./;

// parts: name of a sheet → its XML, for the formulas. Returns { blocks, counts, warnings, details }.
export function writeWorkbook(workbook, parts, { extras, exact, pictures }) {
  setNumberLocale("tr");
  const { read, counts } = valueReader(workbook, { exact });
  const drawings = flowWriter({ resources: workbook.resources }, { pictures, extras });
  const out = [];
  let skippedSheets = 0;
  let skippedLines = 0;
  let cellCount = 0;
  for (const sheet of workbook.sheets) {
    if (sheet.hidden && !extras) {
      skippedSheets += 1;
      continue;
    }
    const { grid } = sheet;
    const hiddenRows = new Set(grid.rowHeights.filter(({ hidden }) => hidden).map(({ row }) => row));
    const isHiddenColumn = column => grid.columns.some(({ hidden, min, max }) => hidden && column + 1 >= min && column + 1 <= max);
    const rows = new Map();
    const hiddenColumns = new Set();
    const usedHiddenRows = new Set();
    for (const cell of grid.cells) {
      const text = read(cell).replace(/\r\n?/g, "\n");
      if (!text.trim()) continue;
      const [hiddenRow, hiddenColumn] = [hiddenRows.has(cell.row), isHiddenColumn(cell.column)];
      if (hiddenRow) usedHiddenRows.add(cell.row);
      if (hiddenColumn) hiddenColumns.add(cell.column);
      if ((hiddenRow || hiddenColumn) && !extras) continue;
      if (!rows.has(cell.row)) rows.set(cell.row, { row: cell.row, cells: new Map(), reach: 0 });
      rows.get(cell.row).cells.set(cell.column, text);
      cellCount += 1;
    }
    for (const { startRow, endRow } of grid.merges) if (rows.has(startRow)) rows.get(startRow).reach = Math.max(rows.get(startRow).reach, endRow);
    if (!extras) skippedLines += usedHiddenRows.size + hiddenColumns.size;

    out.push(`## Sayfa: ${inline([{ text: sheet.name }])}${sheet.hidden ? " (gizli)" : ""}`);
    if (extras && usedHiddenRows.size) out.push(`Excel’de gizli satırlar: ${spansOf([...usedHiddenRows].map(row => row + 1))}`);
    if (extras && hiddenColumns.size) out.push(`Excel’de gizli sütunlar: ${spansOf(hiddenColumns, columnName)}`);

    const links = (sheet.hyperlinks ?? []).filter(({ url }) => url);
    const linkAt = (column, row) => links.find(({ ref }) => column >= ref.startColumn && column <= ref.endColumn && row >= ref.startRow && row <= ref.endRow)?.url;
    const tableHeads = new Set((grid.tables ?? []).filter(({ headerRowCount }) => headerRowCount).map(({ ref }) => ref.startRow));
    const sorted = [...rows.values()].sort((a, b) => a.row - b.row);
    for (const stretch of stretches(sorted, extras ? new Set() : usedHiddenRows)) out.push(...writeStretch(stretch, grid.merges, linkAt, tableHeads));

    for (const { chartPartPath } of sheet.charts ?? []) out.push(...chartBlocks(workbook.chartData?.get(chartPartPath)));
    for (const { resourceId } of sheet.images ?? []) out.push(...drawings.blocks([{ kind: "image", image: { resource: resourceId } }]));
    out.push(...drawings.blocks((sheet.shapes ?? []).map(shape => ({ kind: "shape", shape }))));
    for (const { caption, items } of sheet.slicers ?? []) out.push(`Dilimleyici ${inline([{ text: caption }])}: ${items.map(({ label, selected }) => `${selected ? "☑" : "☐"} ${label}`).join(", ")}`);
    for (const { caption, name, checked, value } of [...(sheet.formControls ?? []), ...(sheet.activeXControls ?? [])]) {
      if (caption || name) out.push({ list: `- Denetim: ${inline([{ text: caption || name }])}${checked === undefined ? "" : checked ? " ☑" : " ☐"}${value ? ` = ${value}` : ""}` });
    }

    if (extras) {
      const formulas = formulasOf(parts.get(sheet.name) ?? "");
      if (formulas.length) {
        out.push("### Formüller", ...formulas.map(({ cells, formula, several }) => ({ list: `- ${cells}: \`=${formula.replace(/\s+/g, " ")}\`${several ? " (ilk hücredeki hali, diğerlerinde aynı kalıp)" : ""}` })));
      }
      if (sheet.comments?.length) {
        out.push("### Hücre notları", ...sheet.comments.map(({ ref, author, text }) => ({ list: `- ${ref}${author ? ` (${author})` : ""}: ${inline([{ text }], "cell").replaceAll("\\|", "|")}` })));
      }
      const { headerFooter = {} } = grid;
      const heads = [...new Set(Object.values(headerFooter).filter(value => typeof value === "string").map(headText).filter(text => /\p{L}/u.test(text.replace(/\{[^}]*\}/g, ""))))];
      if (heads.length) out.push("### Üstbilgi ve altbilgi", ...heads.map(text => ({ list: `- ${inline([{ text }])}` })));
    }
  }
  const names = workbook.definedNames.filter(({ name }) => !paperNames.test(name));
  if (extras && names.length) out.push("## Tanımlı adlar", ...names.map(({ name, value }) => ({ list: `- ${inline([{ text: name }])}: \`${value}\`` })));

  const warnings = [];
  if (counts.uncalculated) warnings.push(`${counts.uncalculated} formülün sonucu dosyada kayıtlı değil, hücresi boş görünür. Dosyayı Excel’de açıp kaydedin ve yeniden deneyin.`);
  if (counts.rounded && !exact) warnings.push(`${counts.rounded.toLocaleString("tr")} sayı Excel’de göründüğü gibi yuvarlanmış yazıldı. Tamamını görmek için “Tam değeri de yaz”ı seçin.`);
  if (skippedSheets) warnings.push(`${skippedSheets} gizli sayfa eklenmedi.`);
  if (skippedLines) warnings.push(`${skippedLines} gizli satır veya sütun eklenmedi.`);
  return { blocks: out, warnings, details: [["sayfa_sayısı", workbook.sheets.length - skippedSheets], ["dolu_hücre", cellCount]], counts: drawings.counts };
}
