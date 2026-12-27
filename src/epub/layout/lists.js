// Puts the items found one by one together to lists, with lists inside lists.

const ordered = marker => marker.kind === "number" || marker.kind === "letter";

// The kind of numbers, as the type attribute of an ordered list in HTML names them.
function numbering({ style, upper }) {
  const kind = /[ai]$/.exec(style)?.[0];
  return kind && (upper ? kind.toUpperCase() : kind);
}

function opensList(item) {
  const list = { type: "list", ordered: ordered(item.marker), items: [], page: item.page };
  const kind = item.marker.kind === "letter" && numbering(item.marker);
  if (kind) list.numbering = kind;
  if (list.ordered && item.marker.value > 1) list.start = item.marker.value;
  return list;
}

const fits = (level, item) => {
  if (ordered(level.last.marker) !== ordered(item.marker)) return false;
  if (!ordered(item.marker)) return true;
  return level.last.marker.style === item.marker.style && item.marker.value === level.last.marker.value + 1;
};

export function buildLists(blocks) {
  const result = [];
  let levels = [];
  for (const block of blocks) {
    if (block.type !== "item") {
      // Notes at the foot of a page and pictures beside the items do not end the list.
      if (block.type !== "note" && !block.beside) levels = [];
      delete block.beside;
      result.push(block);
      continue;
    }
    const entry = { runs: block.runs };
    const step = 6;
    const moved = levels.length && levels.at(-1).last.leaf !== block.leaf;
    const left = item => item.left - (item.leaf.x0 || 0);
    // Back to the level this item belongs to.
    while (levels.length > 1 && left(block) < left(levels.at(-1).last) - step) levels.pop();
    const level = levels.at(-1);
    const deeper = level && (left(block) > left(level.last) + step && !(moved && fits(level, block) && ordered(block.marker)));
    if (level && !deeper && fits(level, block)) {
      level.list.items.push(entry);
      level.last = block;
      level.entry = entry;
      continue;
    }
    if (level && !deeper) {
      const other = levels.findLastIndex(item => fits(item, block) && Math.abs(left(item.last) - left(block)) <= step);
      if (other >= 0) {
        levels = levels.slice(0, other + 1);
        levels[other].list.items.push(entry);
        levels[other].last = block;
        levels[other].entry = entry;
        continue;
      }
    }
    const list = opensList(block);
    list.items.push(entry);
    if (deeper) {
      if (level.entry.children) {
        // Two kinds of lists in one item: the second one goes on in the first.
        level.entry.children.items.push(entry);
        levels.push({ list: level.entry.children, last: block, entry });
        continue;
      }
      delete list.type;
      delete list.page;
      level.entry.children = list;
    } else {
      levels = levels.length > 1 && left(levels.at(-1).last) > left(levels[0].last) + step ? levels.slice(0, 1) : [];
      if (levels.length) {
        const parent = levels[0].entry;
        if (parent.children) parent.children.items.push(entry);
        else {
          delete list.type;
          delete list.page;
          parent.children = list;
        }
        levels.push({ list: parent.children, last: block, entry });
        continue;
      }
      result.push(list);
    }
    levels.push({ list, last: block, entry });
  }
  return result;
}
