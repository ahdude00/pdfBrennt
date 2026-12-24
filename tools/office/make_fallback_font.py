"""Writes src/office-fonts/PDFBrenntYedek-Regular.ttf.

None of the bundled text fonts has ₺, ☐ or ✓. This font holds such characters, cut out of
Noto Sans, Noto Sans Symbols 2 and Noto Sans Math (SIL Open Font License 1.1, see
public/licenses/noto-OFL.txt). Needs fonttools.

    python tools/office/make_fallback_font.py NotoSans-Regular.ttf NotoSansSymbols2-Regular.ttf NotoSansMath-Regular.ttf
"""
import sys
import tempfile
from pathlib import Path

from fontTools import merge, subset
from fontTools.ttLib import TTFont

OUTPUT = Path(__file__).parents[2] / "src/office-fonts/PDFBrenntYedek-Regular.ttf"
DROPPED = ["GSUB", "GPOS", "GDEF", "STAT", "DSIG", "MATH", "gasp", "vhea", "vmtx", "VORG"]


def characters(*ranges):
    return {code for first, last in ranges for code in range(first, last + 1)}


TEXT = characters((0x20, 0x7E), (0xA0, 0x24F), (0x2B0, 0x3FF), (0x400, 0x4FF), (0x1E00, 0x1EFF), (0x2000, 0x20BF), (0x2100, 0x214F))
SYMBOLS = characters((0x2190, 0x21FF), (0x2300, 0x23FF), (0x2460, 0x24FF), (0x25A0, 0x27BF), (0x2B00, 0x2BFF))
MATH = characters((0x2190, 0x22FF))


def cut(source, codes, target, like=None):
    font = TTFont(source)
    options = subset.Options(layout_features=[], hinting=False, notdef_outline=True)
    options.drop_tables += DROPPED
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=codes)
    subsetter.subset(font)
    # The merger needs the same fields in every font.
    os2 = font["OS/2"]
    os2.version = 4
    for name in ("sxHeight", "sCapHeight", "usDefaultChar", "usBreakChar", "usMaxContext"):
        if not hasattr(os2, name):
            setattr(os2, name, 0)
    if like:
        reference = TTFont(like)
        for table in ("maxp", "head", "hhea", "post"):
            for name, value in vars(reference[table]).items():
                if not hasattr(font[table], name):
                    setattr(font[table], name, value)
    font.save(target)
    return set(font.getBestCmap())


def main(sans, symbols, mathematics):
    with tempfile.TemporaryDirectory() as folder:
        parts = [str(Path(folder) / f"{index}.ttf") for index in range(3)]
        done = cut(sans, TEXT, parts[0])
        done |= cut(symbols, SYMBOLS - done, parts[1], parts[0])
        cut(mathematics, MATH - done, parts[2], parts[0])
        font = merge.Merger().merge(parts)
    names = {1: "PDF Brennt Yedek", 2: "Regular", 3: "PDF Brennt Yedek Regular", 4: "PDF Brennt Yedek", 6: "PDFBrenntYedek-Regular"}
    for record in font["name"].names:
        if record.nameID in names:
            record.string = names[record.nameID]
    # A character of this font must not make the line around it taller.
    font["hhea"].ascent, font["hhea"].descent, font["hhea"].lineGap = 700, -200, 0
    os2 = font["OS/2"]
    os2.sTypoAscender, os2.sTypoDescender, os2.sTypoLineGap = 700, -200, 0
    os2.usWinAscent, os2.usWinDescent = 700, 200
    font.save(OUTPUT)
    print(OUTPUT, OUTPUT.stat().st_size)


main(*sys.argv[1:4])
