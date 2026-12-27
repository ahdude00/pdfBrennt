// Notes at the foot of the page and the raised numbers that lead to them.
import { makeRuns } from "./runs.js";
import { textOf } from "./segments.js";
import { endsSentence, notesTitle, startsLower } from "./text.js";

const plainSign = text => text.replace(/[\s[\]().,]/g, "");

// Turns the note paragraphs into note blocks. Returns them as [{ page, sign, block }].
export function collectNotes(nodes, book) {
  const notes = [];
  let last = null;
  for (const node of nodes) {
    if (node.kind !== "text" || !node.block.note || node.block.heading) continue;
    const { block } = node;
    const [first] = block.lines;
    const page = first.page;
    if (first.noteMark) {
      last = { page, sign: plainSign(first.noteMark.sign), top: first.box[1], lines: [...block.lines], count: first.noteMark.count };
      block.noteBlock = { type: "note", id: `n${notes.length + 1}`, marker: last.sign, runs: [], page };
      last.block = block.noteBlock;
      notes.push(last);
      continue;
    }
    // Small text below the rule without a sign: the last note goes on, also from the page before.
    const goesOn = last && (last.page === page || (last.page === page - 1 && (!endsSentence(textOf(last.lines.at(-1))) || startsLower(textOf(first)))));
    if (goesOn && Math.abs(last.lines[0].size - first.size) < first.size * 0.06) {
      last.lines.push(...block.lines);
      last.page = page;
      block.drop = true;
    }
  }
  for (const note of notes) {
    note.block.runs = makeRuns(note.lines, book, { skip: note.count });
    note.page = note.block.page;
  }
  for (let index = nodes.length - 1; index >= 0; index -= 1) if (nodes[index].block?.drop) nodes.splice(index, 1);
  return notes.filter(note => note.block.runs.length);
}

const units = /(?:^|[\s\d(])(?:k|c|m|d|µ|n)?(?:m|s|g|l|A|V|W|N|J|Hz|Pa)$/;

function eachRuns(blocks, visit) {
  const list = item => {
    visit(item.runs, item.page);
    if (item.children) item.children.items.forEach(child => list({ ...child, page: item.page }));
  };
  for (const block of blocks) {
    if (block.type === "note") continue;
    if (block.runs) visit(block.runs, block.page, block);
    if (block.caption) visit(block.caption, block.page, block);
    if (block.type === "list") block.items.forEach(item => list({ ...item, page: block.page }));
    if (block.type === "table") for (const cell of block.rows.flat()) visit(cell.runs, block.page, block);
  }
}

// Links raised numbers to their notes. x² or km² stay what they are.
export function linkNotes(blocks, notes) {
  if (!notes.length) return;
  const candidates = [];
  const linked = [];
  eachRuns(blocks, (runs, page) => runs.forEach((run, index) => {
    // Some programs raise the sign and some only make it a link that leads to the note.
    if (!run.sup) {
      const { link, text } = run;
      if (link?.page && /^\s*\[?(\d{1,3}|[*†‡§])\]?\s*$/u.test(text)) linked.push({ run, sign: plainSign(text), page, link });
      return;
    }
    const before = runs.slice(0, index).map(item => item.text).join("");
    const word = /[\p{L}\p{N}]+$/u.exec(before)?.[0] || "";
    // After a digit or a single letter a raised number is an exponent; after a word or a full stop it is a note.
    const weak = /\p{N}$/u.test(word) || [...word].length === 1 || units.test(before) || (!before.trim() && index === 0);
    const exponent = /\p{N}$/u.test(word) || units.test(before);
    for (const sign of run.text.split(/[\s,;]+/).map(plainSign).filter(Boolean)) candidates.push({ run, sign, page, weak, exponent });
  }));
  const taken = new Set();
  for (const note of notes) {
    const direct = linked.find(({ run, sign, link }) => !taken.has(run) && sign === note.sign && link.page === note.page &&
      (link.y === null || Math.abs(link.y - note.top) < note.lines[0].size * 4));
    if (direct) {
      taken.add(direct.run);
      direct.run.note = note.block.id;
      direct.run.sup = true;
      delete direct.run.link;
      continue;
    }
    // A paragraph that began on an earlier page can hold the number.
    const fitting = candidates.filter(({ run, sign, page }) => sign === note.sign && !taken.has(run) && page <= note.page && page >= note.page - 2);
    const best = fitting.filter(item => !item.weak && item.page === note.page)[0] || fitting.filter(item => !item.weak).at(-1) ||
fitting.find(item => item.weak && !item.exponent && item.page === note.page);
    if (!best) continue;
    taken.add(best.run);
    best.run.note = note.block.id;
    delete best.run.link;
  }
}


// A numbered list below a title such as "Notes" at the end of a chapter or of the book.
export function linkEndnotes(blocks) {
  let from = 0;
  for (let index = 0; index < blocks.length; index += 1) {
    const [title, list] = [blocks[index], blocks[index + 1]];
    if (title.type !== "heading" || list?.type !== "list" || !list.ordered || !notesTitle.test(title.runs.map(run => run.text).join(""))) continue;
    const open = new Map();
    eachRuns(blocks.slice(from, index), runs => {
      for (const run of runs) if (run.sup && !run.note && /^\s*\d{1,3}\s*$/.test(run.text) && !open.has(Number(run.text))) open.set(Number(run.text), run);
    });
    const start = list.start || 1;
    const found = list.items.filter((_, at) => open.has(start + at));
    if (found.length < 2 || found.length < list.items.length * 0.6 || list.items.some(item => item.children)) continue;
    const notes = list.items.map((item, at) => {
      const note = { type: "note", id: `e${index}-${start + at}`, marker: String(start + at), runs: item.runs, page: list.page };
      const run = open.get(start + at);
      if (run) {
        run.note = note.id;
        delete run.link;
      }
      return note;
    });
    blocks.splice(index + 1, 1, ...notes);
    index += notes.length;
    from = index + 1;
  }
}
