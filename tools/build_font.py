#!/usr/bin/env python3
"""Turn a Spleen BDF bitmap font into a web font (WOFF2) where every pixel is a
square, so the website shows text exactly as the printer prints it.

    git clone --depth 1 https://github.com/fcambus/spleen /tmp/spleen
    python3 tools/build_font.py /tmp/spleen/spleen-12x24.bdf fonts/spleen-12x24.woff2

Needs: pip install fonttools brotli
"""
import sys

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

PX = 50  # font units per pixel


def parse_bdf(path):
    glyphs, ascent, descent, width, height = {}, 0, 0, 0, 0
    with open(path, encoding="latin-1") as f:
        lines = iter(f.read().splitlines())
    for line in lines:
        if line.startswith("FONT_ASCENT"):
            ascent = int(line.split()[1])
        elif line.startswith("FONT_DESCENT"):
            descent = int(line.split()[1])
        elif line.startswith("FONTBOUNDINGBOX"):
            width, height = map(int, line.split()[1:3])
        elif line.startswith("STARTCHAR"):
            code, bbx, rows = None, None, []
            for line in lines:
                if line.startswith("ENCODING"):
                    code = int(line.split()[1])
                elif line.startswith("BBX"):
                    bbx = list(map(int, line.split()[1:5]))
                elif line == "BITMAP":
                    for line in lines:
                        if line == "ENDCHAR":
                            break
                        rows.append(int(line, 16))
                    break
            if code is not None and 32 <= code <= 255:
                glyphs[code] = (bbx, rows)
    return glyphs, ascent, descent, width, height


def draw(bbx, rows, descent):
    w, h, xoff, yoff = bbx
    bits = ((w + 7) // 8) * 8
    pen = TTGlyphPen(None)
    for r, row in enumerate(rows):
        y = (h - 1 - r + yoff) * PX  # bottom of this pixel row, baseline = 0
        x = 0
        while x < w:
            if row >> (bits - 1 - x) & 1:
                start = x
                while x < w and row >> (bits - 1 - x) & 1:
                    x += 1
                x0, x1 = (start + xoff) * PX, (x + xoff) * PX
                pen.moveTo((x0, y))
                pen.lineTo((x0, y + PX))
                pen.lineTo((x1, y + PX))
                pen.lineTo((x1, y))
                pen.closePath()
            else:
                x += 1
    return pen.glyph()


def main(src, dst):
    glyphs, ascent, descent, width, height = parse_bdf(src)
    names = {c: f"uni{c:04X}" for c in glyphs}
    order = [".notdef"] + [names[c] for c in sorted(glyphs)]
    fb = FontBuilder(height * PX, isTTF=True)
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap({c: names[c] for c in glyphs})
    outlines = {".notdef": TTGlyphPen(None).glyph()}
    for c, (bbx, rows) in glyphs.items():
        outlines[names[c]] = draw(bbx, rows, descent)
    fb.setupGlyf(outlines)
    fb.setupHorizontalMetrics({n: (width * PX, 0) for n in order})
    fb.setupHorizontalHeader(ascent=ascent * PX, descent=-descent * PX)
    fb.setupNameTable({"familyName": "Spleen Printer", "styleName": "Regular"})
    fb.setupOS2(sTypoAscender=ascent * PX, sTypoDescender=-descent * PX, usWinAscent=ascent * PX,
                usWinDescent=descent * PX)
    fb.setupPost()
    fb.font.flavor = "woff2"
    fb.save(dst)
    print(f"{dst}: {len(glyphs)} glyphs, {width}x{height} px cell")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
