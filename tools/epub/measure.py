"""The numbers: words, order, paragraphs, headings, running heads, tables, pictures of one EPUB against the truth."""
import collections, difflib, re, statistics, unicodedata

from align import align, grow, order_share
from sources import tokens

PROSE = {"p", "li", "dt", "dd", "h"}
LABEL = (r"(?:chapter|appendix|part|section|cap[íi]tulo|ap[ée]ndice|parte|secci[óo]n|chapitre|annexe|partie|kapitel|anhang|"
         r"teil|abschnitt|b[öo]l[üu]m|ek|k[ıi]s[ıi]m)")
NUMBER = r"(?:\d{1,3}|[a-z]|[ivxlc]{1,6})(?:\.\d{1,3})*"
CONTENT_TITLES = (
    "Contents", "Table of Contents", "Index", "List of Figures", "List of Tables", "Short Contents", "İçindekiler", "Dizin",
    "Şekil Listesi", "Tablo Listesi", "Tablo Listeleri", "Índice", "Índice general", "Tabla de contenidos", "Table des matières", "Sommaire", "Contenidos",
    "Sumário", "Índice remissivo", "Lista de Figuras", "Lista de Tabelas", "Índice alfabético", "Table des figures", "Liste des tableaux", "Inhaltsverzeichnis")


def spans(units):
    words, ranges = [], []
    for unit in units:
        ranges.append((len(words), len(words) + len(unit.tokens)))
        words += unit.tokens
    return words, ranges


def share(part, whole):
    return part / whole if whole else None


def f1(precision, recall):
    if precision is None or recall is None:
        return None
    return 2 * precision * recall / (precision + recall) if precision + recall else 0.0


# ---------------------------------------------------------------- truth

def keep_printed(units, readings):
    """Drop blocks of the HTML that the PDF does not contain (other versions, web-only parts). One of the two
    readings of the PDF is enough to keep a block."""
    words, ranges = spans(units)
    kept = []
    for reading in readings:
        out = align(words, reading, ranges)
        kept.append({index for index, (start, end) in enumerate(ranges)
                     if sum(1 for value in out[start:end] if value >= 0) >= 0.5 * (end - start)})
    first, second = kept
    # Blocks only the second reader saw are remembered: poppler's lines cannot vouch for them.
    return ([unit for index, unit in enumerate(units) if index in first | second],
            {id(units[index]) for index in second - first})


# ---------------------------------------------------------------- words

def bag(truth, found):
    left, right = collections.Counter(truth), collections.Counter(found)
    return sum((left & right).values())


# ---------------------------------------------------------------- paragraphs against blocks of the HTML

def paragraphs(truth, output, out):
    """Every block start is a boundary. The two texts form a graph: a true block spread over n output blocks was split
    n-1 times, an output block holding n true blocks swallowed n-1 boundaries. Position and order do not matter, so a
    page number between two halves does not hide the split."""
    _, truth_ranges = spans(truth)
    owner = []
    for index, unit in enumerate(output):
        owner += [index] * len(unit.tokens)
    table_first = {}
    group = []          # a table counts as one block, its cells are measured elsewhere
    for index, unit in enumerate(truth):
        group.append(table_first.setdefault(unit.table, index) if unit.table else index)
    edges, sizes = collections.Counter(), collections.Counter()
    judged = collections.Counter()
    for index, (start, end) in enumerate(truth_ranges):
        sizes[group[index]] += end - start
        for value in out[start:end]:
            if value >= 0:
                edges[group[index], owner[value]] += 1
                judged[owner[value]] += 1
    links = collections.defaultdict(list)
    back = collections.defaultdict(list)
    for (t, o), weight in edges.items():
        if weight >= 3 or weight >= 0.5 * min(sizes[t], judged[o]):
            links[t].append(o)
            back[o].append(t)
    prose = [index for index, unit in enumerate(truth) if group[index] == index and not unit.table and unit.kind in PROSE]
    splits = sum(max(0, len(links[t]) - 1) for t in prose)
    broken = sum(len(links[t]) > 1 for t in prose)
    prose_set = set(prose)
    blocks = [o for o, ts in back.items() if any(t in prose_set for t in ts)]
    joins = 0
    for o in blocks:
        ts = back[o]
        joins += len(ts) - 1
        # "term  explanation" printed on one line may stay one block
        kinds = collections.Counter(truth[t].pair for t in ts if truth[t].pair)
        joins -= sum(min(count - 1, sum(truth[t].kind == "dt" and truth[t].pair == pair for t in ts))
                     for pair, count in kinds.items())
    found = [t for t in prose if links[t]]
    recall = share(max(0, len(found) - joins), len(prose))
    precision = share(max(0, len(blocks) - splits), len(blocks))
    long_ones = [t for t in prose if sizes[t] >= 8]
    whole = sum(1 for t in long_ones if len(links[t]) == 1 and back[links[t][0]] == [t]
                and output[links[t][0]].kind != "svg" and edges[t, links[t][0]] >= 0.95 * sizes[t])
    cut = lambda text: text if len(text) < 70 else f"{text[:30]} … {text[-30:]}"
    samples = {
        "split": [" ¦ ".join(cut(output[o].text) for o in links[t][:4]) for t in prose if len(links[t]) > 1][:40],
        "joined": [" ¦ ".join(cut(truth[t].text) for t in back[o][:4]) for o in blocks if len(back[o]) > 1][:40],
        "lost": [cut(truth[t].text) for t in prose if not links[t]][:20]}
    return {"samples": samples, "truth": len(prose), "blocks": len(blocks), "splits": splits, "broken": broken, "joins": joins,
            "lost": len(prose) - len(found), "precision": precision, "recall": recall, "f1": f1(precision, recall),
            "whole": share(whole, len(long_ones)), "wholeCount": whole, "longCount": len(long_ones)}


# ---------------------------------------------------------------- paragraphs by a rule on the printed lines

LIST_START = re.compile(r"^\W*(?:[•◦▪■●○–—*\-·»]|\(?\d{1,3}[.)]|\(?[a-z][.)]|\[\d+\])(?:\s|$)")


def rule_pairs(lines):
    """Neighbouring lines that beyond doubt belong together ("same") or beyond doubt do not ("apart"). Everything
    doubtful is left out. Rule:
      same:  same column and left edge, same height, normal line distance, the first line filled to the right edge, the
             second no list item; or over a page or column change: the first line full, not ending a sentence, and the
             second starting with a small letter.
      apart: the first line ends a sentence or is short, the second starts with a capital or a bullet, and there is an
             extra gap; or it is indented and the next line returns to the left edge."""
    body = [line for line in lines if not line.head and line.tokens and not re.search(r"(\. ?){4,}", line.text)]
    pairs = []
    by_flow = collections.defaultdict(list)
    for line in body:
        by_flow[line.page, line.flow].append(line)
    leads = [b.y0 - a.y0 for a, b in zip(body, body[1:]) if a.page == b.page and 0 < b.y0 - a.y0 < 3 * (a.y1 - a.y0)
             and abs(a.x0 - b.x0) < 1.5]
    if not leads:
        return pairs
    lead = statistics.median(leads)
    heights = statistics.median(line.y1 - line.y0 for line in body)
    rights = {}
    for key, group in by_flow.items():
        # the right edge that at least three lines of this column share
        marks = collections.Counter(round(line.x1) for line in group if line.x1 - line.x0 > 8 * heights)
        edges = [x for x in marks if marks[x] + marks[x + 1] + marks[x - 1] >= 3]
        rights[key] = max(edges) if edges else None
    last_in_flow = {key: group[-1] for key, group in by_flow.items()}
    for at, (a, b) in enumerate(zip(body, body[1:])):
        if not (a.alone or a.x1 - a.x0 > 12 * heights) or not b.tokens:
            continue
        tall_a, tall_b = a.y1 - a.y0, b.y1 - b.y0
        if abs(tall_a - heights) > 0.1 * heights or abs(tall_b - heights) > 0.1 * heights:
            continue
        right = rights[a.page, a.flow]
        full = right is not None and a.x1 >= right - 2.5 and a.x1 - a.x0 > 12 * heights
        starts_small = b.text[0].islower()
        ends = bool(re.search(r"[.!?:…][\"”’»)\]]*$", a.text))
        if a.page != b.page or a.flow != b.flow:
            if (full or a.hyphen) and not ends and starts_small and last_in_flow[a.page, a.flow] is a and b.x1 - b.x0 > 4 * heights:
                pairs.append((a, b, "same"))
            continue
        step = b.y0 - a.y0
        if not a.alone or not b.alone or step <= 0:
            continue
        near = b.x0 - a.x0
        if full and abs(near) <= 1.5 and step <= 1.12 * lead and not LIST_START.match(b.text):
            pairs.append((a, b, "same"))
        elif not starts_small and (b.text[0].isupper() or LIST_START.match(b.text)) and ends:
            after = body[at + 2] if at + 2 < len(body) else None
            indent = near >= 0.7 * heights and near < 5 * heights and after and after.page == b.page and abs(after.x0 - a.x0) <= 1.5
            if (step >= 1.45 * lead and step < 4 * lead) or (indent and step <= 1.3 * lead):
                pairs.append((a, b, "apart"))
    return pairs


def rule_score(pairs, places, output, out):
    owner = []
    for index, unit in enumerate(output):
        owner += [index] * len(unit.tokens)
    counts = collections.Counter()
    for a, b, wish in pairs:
        left = next((out[at] for at in reversed(places[id(a)][-4:]) if out[at] >= 0), None)
        right = next((out[at] for at in places[id(b)][:4] if out[at] >= 0), None)
        if left is None or right is None:
            counts["unseen"] += 1
            continue
        together = owner[left] == owner[right] and output[owner[left]].kind != "svg"
        counts[wish, together] += 1
    good, bad_join, bad_split = counts["apart", False], counts["apart", True], counts["same", False]
    precision, recall = share(good, good + bad_split), share(good, good + bad_join)
    return {"same": counts["same", True] + bad_split, "split": bad_split, "apart": good + bad_join, "joined": bad_join,
            "unseen": counts["unseen"], "precision": precision, "recall": recall, "f1": f1(precision, recall)}


# ---------------------------------------------------------------- headings

def heading_forms(text):
    """The heading with and without its number, plain letters only: spacing, punctuation and accents do not matter
    (bookmarks of older programs have lost the accents)."""
    text = "".join(sign for sign in unicodedata.normalize("NFKD", text) if not unicodedata.combining(sign)).replace("ı", "i")
    plain = "".join(tokens(text))
    bare = re.sub(rf"^\s*{LABEL}\s+{NUMBER}\b[\s.:)–—-]*", "", text, flags=re.I)
    bare = re.sub(rf"^\s*{NUMBER}\.?(?:[\s:)–—-]+|$)", "", bare, flags=re.I)
    return plain, "".join(tokens(bare))


def same_heading(a, b):
    if a[0] == b[0] or (a[1] and a[1] == b[1]):
        return True
    if min(len(a[1]), len(b[1])) < 6:
        return False
    return difflib.SequenceMatcher(None, a[1], b[1], autojunk=False).ratio() >= 0.9


def headings(truth, output, first_page, judged=None, repeated=frozenset()):
    """truth: [(text, level)]. Contents and index titles and the lines of the title page are neither right nor wrong.
    Where the PDF has parts the HTML does not have, nobody knows its headings: `judged` holds the output blocks that share
    words with the truth. A block outside of it is only wrong when it repeats a known heading, a running head or a line
    of the printed contents (`repeated`)."""
    contents = {heading_forms(title)[0] for title in CONTENT_TITLES}
    truth = [(text, level) for text, level in truth if heading_forms(text)[0] not in contents]
    wanted = [(heading_forms(text), level) for text, level in truth]
    found = [(heading_forms(unit.text), unit.level) for unit in output if unit.kind == "h"]
    unknown = [judged is not None and index not in judged for index, unit in enumerate(output) if unit.kind == "h"]
    exact = collections.defaultdict(list)
    for index, (form, _) in enumerate(wanted):
        for text in set(form):
            if text:
                exact[text].append(index)
    taken, matched, neutral, unmatched = {}, [], 0, []
    for at, (form, level) in enumerate(found):
        expected = matched[-1][0] if matched else -1
        spots = [index for text in form for index in exact.get(text, []) if index not in taken] if form[0] else []
        if spots:
            index = min(spots, key=lambda spot: abs(spot - expected - 1))
            taken[index] = at
            matched.append((index, at))
        else:
            unmatched.append(at)
    for at in list(unmatched):
        form = found[at][0]
        index = next((i for i, (other, _) in enumerate(wanted) if i not in taken and same_heading(form, other)), None)
        if index is not None:
            taken[index] = at
            matched.append((index, at))
            unmatched.remove(at)
    known = {text for form, _ in wanted for text in form}
    wrong = 0
    for at in unmatched:
        plain, bare = found[at][0]
        if not bare or plain in contents or (unknown[at] and plain not in known and bare not in known and plain not in repeated) or (plain in first_page and plain not in known and len(plain) > 3):
            neutral += 1
        else:
            wrong += 1
    texts = [unit.text for unit in output if unit.kind == "h"]
    samples = {"wrong": [texts[at][:70] for at in unmatched][:40],
               "missed": [text[:70] for index, (text, _) in enumerate(truth) if index not in taken][:40]}
    recall = share(len(matched), len(wanted))
    precision = share(len(matched), len(matched) + wrong) or 0.0
    chain = sorted(matched)
    sign = lambda a, b: (a > b) - (a < b)
    steps = [(sign(wanted[i][1], wanted[k][1]), sign(found[j][1], found[m][1])) for (i, j), (k, m) in zip(chain, chain[1:])]
    return {"samples": samples, "truth": len(wanted), "found": len(found), "right": len(matched), "wrong": wrong, "neutral": neutral,
            "precision": precision, "recall": recall, "f1": f1(precision, recall),
            "levels": share(sum(a == b for a, b in steps), len(steps)), "levelSteps": len(steps)}


# ---------------------------------------------------------------- running heads and lost lines

def contents_lines(lines):
    """Lines of the printed table of contents: dot leaders, and everything on pages full of them."""
    leader = {id(line) for line in lines if re.search(r"(?:\. ?){5,}|…{2,}", line.text)}
    share_of, size = collections.Counter(), collections.Counter()
    for line in lines:
        if not line.head:
            size[line.page] += 1
            share_of[line.page] += id(line) in leader
    pages = {page for page in size if share_of[page] >= 0.3 * size[page]}
    return leader | {id(line) for line in lines if line.page in pages and not line.head}


def release_contents(lines, places, contents, out, body, output_words, body_pages):
    """An EPUB without the printed contents page must not have its left-over running heads explained by that page: a
    contents line only keeps its match when the match lies among text of the same pages. Of a
    contents page that is mostly in the EPUB, only the words matched far away from the rest of it are let go."""
    page_at = [0] * len(output_words)
    inside = {at for line in lines if id(line) in contents for at in places.get(id(line), ())}
    groups = collections.defaultdict(list)
    for at in inside:
        groups[body_pages[at]].append(at)
    astray, unsure = set(), set()
    for group in groups.values():
        found = [out[at] for at in group if out[at] >= 0]
        if len(found) >= 0.7 * len(group):
            middle = statistics.median(found)
            astray.update(at for at in group if out[at] >= 0 and abs(out[at] - middle) > len(group) + 50)
        else:
            unsure.update(group)
    for at, value in enumerate(out):
        if value >= 0 and at not in unsure and at not in astray:
            page_at[value] = body_pages[at]
    before, last = [], 0
    for page in page_at:
        last = page or last
        before.append(last)
    after, following = [0] * len(page_at), 10 ** 6
    for at in range(len(page_at) - 1, -1, -1):
        following = page_at[at] or following
        after[at] = following
    out, freed = list(out), set()
    for at in astray | unsure:
        if out[at] >= 0 and (at in astray or not (before[out[at]] <= body_pages[at] + 1
                                                  and after[out[at]] >= body_pages[at] - 1)):
            freed.add(out[at])
            out[at] = -1
    # The same words stand in the contents and over the section; the two copies may have been matched crosswise.
    grow(body, output_words, out, take=freed)
    return out


def running_heads(lines, out, output_words, body_pages, known=()):
    """Looks for each printed head and foot, one page at a time, among the output words that no body word claimed,
    near the words of that page. It does not matter whether the head stands alone or is glued into a paragraph."""
    used = [False] * len(output_words)
    page_at = [0] * len(output_words)
    for at, value in enumerate(out):
        if value >= 0:
            used[value] = True
            page_at[value] = body_pages[at]
    for value in known:         # words of the text that poppler did not see
        used[value] = True
    before, last = [], 0
    for at in range(len(output_words)):
        last = page_at[at] or last
        before.append(last)
    after, following = [0] * len(output_words), 10 ** 6
    for at in range(len(output_words) - 1, -1, -1):
        following = page_at[at] or following
        after[at] = following
    # When the EPUB lost a word of the text, a body word may have claimed one word of a head. Such a claim, one or two
    # words alone, does not hide a head whose other words are free.
    weak = [False] * len(output_words)
    claims = sorted((value, at) for at, value in enumerate(out) if value >= 0)
    start = 0
    for index in range(1, len(claims) + 1):
        if index == len(claims) or (claims[index][0] - claims[index - 1][0], claims[index][1] - claims[index - 1][1]) != (1, 1):
            if index - start <= 2:
                for value, _ in claims[start:index]:
                    weak[value] = True
            start = index
    taken = [False] * len(output_words)
    free = collections.defaultdict(list)
    for at, word in enumerate(output_words):
        if not used[at] or weak[at]:
            free[word].append(at)
    def near(at, page):
        return before[at] - 1 <= page <= after[at] + 1

    def joined_match(line):
        """The same head with other spaces in it: small capitals come out as "C HAPTER" or "CHAPTER"."""
        whole = "".join(line.tokens)
        if len(whole) < 4:
            return None
        for word, places in free.items():
            if not whole.startswith(word):
                continue
            for at in places:
                if taken[at] or not near(at, line.page):
                    continue
                text, end = "", at
                while end < len(output_words) and len(text) < len(whole) and not taken[end] and (not used[end] or weak[end]):
                    text += output_words[end]
                    end += 1
                if text == whole and any(not used[other] for other in range(at, end)):
                    return list(range(at, end))
        return None

    total = left = 0
    samples = []
    # Long heads first: a page number must not be taken from inside a longer head.
    for line in sorted((line for line in lines if line.head and line.tokens), key=lambda line: -len(line.tokens)):
        total += 1
        words, size = line.tokens, len(line.tokens)
        need = size if size < 4 else round(0.75 * size)
        spot = None
        for first in range(size - need + 1):
            for at in free.get(words[first], []):
                if taken[at] or (size == 1 and used[at]) or not (before[at] - 1 <= line.page <= after[at] + 1 or before[at] in (line.page, line.page - 1)
                                    or after[at] in (line.page, line.page + 1)):
                    continue
                if after[at] != 10 ** 6 and before[at] and after[at] >= before[at] and not before[at] - 1 <= line.page <= after[at] + 1:
                    continue
                window = [other for other in range(at, min(len(output_words), at + size + 2)) if not taken[other] and (not used[other] or weak[other])]
                hit, cursor = [], first
                for other in window:
                    if cursor < size and output_words[other] == words[cursor]:
                        hit.append(other)
                        cursor += 1
                if len(hit) >= need and any(not used[other] for other in hit):
                    spot = hit
                    break
            if spot:
                break
        if not spot:
            spot = joined_match(line)
        if spot:
            left += 1
            for at in spot:
                taken[at] = used[at] = True
            if len(samples) < 12:
                around = " ".join(output_words[max(0, spot[0] - 4):spot[-1] + 5])
                samples.append(f"{line.page}: {line.text[:60]} → {around[:120]}")
    return {"printed": total, "left": left, "samples": samples}


def lost_lines(lines, places, contents, out):
    """Printed body lines that are missing from the EPUB, and how many of them stood at a page edge, where a too eager
    removal of running heads would take them."""
    lost, edge, total, listed = [], 0, 0, 0
    pages = collections.defaultdict(list)
    for line in lines:
        if not line.head and line.tokens:
            pages[line.page].append(line)
    for group in pages.values():
        ordered = sorted(group, key=lambda line: line.y0)
        near = {id(line) for line in ordered[:2] + ordered[-2:]}
        for line in group:
            words = [at for at in places[id(line)]]
            if sum(len(word) for word in line.tokens) < 6 or not re.search(r"[^\W\d_]{3}", line.text):
                continue
            total += 1
            if sum(out[at] >= 0 for at in words) <= 0.2 * len(words):
                if id(line) in contents:
                    listed += 1
                    continue
                lost.append(line)
                edge += id(line) in near
    return {"printed": total, "lost": len(lost), "edge": edge, "contents": listed, "samples": [f"{line.page}: {line.text[:60]}" for line in lost[:12]]}


# ---------------------------------------------------------------- tables and lists

def table_score(truth, output, out):
    _, ranges = spans(truth)
    owner = []
    for index, unit in enumerate(output):
        owner += [index] * len(unit.tokens)
    wanted, cells = collections.defaultdict(collections.Counter), {}
    cell_words = collections.defaultdict(set)
    for index, (unit, (start, end)) in enumerate(zip(truth, ranges)):
        if not unit.table:
            continue
        spots = [owner[value] for value in out[start:end] if value >= 0]
        for spot in spots:
            wanted[unit.table][output[spot].table] += 1
        wanted[unit.table]["all"] += end - start
        for spot in set(spots):
            if output[spot].cell:
                cell_words[output[spot].cell].add(unit.cell or -index)
        cells[index] = (unit.cell, {output[spot].cell for spot in spots})
    found = {}
    for table, counts in wanted.items():
        size = counts.pop("all")
        best = max(((count, other) for other, count in counts.items() if other), default=None)
        if best and best[0] >= 0.5 * size:
            found[table] = best[1]
    alone = sum(1 for cell, places in cells.values() if len(places) == 1 and None not in places
                and len(cell_words[next(iter(places))]) == 1)
    made = len({unit.table for unit in output if unit.table})
    return {"truth": len(wanted), "found": len(found), "made": made, "cells": len(cells), "cellsRight": alone}


def list_score(truth, output, out):
    _, ranges = spans(truth)
    owner = []
    for index, unit in enumerate(output):
        owner += [index] * len(unit.tokens)
    items = right = 0
    for unit, (start, end) in zip(truth, ranges):
        if unit.kind != "li":
            continue
        items += 1
        spots = {owner[value] for value in out[start:end] if value >= 0}
        right += bool(spots) and all(output[spot].kind == "li" for spot in spots)
    return {"truth": items, "right": right}


# ---------------------------------------------------------------- everything for one EPUB

class Document:
    """What is true about one document, worked out once and used for every converter alike."""

    def __init__(self, info, pages, lines, second, html, bookmarks, images):
        self.info, self.pages, self.lines, self.images = info, pages, lines, images
        self.body, self.body_pages, self.places = [], [], {}
        for line in lines:
            if not line.head:
                self.places[id(line)] = list(range(len(self.body), len(self.body) + len(line.tokens)))
                self.body += line.tokens
                self.body_pages += [line.page] * len(line.tokens)
        self.line_ranges = [(at[0], at[-1] + 1) for at in self.places.values() if at]
        printed = collections.Counter(word for line in lines for word in line.tokens)
        for word, count in collections.Counter(second).items():
            printed[word] = max(printed[word], count)
        self.units, self.unseen = keep_printed(html.units, [self.body, second]) if html else (None, set())
        # Poppler now and then puts a space inside a word; the HTML spelling of the same word is right too.
        for word, count in collections.Counter(word for unit in self.units or () for word in unit.tokens).items():
            printed[word] = max(printed[word], count)
        self.printed = printed
        self.dropped = len(html.units) - len(self.units) if html else 0
        self.html_images = len(html.images) if html else None
        self.pairs = rule_pairs(lines)
        self.contents = contents_lines(lines)
        self.repeated = {heading_forms(re.sub(r"[\s.…]*\d*$", "", line.text))[0]
                         for line in lines if line.head or id(line) in self.contents}
        self.first_page = "".join(heading_forms(line.text)[0] for line in lines if line.page <= info.get("titlePages", 1))
        if "headings" in info:
            self.headings, self.heading_source = [(text, level) for level, text in info["headings"]], "by hand"
        elif self.units is not None and info.get("headingsFrom") != "bookmarks":
            self.headings, self.heading_source = [(unit.text, unit.level) for unit in self.units if unit.kind == "h"], "html"
        else:
            self.headings, self.heading_source = bookmarks, "bookmarks"

    def touched(self, output, to_truth):
        """The output blocks that share words with the HTML, when the HTML is what the headings are judged by."""
        if self.heading_source != "html":
            return None
        owner = [index for index, unit in enumerate(output) for _ in unit.tokens]
        return {owner[value] for value in to_truth if value >= 0}

    def measure(self, epub):
        output = epub.units
        words, _ = spans(output)
        to_body = align(self.body, words, self.line_ranges)
        to_body = release_contents(self.lines, self.places, self.contents, to_body, self.body, words, self.body_pages)
        if self.units is not None:
            truth_words, ranges = spans(self.units)
            to_truth = align(truth_words, words, ranges)
            known = [value for unit, (start, end) in zip(self.units, ranges) if id(unit) in self.unseen
                     for value in to_truth[start:end] if value >= 0]
            same = bag(truth_words, words)
            order = order_share(to_truth)
        else:
            truth_words, to_truth, known = self.body, to_body, ()
            same = bag(truth_words, words)
            order = order_share(to_body)
        result = {
            "words": {"truth": len(truth_words), "found": same, "recall": share(same, len(truth_words)),
                      "output": len(words), "printed": bag(self.printed, words),
                      "precision": share(bag(self.printed, words), len(words)),
                      "pdfRecall": share(bag(self.body, words), len(self.body)), "order": order},
            "rule": rule_score(self.pairs, self.places, output, to_body),
            "headings": headings(self.headings, output, self.first_page, self.touched(output, to_truth), self.repeated),
            "heads": running_heads(self.lines, to_body, words, self.body_pages, known),
            "lines": lost_lines(self.lines, self.places, self.contents, to_body),
            "pictures": {"printed": self.images["painted"], "different": self.images["different"], "html": self.html_images,
                         "shown": len(epub.images), "files": len(set(epub.images)), "drawings": epub.drawings},
        }
        result["paragraphs"] = paragraphs(self.units, output, to_truth) if self.units is not None else None
        result["tables"] = (table_score(self.units, output, to_truth) if self.units is not None
                            else {"truth": self.info.get("tables"), "made": len({u.table for u in output if u.table})})
        result["lists"] = list_score(self.units, output, to_truth) if self.units is not None else None
        return result
