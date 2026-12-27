// Finds the lines that open an item of a list or a note at the foot of the page.
import { describe, textOf } from "./segments.js";
import { ornament, readMarker } from "./text.js";
import { centerY, commonValue, median, width } from "./util.js";

// Bullets painted as small shapes in front of a line.
export function attachBullets(lines, bullets) {
  const left = [];
  for (const bullet of bullets) {
    const line = lines.find(item => bullet.box[2] <= item.box[0] + 1 && item.box[0] - bullet.box[2] < item.size * 3.2 &&
      centerY(bullet.box) > item.base - item.size * 0.8 && centerY(bullet.box) < item.base + item.size * 0.15);
    if (line) line.bullet = bullet;
    else left.push(bullet);
  }
  return left;
}

// Where the text of an item starts, after a marker of so many letters. Spaces do not count,
// because some of them only show as gaps.
function textStart(line, count) {
  let rest = count;
  for (const item of line.items) {
    let index = 0;
    while (index < item.text.length && (rest > 0 || !item.text[index].trim())) {
      if (item.text[index].trim()) rest -= 1;
      index += 1;
    }
    if (index < item.text.length) return item.chars?.[index] ?? item.box[0] + width(item.box) * index / item.text.length;
  }
  return line.box[2];
}

// Sets line.marker and line.textLeft on lines that open an item. Numbers need company: a lone
// "1998." at the start of a line is part of a sentence.
export function findMarkers(leaves) {
  const lines = leaves.flatMap(leaf => leaf.entries ? [] : leaf.lines);
  const open = [];
  lines.forEach((line, index) => {
    if (line.code || line.noteMark) return;
    if (line.bullet) {
      line.marker = { kind: "bullet", style: "shape", value: null, count: 0 };
      line.textLeft = line.box[0];
      line.markerLeft = line.bullet.box[0];
      return;
    }
    const text = textOf(line);
    const marker = readMarker(text);
    if (!marker || ornament.test(text)) return;
    const rest = text.slice(marker.length);
    marker.count = text.slice(0, marker.length).replace(/\s/g, "").length;
    // A lone bullet can stand on a line of its own, numbers cannot.
    if (!rest.trim() && marker.kind !== "bullet") return;
    open.push({ line, marker, index, x: line.box[0], start: textStart(line, marker.count), rest });
  });
  const accept = ({ line, marker, start }) => {
    if (line.marker) return;
    line.marker = marker;
    line.textLeft = start;
    line.markerLeft = line.box[0];
  };
  const near = (a, b) => b.index - a.index < 90 && Math.abs((a.x - a.line.start) - (b.x - b.line.start)) < a.line.size * 1.2;
  open.forEach((entry, position) => {
    const { line, marker } = entry;
    if (marker.kind === "bullet") accept(entry);
    if (marker.kind === "dash") {
      // Dialogue starts with a dash as well. In a list the text hangs beside the dash.
      const next = lines[entry.index + 1];
      const hangs = next && next.leaf === line.leaf && !readMarker(textOf(next)) && Math.abs(next.box[0] - entry.start) < line.size * 0.25 && line.box[0] < next.box[0] - line.size * 0.4;
      const wide = entry.start - line.box[0] > line.size * 1.25;
      entry.hangs = hangs || wide;
      if (marker.style === "*" || entry.hangs) entry.likely = true;
    }
    if (marker.kind !== "number" && marker.kind !== "letter") return;
    const options = marker.options || [marker];
    for (const option of options) {
      const follower = open.slice(position + 1, position + 40).find(other => (other.marker.options || [other.marker]).some(item => item.style === option.style && item.value === option.value + 1) &&
        other.marker.upper === marker.upper && near(entry, other));
      if (!follower) continue;
      // A chain has to begin at its start or go on from an earlier page.
      if (!line.marker && option.value > 1 && !line.chained) {
        const hanging = lines[entry.index + 1]?.box[0] > line.box[0] + line.size * 0.6;
        if (option.value > 3 && !hanging) continue;
      }
      accept({ ...entry, marker: { ...marker, ...option } });
      follower.line.chained = true;
      const chosen = (follower.marker.options || [follower.marker]).find(item => item.style === option.style && item.value === option.value + 1);
      accept({ ...follower, marker: { ...follower.marker, ...chosen } });
      break;
    }
    // A single item counts when its text hangs beside the number.
    const next = lines[entry.index + 1];
    if (!line.marker && marker.value === 1 && next?.leaf === line.leaf && Math.abs(next.box[0] - entry.start) < line.size * 0.2 && entry.start - line.box[0] > line.size * 0.8) accept(entry);
  });
  const dashes = open.filter(entry => entry.marker.kind === "dash");
  const listDashes = dashes.filter(entry => entry.likely);
  // In a novel most dashes open speech; there a dash is no bullet, wherever it stands.
  const speech = dashes.length > 6 && listDashes.length < dashes.length * 0.3;
  for (const entry of dashes) {
    const alike = listDashes.some(other => other !== entry && Math.abs(other.index - entry.index) < 30 && other.marker.style === entry.marker.style && Math.abs(other.x - entry.x) < entry.line.size * 0.6);
    if (!speech && (entry.likely || alike)) accept(entry);
  }
}

// Reads "DAVACI   : Ayşe Örnek": where the colon and the value stand, and whether a gap or bold
// type sets the label apart.
function readLabel(line) {
  if (!/^\s*\p{L}[^:]{0,38}:\s*\S/u.test(textOf(line)) || textOf(line).split(":")[0].trim().split(/\s+/).length > 5) return null;
  const letters = line.items.flatMap(item => [...item.text].map((letter, index) => ({
    letter, bold: item.bold, from: item.chars?.[index] ?? item.box[0], to: item.chars?.[index + 1] ?? item.box[2],
  }))).filter(({ letter }) => letter.trim());
  const at = letters.findIndex(({ letter }) => letter === ":");
  const [label, colon, value] = [letters[at - 1], letters[at], letters[at + 1]];
  if (!label || !value) return null;
  const apart = Math.max(colon.from - label.to, value.from - colon.to) > line.size * 0.6 || (letters.slice(0, at).every(({ bold }) => bold) && !value.bold);
  return { line, left: line.box[0], colon: colon.from, value: value.from, apart };
}

// Rows of a label, a colon and a value, as at the head of a court paper. Rows below each other
// share the place of the colon or of the value, which running text does not. Each is a row of its
// own, and its value goes on where it began.
export function findLabelRows(leaf) {
  let above = null;
  leaf.lines.forEach((line, index) => {
    const row = line.code || line.marker || line.noteZone ? null : readLabel(line);
    if (!row) return;
    const near = value => Math.abs(value) < line.size * 0.35;
    if (above && index - above.index <= 5 && near(row.left - above.left) && (near(row.colon - above.colon) || near(row.value - above.value)) && (row.apart || above.apart)) {
      for (const { line: own, value } of [above, row]) {
        own.label = true;
        own.textLeft = value;
      }
    }
    above = { ...row, index };
  });
}

const noteSign = /^\s*(\[?\d{1,3}\]?|[*†‡§¶]{1,3}|[a-z])\s*$/u;

// Notes at the foot: small type that starts with a raised number or sign, often under a short rule.
export function findNoteMarks(leaf, rules, book, page) {
  const { lines } = leaf;
  lines.forEach((line, index) => {
    if (line.code) return;
    const small = line.size < book.size * 0.95;
    const above = lines[index - 1];
    const ruled = rules.some(rule => rule.direction === "level" && rule.box[1] < line.base - line.size * 0.4 && rule.box[1] > (above ? above.base - 1 : rule.box[1] - 1) &&
      line.base - rule.box[1] < line.size * 4.5 && rule.box[0] < line.box[2] && rule.box[2] > line.box[0]);
    if (ruled) line.underRule = true;
    const [first, second] = line.items;
    const raised = second && noteSign.test(first.text) && first.size < line.size * 0.9 && line.base - first.base > line.size * 0.12;
    const low = line.base > page.height * 0.45;
    const inNotes = above?.noteMark || above?.noteZone || line.underRule;
    if (inNotes && small && low) line.noteZone = true;
    if (raised && (small && low || line.underRule || line.noteZone)) {
      line.noteMark = { sign: first.text.trim().replace(/[[\]]/g, ""), count: first.text.replace(/\s/g, "").length };
      return;
    }
    if (!small || !low || !(line.underRule || line.noteZone)) return;
    // The sign can be part of the text, as a raised letter or as a small digit of the same font.
    const joined = /^\s*(\d{0,2}[⁰¹²³⁴-⁹]{1,3}|\d{1,3}(?=\p{Lu}\p{Ll}))/u.exec(textOf(line));
    if (joined) {
      line.noteMark = { sign: joined[1].normalize("NFKC"), count: joined[1].length };
      return;
    }
    const plain = /^\s*(\[?(\d{1,3})\]?[.)]?|([*†‡§]{1,3}))\s+(?=\S)/u.exec(textOf(line));
    if (!plain) return;
    const previous = lines.slice(0, index).findLast(item => item.noteMark)?.noteMark.sign;
    if (!plain[2] || !previous || Number(plain[2]) === Number(previous) + 1) line.noteMark = { sign: plain[2] || plain[3], count: plain[0].replace(/\s/g, "").length };
  });
}

// Lines in a type of fixed width that stand apart are program text.
export function findCode(leaf, book) {
  if (book.mono) return;
  const { lines } = leaf;
  // The number or bullet of a list is set in the type of the text, also when the item is not.
  const isMono = line => !line.bullet && describe(line).mono >= 0.9 && line.items[0].mono;
  for (let index = 0; index < lines.length; index += 1) {
    if (!isMono(lines[index])) continue;
    let end = index;
    while (end + 1 < lines.length && isMono(lines[end + 1]) && lines[end + 1].base - lines[end].base < lines[end].size * 4) end += 1;
    const group = lines.slice(index, end + 1);
    const [before, after] = [lines[index - 1], lines[end + 1]];
    const usual = book.leading.get(Math.round(book.size * 2) / 2) || book.size * 1.2;
    const words = group.map(textOf).join(" ");
    // A long name or address inside a paragraph can fill a line of its own.
    const flush = before && Math.abs(group[0].box[0] - (lines[index - 2] ? Math.min(before.box[0], lines[index - 2].box[0]) : before.box[0])) < book.size * 0.3;
    const tight = before && group[0].base - before.base < usual * 1.12;
    const room = before && before.limit - before.box[2];
    const first = textOf(group[0]).split(" ")[0].length / Math.max(1, textOf(group[0]).length) * width(group[0].box);
    const filled = before && (room < book.size * 5 || room < first + book.size);
    const partOfText = group.length <= 2 && flush && tight && filled && !/[:.]$/.test(textOf(before)) && describe(before).mono < 0.9 && (!after || after.base - group.at(-1).base < usual * 1.12);
    const isHeading = group.length <= 2 && group.every(line => line.size > book.size * 1.12);
    // The term of an explained list: one line, with its explanation further in below it.
    const isTerm = group.length === 1 && after && after.box[0] > group[0].box[0] + book.size * 1.2 && after.base - group[0].base < usual * 1.3 && Math.abs(group[0].box[0] - leaf.x0) < book.size * 0.6;
    if (!partOfText && !isHeading && !isTerm && (words.length > 1 || /[^\p{L}\p{N}]/u.test(words))) for (const line of group) line.code = true;
    index = end;
  }
}

// The lines of a code block with their indents and empty lines.
export function codeLines(lines) {
  const widths = [];
  for (const line of lines) for (const item of line.items) if (item.text.length > 2) widths.push((item.box[2] - item.box[0]) / item.text.length);
  const letter = median(widths) || lines[0].size * 0.6;
  const x0 = Math.min(...lines.map(line => line.box[0]));
  const steps = lines.slice(1).map((line, index) => line.base - lines[index].base).filter(step => step > 0);
  const step = Math.min(commonValue(steps, letter * 0.3) || Infinity, lines[0].size * 1.6);
  const result = [];
  lines.forEach((line, index) => {
    if (index && line.page === lines[index - 1].page) {
      const gap = line.base - lines[index - 1].base;
      if (gap > step * 1.6) result.push(...Array(Math.min(2, Math.round(gap / step) - 1)).fill(""));
    }
    let text = "";
    for (const item of line.items) {
      const column = Math.max(0, Math.round((item.box[0] - x0) / letter));
      const length = [...text].length;
      if (!text) text = " ".repeat(column);
      else if (column > length) text += " ".repeat(column - length);
      text += item.text.replace(/[\u00a0\t]/g, " ").replace(/\u00ad/g, "-");
    }
    result.push(text.trimEnd());
  });
  return result;
}
