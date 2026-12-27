"""Readers for bench.py: the PDF through poppler, the HTML version of the same manual, and an EPUB.

None of this uses our converter's code, so a mistake there cannot hide itself here.
"""
import posixpath, re, subprocess, unicodedata, zipfile
from html import unescape
from urllib.parse import unquote

from lxml import etree, html as lxml_html

WORD = re.compile(r"[^\W_]+")


# The TeX logos are set from shifted letters; whether a reader puts spaces between them says nothing about it.
LOGO = re.compile(r"(?<![^\W\d_])(?:L\s*A\s*)?T\s*E\s*X(?=[\W\d_]|[a-z\u015f]|$)")


def tokens(text):
    """Words only: no case, no ligatures, no soft hyphens. Punctuation never decides whether text is right."""
    text = LOGO.sub(lambda found: re.sub(r"\s", "", found[0]) + " ", text)
    text = unicodedata.normalize("NFKC", text).replace("\u00ad", "").replace("\u200b", "")
    return [word.replace("\u0307", "") for word in WORD.findall(text.casefold())]


# ---------------------------------------------------------------- blocks of HTML and XHTML

BLOCKS = {"p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "dt", "dd", "td", "th", "pre", "blockquote", "caption",
          "figcaption", "figure", "center", "address", "table", "tr", "tbody", "thead", "tfoot", "ul", "ol", "dl", "menu",
          "dir", "body", "section", "article", "aside", "header", "footer", "nav", "main", "hr", "form", "fieldset", "svg",
          "details", "summary"}
IGNORED = {"script", "style", "head", "template", "noscript", "title", "desc", "metadata"}
SKIP_CLASSES = re.compile(r"(^|\s)(toc|navheader|navfooter|nav-panel|mini-toc|toc-numbered-mark|sphinxsidebar|related|"
                          r"footer|footnote-body-heading|footnotes-heading|contents-heading|headerlink|navigation|toctree-wrapper|copiable-link)(\s|$)")


# Names, dates and subtitles of a title page: big letters, but not headings of the text.
TITLE_PAGE = re.compile(r"(^|\s)(author|othercredit|editor|corpauthor|collab|subtitle|date|pubdate|releaseinfo|revhistory)(\s|$)")


class Unit:
    __slots__ = ("kind", "level", "text", "tokens", "table", "cell", "pair", "start")

    def __init__(self, kind, level, text, table, cell, pair):
        self.kind, self.level, self.table, self.cell, self.pair = kind, level, table, cell, pair
        self.text = re.sub(r"\s+", " ", text).strip()
        self.tokens = tokens(text)


def name_of(node):
    return node.tag.split("}")[-1].lower() if isinstance(node.tag, str) else ""


def is_data_table(node):
    """Two rows or more with two filled cells or more, and no table inside: the rest is page decoration."""
    if any(name_of(child) == "table" for child in node.iterdescendants()):
        return False
    full = 0
    for row in node.iterdescendants():
        if name_of(row) == "tr":
            full += sum(1 for cell in row if name_of(cell) in ("td", "th") and tokens("".join(cell.itertext()))) >= 2
    return full >= 2


class Walker:
    """Cuts a document into its leaf blocks in reading order; the same rules for truth and for both converters."""

    def __init__(self):
        self.units, self.tables, self.images, self.drawings = [], 0, [], 0
        self.buffer, self.cells = [], 0

    def flush(self, state):
        text = "".join(self.buffer)
        self.buffer = []
        # Two line breaks in a row are how old HTML writes a new paragraph.
        for part in ([text] if state["kind"] == "pre" else re.split(r"\x01\s*\x01[\s\x01]*", text)):
            unit = Unit(state["kind"], state["level"], part.replace("\x01", " "), state["table"], state["cell"], state["pair"])
            if unit.tokens:
                self.units.append(unit)

    def walk(self, node, state, skipped):
        name = name_of(node)
        if not name or name in IGNORED or node in skipped:
            return
        if name == "br":
            self.buffer.append("\x01")
            return
        if name in ("img", "image"):
            source = node.get("src") or node.get("href") or node.get("{http://www.w3.org/1999/xlink}href") or ""
            self.images.append(source)
            return
        block = name in BLOCKS
        inner = state
        if block:
            self.flush(state)
            inner = dict(state)
            if re.fullmatch(r"h[1-6]", name):
                parent = node.getparent()
                if TITLE_PAGE.search(node.get("class") or "") or TITLE_PAGE.search(parent.get("class") or ""):
                    inner["kind"] = "p"
                else:
                    inner["kind"], inner["level"] = "h", int(name[1])
            elif name == "pre":
                inner["kind"] = "pre"
            elif name == "svg":
                inner["kind"] = "svg"
                if any(name_of(child) in ("path", "rect", "line", "polyline", "polygon", "circle", "ellipse", "text")
                       for child in node.iterdescendants()):
                    self.drawings += 1
            elif name == "table" and is_data_table(node):
                self.tables += 1
                inner["table"] = self.tables
            elif name in ("td", "th", "caption") and inner["table"]:
                self.cells += 1
                inner["kind"], inner["cell"] = ("cell", self.cells) if name != "caption" else ("p", None)
                if name == "caption":
                    inner["table"] = None
            elif name in ("li", "dt", "dd") and inner["kind"] not in ("pre", "svg"):
                inner["kind"] = name
                if name == "dt":
                    self.pairs = getattr(self, "pairs", 0) + 1
                inner["pair"] = getattr(self, "pairs", 0) if name != "li" else None
            elif name == "dl":
                inner["pair"] = None
        if inner["kind"] == "svg" and name == "text":
            self.buffer.append(" ")
        if node.text:
            self.buffer.append(node.text)
        for child in node:
            self.walk(child, inner, skipped)
            if child.tail:
                self.buffer.append(child.tail)
        if block:
            self.flush(inner)


START = {"kind": "p", "level": 0, "table": None, "cell": None, "pair": None}


def read_html(paths, skip=(), main=None):
    walker = Walker()
    for path in paths:
        with open(path, "rb") as handle:
            data = handle.read()
        head = data[:2000].decode("latin-1")
        named = re.search(r"charset\s*=\s*[\"']?([\w-]+)", head, re.I) or re.search(r'encoding="([\w-]+)"', head)
        try:
            text = data.decode(named[1] if named else "utf-8")
        except (UnicodeDecodeError, LookupError):
            text = data.decode("latin-1")
        root = lxml_html.document_fromstring(re.sub(r"^\s*<\?xml[^>]*\?>", "", text))
        skipped = set()
        for rule in skip:
            skipped.update(root.xpath(rule))
        for node in root.iter():
            if isinstance(node.tag, str) and SKIP_CLASSES.search(node.get("class") or ""):
                skipped.add(node)
        body = root.find("body")
        for part in (root.xpath(main) if main else []) or [body if body is not None else root]:
            walker.walk(part, dict(START), skipped)
            walker.flush(dict(START))
    return walker


def read_epub(path):
    book = zipfile.ZipFile(path)
    container = etree.fromstring(book.read("META-INF/container.xml"))
    opf_path = container.find(".//{*}rootfile").get("full-path")
    opf = etree.fromstring(book.read(opf_path))
    folder = posixpath.dirname(opf_path)
    items = {item.get("id"): item for item in opf.iterfind(".//{*}manifest/{*}item")}
    walker = Walker()
    names = set(book.namelist())
    for ref in opf.iterfind(".//{*}spine/{*}itemref"):
        if ref.get("linear") == "no":
            continue
        name = posixpath.normpath(posixpath.join(folder, unquote(items[ref.get("idref")].get("href"))))
        data = book.read(name)
        try:
            root = etree.fromstring(data, etree.XMLParser(resolve_entities=False, no_network=True, huge_tree=True))
        except etree.XMLSyntaxError:
            root = lxml_html.document_fromstring(data)
        body = next((node for node in root.iter() if name_of(node) == "body"), root)
        walker.walk(body, dict(START), set())
        walker.flush(dict(START))
    walker.files = sorted(n for n in names if re.search(r"\.(png|jpe?g|gif|svg|webp)$", n, re.I))
    return walker


# ---------------------------------------------------------------- the PDF

class Line:
    __slots__ = ("page", "x0", "y0", "x1", "y1", "text", "tokens", "head", "alone", "flow", "start", "hyphen")


def read_pdf(path, bands=None, known=()):
    """Text lines of the PDF as poppler sees them, with the running heads marked by the hand-written bands."""
    run = subprocess.run(["pdftotext", "-bbox-layout", path, "-"], capture_output=True, check=True)
    text = run.stdout.decode("utf-8", "replace")
    lines, flow = [], 0
    pages = re.split(r"<page ", text)[1:]
    for number, page in enumerate(pages, 1):
        for column in page.split("<flow>")[1:]:
            flow += 1
            for x0, y0, x1, y1, body in re.findall(
                    r'<line xMin="([\d.-]+)" yMin="([\d.-]+)" xMax="([\d.-]+)" yMax="([\d.-]+)">(.*?)</line>', column, re.S):
                line = Line()
                line.page, line.flow = number, flow
                line.x0, line.y0, line.x1, line.y1 = float(x0), float(y0), float(x1), float(y1)
                line.text = unicodedata.normalize("NFKC", " ".join(
                    unescape(word) for word in re.findall(r"<word[^>]*>(.*?)</word>", body, re.S)))
                line.tokens, line.head, line.hyphen = tokens(line.text), in_band(line, bands), False
                if line.tokens or line.text:
                    lines.append(line)
    # Hyphens at line ends: one word when the joined word is known elsewhere, two when only the halves are.
    words = set(known)
    for line in lines:
        words.update(line.tokens[1:-1])
    body = [line for line in lines if not line.head]
    for line, after in zip(body, body[1:]):
        if (len(line.text) > 2 and re.search(r"[^\W\d_][-\u2010\u00ad]$", line.text) and after.tokens
                and re.match(r"[^\W\d_]", after.text) and after.text[0].islower() and line.tokens):
            left, right = line.tokens[-1], after.tokens[0]
            if left + right in words or not (left in words and right in words):
                line.tokens = line.tokens[:-1] + [left + right]
                after.tokens = after.tokens[1:]
                line.hyphen = True
    rows = {}
    for line in lines:
        rows.setdefault((line.page, round((line.y0 + line.y1) / 6)), []).append(line)
    for line in lines:
        near = [other for step in (-1, 0, 1) for other in rows.get((line.page, round((line.y0 + line.y1) / 6) + step), [])]
        line.alone = not any(other is not line and min(other.y1, line.y1) - max(other.y0, line.y0) > 0.5 * (line.y1 - line.y0)
                             for other in near)
    return len(pages), lines


def second_reading(path):
    """All words of the PDF as pdfminer reads them. Calibre reads PDFs with poppler too, so poppler alone must not
    decide what a PDF contains: it loses text behind instructions it cannot parse, and Calibre loses the same text."""
    import logging
    from pdfminer.high_level import extract_text
    logging.disable(logging.CRITICAL)
    try:
        return tokens(extract_text(path))
    except Exception:
        return []


def in_band(line, bands):
    if not bands or line.page in bands.get("except", []):
        return False
    return line.y1 <= bands.get("top", -1) or line.y0 >= bands.get("bottom", 1e9)


def outline(path):
    """Bookmarks of the PDF as (title, level)."""
    try:
        from pypdf import PdfReader
        found = []

        def visit(entries, level):
            for entry in entries:
                if isinstance(entry, list):
                    visit(entry, level + 1)
                else:
                    found.append((str(entry.title), level))
        visit(PdfReader(path).outline, 1)
        return found
    except Exception:
        return []


def pdf_images(path):
    """Pictures painted in the PDF: how many paintings, how many different ones. Masks and specks do not count."""
    run = subprocess.run(["pdfimages", "-list", path], capture_output=True)
    rows = [row.split() for row in run.stdout.decode("utf-8", "replace").splitlines()[2:]]
    kept = [row for row in rows if len(row) > 11 and row[2] == "image" and int(row[3]) * int(row[4]) >= 400]
    return {"painted": len(kept), "different": len({(row[10], row[11]) if row[10] != "[inline]" else i for i, row in enumerate(kept)})}
