# Measuring PDF → EPUB

Compares our flowing EPUB with Calibre on real documents. Development tools only; nothing here is part of the site.

```
python3 -I tools/epub/corpus.py tools/epub/dev.json OUT [CACHE]   # fetch the documents of a set
EPUBCHECK_JAR=… python3 -I tools/epub/bench.py OUT --check         # convert, measure, print the table
python3 -I tools/epub/selftest.py OUT r-faq                        # does the measuring itself work?
```

Needs poppler (`pdftotext`, `pdfimages`), Calibre (`ebook-convert`, measured with 7.6.0), Python with `lxml`, `pypdf` and `pdfminer.six`,
Node, and Java for EPUBCheck. The documents come from Ubuntu packages and are not committed. `dev.json` is the set
used while building. `holdout.json` is the set that decided about the release. Nobody who worked on the converter saw
its documents before that, but after the first of two measurements they were told the general kinds of errors. It is
public now, so choose other documents for the next decision.

Two dev documents and four holdout documents have no HTML version. Their truth was written by hand (start: `draft.py`)
and holds the text of the documents, so it is not in the repository: without it `bench.py` still measures these six, but
paragraphs only by the rule on printed lines and headings by the bookmarks.

| File | Does |
| --- | --- |
| `corpus.py`, `dev.json`, `holdout.json` | downloads the packages, copies out PDF and HTML |
| `bands.py` | shows where a PDF keeps its running heads, so a person can write the bands into the list |
| `draft.py` | first draft of a hand-made truth |
| `sources.py` | reads PDF (poppler), HTML and EPUB into words and blocks; uses none of our converter's code |
| `align.py` | matches the words of two texts, moved pieces included |
| `measure.py` | the numbers |
| `bench.py` | runs the converters (`ours.mjs` is our side in Node), prints tables, decides |
| `selftest.py` | a perfect EPUB from the truth and copies with a known number of faults |

## What the numbers mean

The truth is the HTML version of the same manual. Blocks of it that the PDF does not contain are dropped first. What a
PDF contains is decided by two readers, poppler and pdfminer: Calibre is built on poppler, and in one dev document both lose
a quarter of the text that viewers show, so poppler alone would excuse that loss.

- **Words:** recall is the share of the true words that are in the EPUB; precision the share of the EPUB's words that
  are in the PDF (glued or torn words lower both); order the share of matched words in the right sequence. Letters
  only, without case, ligatures or soft hyphens; words cut at a line end are joined when the joined word is known.
- **Paragraphs:** every block start (paragraph, list item, term, heading) is a boundary. A true block found in n
  output blocks counts as n−1 wrong splits, an output block holding n true blocks as n−1 wrong joins. Recall falls
  with joins and lost blocks, precision with splits, and F1 joins the two. A page number between the halves of a paragraph does not
  hide the split. Code and tables may be split freely, but text glued to them is a join. `whole` is the share of
  paragraphs of eight words or more that came out exactly.
- **Rule F1** asks the same without any HTML: neighbouring printed lines that beyond doubt belong together (same edge
  and distance, first line full) or beyond doubt do not (sentence end, extra gap or indent, capital). Checked
  against the HTML of ten documents the rule was right for all but about 15 of 9,000 pairs.
- **Headings:** by text, without number, accents and spacing, against the HTML headings, or the bookmarks where the truth
  covers only sample pages. Contents titles, the lines of the title page and
  headings in parts that the HTML does not have count neither way. `level` compares the step
  (deeper, same, higher) between neighbouring headings.
- **Heads left:** each printed page head and foot is looked for near the text of its page among the output words that
  no body word claims, alone or glued into a paragraph. The bands on the page were set by hand. The count is right to
  within about one in twenty. In a book with a long printed list of figures it can count a few numbers too many.
- **Lines lost:** printed body lines whose words are missing; in brackets those at a page edge. Lines of the
  printed table of contents are not included (`contents` in the JSON).
- Tables (found / true, `m` = made), list items, pictures, drawings, size and time are for information.

## Release condition

Fixed before our converter was measured for the first time. Calibre runs with its defaults, `--enable-heuristics`,
`--unwrap-factor 0.25`, and both together; for every number its best setting counts.

- Paragraph F1, heading F1 and the share of heads left: our mean over the documents must be better, **and** we must win
  more documents than we lose, each against the best Calibre setting for that very document.
- Word recall and precision: our mean must not be more than 0.5 points below Calibre's.
- Two results count as equal inside 0.5 points (words, heads, lines) or 1 point (paragraphs, headings). A document we
  cannot convert counts as lost. "Matches" for words means these 0.5 points; the table without tolerance goes into the
  report as well.
