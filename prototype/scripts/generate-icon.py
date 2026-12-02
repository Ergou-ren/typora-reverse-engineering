#!/usr/bin/env python3
"""Generate the prototype's original macOS icon without external image dependencies."""
import struct
import zlib
from pathlib import Path

SIZE = 1024
pixels = bytearray(SIZE * SIZE * 4)


def blend(x, y, color):
    if not (0 <= x < SIZE and 0 <= y < SIZE):
        return
    i = (y * SIZE + x) * 4
    r, g, b, a = color
    alpha = a / 255
    inv = 1 - alpha
    pixels[i] = int(r * alpha + pixels[i] * inv)
    pixels[i + 1] = int(g * alpha + pixels[i + 1] * inv)
    pixels[i + 2] = int(b * alpha + pixels[i + 2] * inv)
    pixels[i + 3] = min(255, int(a + pixels[i + 3] * inv))


def rounded_rect(x0, y0, x1, y1, radius, color):
    for y in range(y0, y1):
        for x in range(x0, x1):
            cx = max(x0 + radius - 1, min(x, x1 - radius))
            cy = max(y0 + radius - 1, min(y, y1 - radius))
            if (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2:
                blend(x, y, color)


def rect(x0, y0, x1, y1, color):
    for y in range(y0, y1):
        for x in range(x0, x1):
            blend(x, y, color)


def line(x0, y0, x1, y1, width, color):
    steps = max(abs(x1 - x0), abs(y1 - y0), 1) * 2
    radius = width // 2
    for step in range(steps + 1):
        t = step / steps
        x = round(x0 + (x1 - x0) * t)
        y = round(y0 + (y1 - y0) * t)
        for yy in range(y - radius, y + radius + 1):
            for xx in range(x - radius, x + radius + 1):
                if (xx - x) ** 2 + (yy - y) ** 2 <= radius ** 2:
                    blend(xx, yy, color)


def write_png(path):
    rows = []
    for y in range(SIZE):
        row = pixels[y * SIZE * 4:(y + 1) * SIZE * 4]
        rows.append(b'\x00' + bytes(row))
    raw = b''.join(rows)

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)

    png = b'\x89PNG\r\n\x1a\n'
    png += chunk(b'IHDR', struct.pack('>IIBBBBB', SIZE, SIZE, 8, 6, 0, 0, 0))
    png += chunk(b'IDAT', zlib.compress(raw, 9))
    png += chunk(b'IEND', b'')
    Path(path).write_bytes(png)


# Blue rounded macOS-style tile.
rounded_rect(92, 92, 932, 932, 210, (39, 103, 214, 255))
# Subtle lower-edge depth.
rounded_rect(112, 720, 912, 912, 170, (22, 75, 170, 70))
# White document sheet with a folded corner.
rect(310, 210, 715, 814, (248, 251, 255, 255))
for i in range(92):
    line(715 - i, 210, 715, 210 + i, 2, (194, 211, 232, 255))
# Markdown-inspired heading and text lines.
line(360, 330, 530, 330, 28, (39, 103, 214, 255))
line(360, 410, 655, 410, 18, (122, 153, 198, 255))
line(360, 480, 610, 480, 18, (122, 153, 198, 255))
# Large M glyph.
stroke = (28, 82, 180, 255)
line(385, 705, 385, 555, 34, stroke)
line(385, 555, 500, 680, 34, stroke)
line(500, 680, 615, 555, 34, stroke)
line(615, 555, 615, 705, 34, stroke)

write_png(Path(__file__).resolve().parents[1] / 'build' / 'icon.png')
print('wrote build/icon.png')
