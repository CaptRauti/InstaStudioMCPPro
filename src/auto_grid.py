"""Enlarge only the caption bands of a measured Auto Edit grid for Windows OCR."""
import sys
from PIL import Image, ImageOps

source, target, shift = sys.argv[1:]
shift = int(shift)
with Image.open(source) as image:
    if image.size != (1384, 900) or shift not in (0, 23):
        raise ValueError('Unmeasured grid')
    n = 18 if shift else 15
    output = Image.new('L', (480, n * 100), 255)
    for i in range(n):
        x = 159 + i % 3 * 108
        y = 201 + i // 3 * 136 - shift
        label = image.crop((x, y, x + 103, y + 22)).convert('L')
        output.paste(ImageOps.invert(label).resize((412, 88)), (20, i * 100))
    output.save(target)
