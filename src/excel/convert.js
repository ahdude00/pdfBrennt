// XLSX → PDF conversion core. It has no browser dependencies: the caller supplies the
// bundled fonts through `loadFont`.
import { Ream, parseTtf, xlsxReader } from "reamkit";
import { projectSheetDoc } from "../../node_modules/reamkit/dist/esm/excel/sheet-to-flow.js";
import { fontSource, OfficeError, openDocument, renderFlow } from "../office/shared.js";
import { setNumberLocale } from "./number-format.js";

const names = { format: "XLSX", extension: ".xlsx", program: "Excel’de", legacyExtension: ".xls" };
export const pageLayouts = ["original", "fit", "fit-landscape"];

const open = bytes => openDocument(bytes, input => {
  const document = Ream.parse(input, { readers: [xlsxReader] });
  if (!document.sheet) throw new Error("Not a workbook.");
  return document;
}, names);

const isEmpty = sheet => !sheet.grid.cells.length && !sheet.charts?.length && !sheet.images?.length && !sheet.shapes?.length;

function visibleSheets(workbook) {
  return workbook.sheets.filter(sheet => !sheet.hidden);
}

export function inspectExcel(bytes) {
  const { sheet: workbook } = open(bytes);
  if (visibleSheets(workbook).every(isEmpty)) throw new OfficeError("Çalışma kitabında yazdırılacak bir şey yok.");
}

export const turkishErrors = {
  "#DIV/0!": "#SAYI/0!", "#N/A": "#YOK", "#NAME?": "#AD?", "#NULL!": "#BOŞ!", "#NUM!": "#SAYI!", "#REF!": "#BAŞV!", "#VALUE!": "#DEĞER!",
};

// Logical values and errors in the words of a Turkish Excel. A logical value becomes text and
// keeps the centred place that Excel gives it.
function translateValues(workbook) {
  const cellXfs = [...workbook.styles.cellXfs];
  const centred = new Map();
  const centredStyle = index => {
    if (!centred.has(index)) {
      const style = cellXfs[index] ?? {};
      if (style.alignment?.horizontal && style.alignment.horizontal !== "general") return index;
      centred.set(index, cellXfs.push({ ...style, alignment: { ...style.alignment, horizontal: "center" } }) - 1);
    }
    return centred.get(index);
  };
  const sheets = workbook.sheets.map(sheet => ({
    ...sheet,
    grid: {
      ...sheet.grid,
      cells: sheet.grid.cells.map(cell => {
        if (cell.type === "b") return { ...cell, type: "str", rawValue: cell.rawValue === "1" ? "DOĞRU" : "YANLIŞ", styleIndex: centredStyle(cell.styleIndex ?? 0) };
        if (cell.type === "e") return { ...cell, rawValue: turkishErrors[cell.rawValue] ?? cell.rawValue };
        return cell;
      }),
    },
  }));
  return { ...workbook, sheets, styles: { ...workbook.styles, cellXfs } };
}

// Puts all columns of a sheet on the width of one page. Rows go on to as many pages as they need.
function fitColumns(workbook, landscape) {
  return {
    ...workbook,
    sheets: workbook.sheets.map(sheet => ({
      ...sheet,
      grid: {
        ...sheet.grid, fitToPage: true,
        pageSetup: { ...sheet.grid.pageSetup, fitToWidth: 1, fitToHeight: 0, ...(landscape ? { orientation: "landscape" } : {}) },
      },
    })),
  };
}

// The engine stacks the letters of turned text one under another. Here such cells are laid out as
// wrapped text, marked in the name of their font, and turned once the engine has built the table.
const turnMark = "\u0001";
const upright = 255; // Excel's own stacked text

function markTurnedText(workbook) {
  const fonts = [...workbook.styles.fonts];
  const cellXfs = workbook.styles.cellXfs.map(style => {
    const angle = style.alignment?.textRotation;
    if (!angle || angle === upright) return style;
    const font = fonts[style.fontId] ?? {};
    const { horizontal = "general", vertical = "bottom" } = style.alignment;
    const fontId = fonts.push({ ...font, name: [font.name ?? "Calibri", angle, horizontal, vertical].join(turnMark) }) - 1;
    return { ...style, fontId, alignment: { ...style.alignment, textRotation: undefined, wrapText: true } };
  });
  return { ...workbook, styles: { ...workbook.styles, fonts, cellXfs } };
}

function turnMarkedText(flow) {
  let slanted = false;
  const visit = value => {
    if (!value || typeof value !== "object" || ArrayBuffer.isView(value)) return;
    if (value instanceof Map) {
      value.forEach(visit);
      return;
    }
    if (value.properties && Array.isArray(value.content)) {
      const paragraphs = value.content.filter(({ kind }) => kind === "paragraph").map(({ paragraph }) => paragraph);
      const marked = paragraphs.flatMap(({ runs }) => runs).filter(({ properties }) => properties.fontFamily?.ascii?.includes(turnMark));
      if (marked.length) {
        const [, angle, horizontal, vertical] = marked[0].properties.fontFamily.ascii.split(turnMark);
        const up = Number(angle) <= 90;
        slanted ||= ![90, 180].includes(Number(angle));
        for (const run of marked) run.properties = { ...run.properties, fontFamily: { ascii: run.properties.fontFamily.ascii.split(turnMark)[0] } };
        // The lines now run along the height of the cell, so its two alignments change places.
        const alongHeight = { top: up ? "right" : "left", center: "center" }[vertical] ?? (up ? "left" : "right");
        const acrossWidth = { center: "center", right: up ? "bottom" : "top" }[horizontal] ?? (up ? "top" : "bottom");
        for (const paragraph of paragraphs) paragraph.properties = { ...paragraph.properties, alignment: alongHeight };
        value.properties = { ...value.properties, textDirection: up ? "vert270" : "vert", verticalAlign: acrossWidth };
        return;
      }
    }
    Object.values(value).forEach(visit);
  };
  visit(flow.body);
  return slanted;
}

// A column's width counts digits of the workbook's default font, rounded to a screen pixel.
async function digitWidth(workbook, provider) {
  const font = workbook.styles.fonts[workbook.styles.cellXfs[0]?.fontId ?? 0];
  const answer = await provider.resolve({ family: font?.name ?? "Calibri", bold: false, italic: false });
  if (answer.kind !== "bytes") return undefined;
  const parsed = parseTtf(answer.bytes);
  const advance = parsed.advanceWidths[parsed.glyphForCodepoint(0x30)] / parsed.unitsPerEm;
  const pixels = Math.round(advance * (font?.sizePt ?? 11) * 96 / 72);
  return pixels > 0 ? pixels * 72 / 96 : undefined;
}

export async function convertExcel(bytes, { customFonts = new Map(), loadFont, layout = "original", numbers = "tr", fileName }) {
  const document = open(bytes);
  // Reading reports what it could not take over, then the engine's own first layout, which is not used.
  const losses = [...document.readLosses];
  const uncalculated = visibleSheets(document.sheet).some(sheet => sheet.grid.cells.some(cell => cell.uncalculated));
  let workbook = markTurnedText(document.sheet);
  if (numbers === "tr") workbook = translateValues(workbook);
  if (layout !== "original") workbook = fitColumns(workbook, layout === "fit-landscape");
  setNumberLocale(numbers);
  const fonts = fontSource(undefined, customFonts, loadFont);
  const digitWidthPt = await digitWidth(workbook, fonts.provider);
  const flow = projectSheetDoc(workbook, { fileName, losses, outlineEntries: true, ...(digitWidthPt ? { digitWidthPt } : {}) });
  const slanted = turnMarkedText(flow);
  const result = await renderFlow(flow, losses, { fonts, loadFont, numbers });
  if (losses.some(({ detail }) => /grid clipped|text budget/u.test(detail))) {
    result.warnings.unshift("Tablo çok büyük olduğu için bir bölümü PDF’ye aktarılamadı. Excel’de baskı alanını daraltıp yeniden deneyin.");
  }
  if (uncalculated) result.warnings.push("Bazı formüllerin sonucu dosyada kayıtlı değil, bu hücreler boş görünür. Dosyayı Excel’de açıp kaydedin ve yeniden deneyin.");
  if (slanted) result.warnings.push("Eğik yazılar PDF’de dikey çizildi.");
  return result;
}
