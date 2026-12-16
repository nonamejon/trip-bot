# Builds the fonts the bot draws its pictures with: Inter (SIL Open Font License), cut down to the letters the bot
# writes (Latin, Cyrillic, punctuation), and a table of letter widths so the drawing code can measure text.
# Run: python3 scripts/fonts.py [folder with Inter-Regular.otf, Inter-SemiBold.otf, Inter-Bold.otf]
import json, sys, os
from fontTools import subset
from fontTools.ttLib import TTFont

SRC = sys.argv[1] if len(sys.argv) > 1 else '/usr/share/fonts/opentype/inter'
HERE = os.path.dirname(os.path.abspath(__file__))
RANGES = [(0x20, 0x7E), (0xA0, 0x17F), (0x2BB, 0x2BC), (0x400, 0x45F), (0x490, 0x493), (0x49A, 0x49B), (0x4B2, 0x4B3),
          (0x2010, 0x2026), (0x2190, 0x2193), (0x20AC, 0x20AC), (0x20BD, 0x20BD), (0x2116, 0x2116), (0x2212, 0x2212)]
codes = [c for a, b in RANGES for c in range(a, b + 1)]
widths = {}
for weight, name in ((400, 'Regular'), (600, 'SemiBold'), (700, 'Bold')):
    opt = subset.Options(); opt.layout_features = ['kern', 'liga', 'calt', 'ccmp', 'locl', 'mark', 'mkmk']; opt.name_IDs = [1, 2, 3, 4, 6, 16, 17]; opt.notdef_outline = True
    font = TTFont(os.path.join(SRC, f'Inter-{name}.otf'))
    s = subset.Subsetter(opt); s.populate(unicodes=codes); s.subset(font)
    out = os.path.join(HERE, '..', 'assets', 'fonts', f'Inter-{name}.otf'); font.save(out)
    cmap, hmtx, upm = font.getBestCmap(), font['hmtx'], font['head'].unitsPerEm
    widths[weight] = {chr(c): round(hmtx[g][0] * 1000 / upm) for c, g in sorted(cmap.items())}
    print(name, os.path.getsize(out), 'bytes,', len(cmap), 'letters')
# One string of letters and, per weight, their widths in 1/1000 of the font size.
chars = ''.join(sorted(widths[400]))
js = ['// Made by scripts/fonts.py: the letters in the bot\'s fonts and their widths (1/1000 of the font size).',
      f'export const CHARS = {json.dumps(chars, ensure_ascii=False)};',
      'export const WIDTHS = {'] + [f'  {w}: {json.dumps([widths[w].get(c, 0) for c in chars], separators=(",", ":"))},' for w in widths] + ['};', '']
open(os.path.join(HERE, '..', 'src', 'fontw.js'), 'w').write('\n'.join(js))
