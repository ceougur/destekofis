"""Paylaşım görselini üretir (web/assets/og.png, 1200x630). Gereken: Pillow, Inter yazı tipi (fonts-inter)."""
import os
from PIL import Image, ImageDraw, ImageFont

KOK = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "web", "assets", "og.png")
F = "/usr/share/fonts/opentype/inter/Inter-%s.otf"
S = 2
im = Image.new("RGB", (1200 * S, 630 * S), "#0f3d2c")
d = ImageDraw.Draw(im)


def yazi(x, y, metin, boy, renk, kalin="Bold", sag=False):
    f = ImageFont.truetype(F % kalin, boy * S)
    d.text((x * S, y * S), metin, font=f, fill=renk, anchor="ra" if sag else "la")


def kutu(x0, y0, x1, y1, r, renk):
    d.rounded_rectangle((x0 * S, y0 * S, x1 * S, y1 * S), r * S, fill=renk)


kutu(72, 64, 128, 120, 14, "#2f9268")
yazi(87, 71, "D", 36, "#ffffff", "ExtraBold")
yazi(146, 74, "Destek Ofis", 32, "#ffffff")
yazi(72, 184, "Ön muhasebe ve", 58, "#ffffff", "ExtraBold")
yazi(72, 254, "cari takip programı", 58, "#8fe3b9", "ExtraBold")
yazi(72, 356, "Excel tablonuzu yükleyin,", 28, "#d7efe4", "Medium")
yazi(72, 394, "ofisiniz hazır olsun.", 28, "#d7efe4", "Medium")
yazi(72, 520, "destekofis.net", 28, "#ffffff", "SemiBold")
kutu(716, 96, 1240, 560, 24, "#ffffff")
yazi(748, 124, "Cari", 26, "#17603f", "Bold")
yazi(1168, 128, "Bakiye", 20, "#55675f", "SemiBold", True)
for i, (ad, tutar, renk) in enumerate([("Demir Yapı Market", "21.000", "#17653a"), ("Kaya Mobilya", "20.500", "#17653a"), ("Arslan Ticaret", "7.750", "#17653a"), ("Koç Ambalaj", "-6.200", "#9a3d14"), ("Yıldız Büro", "3.000", "#17653a")]):
    y = 176 + i * 72
    kutu(716, y - 8, 1200, y - 6, 0, "#dbe6e0")
    yazi(748, y + 14, ad, 24, "#142b25", "Medium")
    yazi(1168, y + 14, tutar, 24, renk, "Bold", True)
im = im.resize((1200, 630), Image.LANCZOS).quantize(48, dither=Image.Dither.NONE)
im.save(KOK, optimize=True)
print(os.path.getsize(KOK), "bayt")
