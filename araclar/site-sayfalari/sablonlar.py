"""Ücretsiz Excel şablonlarını üretir (web/indir/*.xlsx).

Kullanım: python3 sablonlar.py   (gereken kitaplık: xlsxwriter)
Her formülün yanına, örnek satırlardan Python'da ayrıca hesaplanan sonuç da yazılır; formül çalıştırmayan
ön izlemeler (telefon, posta) 0 yerine doğru sayıyı gösterir. Excel dosyayı açınca hepsini yeniden hesaplar.
Aynı girdi her zaman bayt bayt aynı dosyayı verir (tarih damgası sabittir).
"""
import datetime as dt
import math
import os

import xlsxwriter
from xlsxwriter.utility import xl_col_to_name as kol

HEDEF = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "web", "indir")
GUN = dt.date(2026, 12, 27)  # örnek sonuçların hesaplandığı gün
SITE = "https://destekofis.net"
D = dt.date
YOL = ["Nakit", "Havale / EFT", "POS"]
EGITIM = ["Eylül", "Ekim", "Kasım", "Aralık", "Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran"]
AYLAR = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"]


def seri(g):
    return (g - D(1899, 12, 30)).days


def ay_ekle(g, n):
    y, a = divmod(g.month - 1 + n, 12)
    son = (D(g.year + y + (a == 11), (a + 1) % 12 + 1, 1) - dt.timedelta(1)).day
    return D(g.year + y, a + 1, min(g.day, son))


def yuvarla(x):
    return math.floor(abs(x) * 100 + 0.5 + 1e-9) / 100 * (1 if x >= 0 else -1)


class Dosya:
    def __init__(self, ad, baslik):
        self.wb = xlsxwriter.Workbook(os.path.join(HEDEF, ad))
        self.wb.set_properties({"title": baslik, "author": "Destek Ofis", "comments": SITE, "created": dt.datetime(2026, 12, 27)})
        self.b = {}

    def bicim(self, **k):
        k = {"font_name": "Arial", "font_size": 10, "valign": "vcenter", **k}
        a = tuple(sorted(k.items()))
        if a not in self.b:
            self.b[a] = self.wb.add_format(k)
        return self.b[a]

    SAYI = {"para": "#,##0.00;[Red]-#,##0.00", "tarih": "dd.mm.yyyy", "metin": "@", "adet": "0", "oran": "0.0%", "": "General", "ay": "mm.yyyy"}

    def hucre(self, tur, hesap=False):
        k = {"num_format": self.SAYI[tur], "border": 1, "border_color": "#D9E2DD"}
        if tur in ("", "metin"):
            k.update(align="left", indent=1)
        if hesap:
            k["bg_color"] = "#EEF6F1"
        return self.bicim(**k)

    def tablo(self, ad, kolonlar, satir, ust=0):
        """kolonlar: (başlık, genişlik, tür, hesaplanan mı, liste)"""
        ws = self.wb.add_worksheet(ad)
        ws.hide_gridlines(2)
        ws.set_row(ust, 32)
        for i, (b, g, t, h, l) in enumerate(kolonlar):
            ws.set_column(i, i, g)
            ws.write(ust, i, b, self.bicim(bold=True, font_color="#FFFFFF", bg_color="#145A41" if h else "#1F7A57", text_wrap=True, border=1, border_color="#FFFFFF"))
            for r in range(ust + 1, ust + 1 + satir):
                ws.write_blank(r, i, None, self.hucre(t, h))
            if l:
                ws.data_validation(ust + 1, i, ust + satir, i, {"validate": "list", "source": l, "error_type": "warning", "error_title": "Listede yok", "error_message": "Bu değer listede yok. Yine de yazılsın mı?"})
            elif t == "tarih" and not h:
                ws.data_validation(ust + 1, i, ust + satir, i, {"validate": "date", "criteria": ">", "value": D(1990, 1, 1), "error_title": "Tarih", "error_message": "Tarihi gün.ay.yıl olarak yazın, örneğin 05.01.2027."})
        ws.freeze_panes(ust + 1, 1)
        ws.set_landscape()
        ws.set_paper(9)
        ws.fit_to_pages(1, 0)
        ws.repeat_rows(ust)
        return ws

    def yaz(self, ws, r, c, v, tur):
        f = self.hucre(tur)
        if v is None:
            return
        if isinstance(v, D):
            ws.write_datetime(r, c, dt.datetime(v.year, v.month, v.day), f)
        elif isinstance(v, str):
            ws.write_string(r, c, v, f)
        else:
            ws.write_number(r, c, v, f)

    def formul(self, ws, r, c, f, v, tur, hesap=True):
        if isinstance(v, D):
            v = seri(v)
        ws.write_formula(r, c, f, self.hucre(tur, hesap), "" if v is None else v)

    def ozet(self, baslik, satirlar, ad="Özet"):
        """satirlar: (etiket, formül ya da sabit, değer, tür, tanımlı ad, açıklama)"""
        ws = self.wb.add_worksheet(ad)
        ws.hide_gridlines(2)
        ws.set_column(0, 0, 40)
        ws.set_column(1, 1, 20)
        ws.set_column(2, 2, 70)
        ws.write(0, 0, baslik, self.bicim(bold=True, font_size=14, font_color="#145A41"))
        for i, (e, f, v, t, isim, acik) in enumerate(satirlar, start=2):
            ws.write(i, 0, e, self.bicim(bold=True))
            if isinstance(f, str) and f.startswith("="):
                self.formul(ws, i, 1, f, v, t)
            else:
                ws.write(i, 1, f, self.bicim(num_format=self.SAYI[t], border=1, border_color="#C9A227", bg_color="#FFF9E0", font_color="#0000FF"))
            ws.write(i, 2, acik, self.bicim(font_color="#5B6B64"))
            if isim:
                self.wb.define_name(isim, f"='{ad}'!$B${i + 1}")
        return ws

    def aktar(self, kolonlar, satirlar, adet):
        """Programa yüklenecek sayfa. kolonlar: (başlık, genişlik, tür, formül); {r} satır numarasıdır, satirlar beklenen değerlerdir.

        Çalışma sayfaları doğrudan yüklenirse tutarlar değişir: program tedarikçide artı bakiyeyi sizin borcunuz sayar, peşinatı
        ayırmadan toplam tutarı taksit sayısına böler. Bu sayfa rakamları programın okuduğu düzende verir.
        """
        ws = self.tablo("Programa Aktar", [(b, g, t, 1, None) for b, g, t, _ in kolonlar], adet)
        for i in range(adet):
            for c, (_, _, t, f) in enumerate(kolonlar):
                self.formul(ws, i + 1, c, f.replace("{r}", str(i + 2)), satirlar[i][c] if i < len(satirlar) else None, t)

    def bitir(self, yazi):
        ws = self.wb.add_worksheet("Nasıl Kullanılır")
        ws.hide_gridlines(2)
        ws.set_column(0, 0, 4)
        ws.set_column(1, 1, 110)
        ws.write(0, 0, "Nasıl kullanılır?", self.bicim(bold=True, font_size=14, font_color="#145A41"))
        for i, y in enumerate(yazi, start=1):
            ws.write(i + 1, 0, i, self.bicim(bold=True, align="center", valign="top"))
            ws.write(i + 1, 1, y, self.bicim(text_wrap=True, valign="top"))
            ws.set_row(i + 1, 15 * math.ceil(len(y) / 112) + 4)
        r = len(yazi) + 3
        ws.write(r, 1, "Renkler: açık yeşil hücreler hesaplanır, onlara yazmayın. Beyaz ve sarı hücreleri siz doldurursunuz.", self.bicim(italic=True, text_wrap=True))
        ws.write_url(r + 1, 1, SITE, self.bicim(font_color="#1F7A57", underline=1), "Hazırlayan: Destek Ofis · destekofis.net")
        self.wb.worksheets()[0].activate()
        self.wb.close()


BUGUN = ("Bugün", "=TODAY()", GUN, "tarih", "BUGUN", "Kendiliğinden bugünün tarihi olur.")
SIL = "Tablolardaki örnek satırlar uydurmadır. Kendi kayıtlarınıza başlamadan önce yalnız beyaz hücrelerdeki örnekleri silin, yeşil hücrelere dokunmayın."


def cari():
    """Cari takip: hareketlerden bakiye, ekstre ve alacak yaşlandırma."""
    d = Dosya("cari-takip-sablonu.xlsx", "Cari Takip Şablonu")
    N, H, E = 300, 1000, 200
    cariler = [
        ("C001", "Demir Yapı Market", "Müşteri", "0500 000 00 01", 12000, None),
        ("C002", "Kaya Mobilya", "Müşteri", "0500 000 00 02", None, "Ay sonu öder"),
        ("C003", "Arslan Ticaret", "Müşteri", "0500 000 00 03", None, None),
        ("C004", "Koç Ambalaj", "Tedarikçi", "0500 000 00 04", -5000, None),
        ("C005", "Yıldız Büro", "Müşteri", "0500 000 00 05", None, None),
    ]
    har = [
        (D(2026, 9, 7), "Kaya Mobilya", "Satış", "Eylül siparişi", 18500, D(2026, 9, 22)),
        (D(2026, 10, 5), "Demir Yapı Market", "Satış", "Ekim siparişi", 24000, D(2026, 11, 4)),
        (D(2026, 10, 20), "Demir Yapı Market", "Tahsilat", "Havale", 15000, None),
        (D(2026, 11, 3), "Koç Ambalaj", "Alış", "Koli ve bant", 9200, D(2026, 12, 3)),
        (D(2026, 11, 16), "Kaya Mobilya", "Tahsilat", "Nakit", 10000, None),
        (D(2026, 11, 25), "Arslan Ticaret", "Satış", "Kasım siparişi", 7750.5, D(2026, 12, 10)),
        (D(2026, 12, 2), "Koç Ambalaj", "Ödeme", "Havale", 8000, None),
        (D(2026, 12, 8), "Kaya Mobilya", "Satış", "Aralık siparişi", 12000, D(2027, 1, 7)),
        (D(2026, 12, 14), "Yıldız Büro", "Satış", "Kırtasiye", 3400, None),
        (D(2026, 12, 18), "Yıldız Büro", "Satıştan İade", "Eksik ürün", 400, None),
    ]
    borclu = {"Satış", "Ödeme", "Alıştan İade", "Borç Yaz"}
    ISLEM = ["Satış", "Tahsilat", "Alış", "Ödeme", "Satıştan İade", "Alıştan İade", "Borç Yaz", "Alacak Yaz"]
    secili, bas, son = "Kaya Mobilya", D(2026, 10, 1), D(2026, 12, 31)

    def top(ad, yon, kosul=lambda h: True):
        return sum(h[4] for h in har if h[1] == ad and (h[2] in borclu) == (yon == "B") and kosul(h))

    ws = d.tablo("Cariler", [("Cari No", 11, "metin", 0, None), ("Cari Adı", 28, "", 0, None), ("Tür", 12, "", 0, ["Müşteri", "Tedarikçi", "Diğer"]), ("Telefon", 17, "metin", 0, None), ("Bakiye", 15, "para", 1, None), ("Durum", 12, "", 1, None), ("Açılış Bakiyesi", 15, "para", 0, None), ("Borç Toplamı", 15, "para", 1, None), ("Alacak Toplamı", 15, "para", 1, None), ("Not", 30, "", 0, None)], N)
    bak = {}
    for i in range(N):
        r = i + 2
        b = a = bk = du = None
        if i < len(cariler):
            no, ad, tur, tel, ac, nt = cariler[i]
            for c, v, t in ((0, no, "metin"), (1, ad, ""), (2, tur, ""), (3, tel, "metin"), (6, ac, "para"), (9, nt, "")):
                d.yaz(ws, i + 1, c, v, t)
            b, a = top(ad, "B"), top(ad, "A")
            bk = bak[ad] = yuvarla((ac or 0) + b - a)
            du = "Borçlu" if bk > 0 else "Alacaklı" if bk < 0 else "Kapalı"
        d.formul(ws, i + 1, 4, f'=IF($B{r}="","",ROUND(N(G{r})+H{r}-I{r},2))', bk, "para")
        d.formul(ws, i + 1, 5, f'=IF($B{r}="","",IF(E{r}>0,"Borçlu",IF(E{r}<0,"Alacaklı","Kapalı")))', du, "")
        d.formul(ws, i + 1, 7, f'=IF($B{r}="","",SUMIFS(Hareketler!$F$2:$F${H+1},Hareketler!$B$2:$B${H+1},$B{r}))', b, "para")
        d.formul(ws, i + 1, 8, f'=IF($B{r}="","",SUMIFS(Hareketler!$G$2:$G${H+1},Hareketler!$B$2:$B${H+1},$B{r}))', a, "para")

    ws = d.tablo("Hareketler", [("Tarih", 13, "tarih", 0, None), ("Cari Adı", 28, "", 0, f"=Cariler!$B$2:$B${N+1}"), ("İşlem", 15, "", 0, ISLEM), ("Açıklama", 28, "", 0, None), ("Tutar", 15, "para", 0, None), ("Borç", 15, "para", 1, None), ("Alacak", 15, "para", 1, None), ("Vade Tarihi", 13, "tarih", 0, None), ("Esas Vade", 13, "tarih", 1, None), ("Ekstre Sırası", 10, "adet", 1, None)], H)
    ws.set_column(9, 9, None, None, {"hidden": True})
    sira, ekstre = 0, []
    for i in range(H):
        r = i + 2
        b = a = ev = s = None
        if i < len(har):
            h = har[i]
            for c, v, t in ((0, h[0], "tarih"), (1, h[1], ""), (2, h[2], ""), (3, h[3], ""), (4, h[4], "para"), (7, h[5], "tarih")):
                d.yaz(ws, i + 1, c, v, t)
            b, a = (h[4], None) if h[2] in borclu else (None, h[4])
            ev = h[5] or h[0]
            if h[1] == secili and bas <= h[0] <= son:
                sira += 1
                s = sira
                ekstre.append(h)
        d.formul(ws, i + 1, 5, f'=IF(OR(C{r}="Satış",C{r}="Ödeme",C{r}="Alıştan İade",C{r}="Borç Yaz"),E{r},"")', b, "para")
        d.formul(ws, i + 1, 6, f'=IF(OR(C{r}="Tahsilat",C{r}="Alış",C{r}="Satıştan İade",C{r}="Alacak Yaz"),E{r},"")', a, "para")
        d.formul(ws, i + 1, 8, f'=IF(A{r}="","",IF(H{r}="",A{r},H{r}))', ev, "tarih")
        d.formul(ws, i + 1, 9, f'=IF(AND(B{r}<>"",B{r}=Ekstre!$B$2,A{r}>=Ekstre!$B$3,A{r}<=Ekstre!$B$4),COUNT(J$1:J{r-1})+1,"")', s, "adet")

    ws = d.tablo("Ekstre", [("Sıra", 16, "adet", 1, None), ("Tarih", 26, "tarih", 1, None), ("İşlem", 15, "", 1, None), ("Açıklama", 28, "", 1, None), ("Borç", 15, "para", 1, None), ("Alacak", 15, "para", 1, None), ("Bakiye", 15, "para", 1, None)], E, ust=6)
    ws.write(0, 0, "Cari ekstresi: sarı hücreleri değiştirin", d.bicim(bold=True, font_size=14, font_color="#145A41"))
    sari = dict(border=1, border_color="#C9A227", bg_color="#FFF9E0", font_color="#0000FF")
    for r, (e, v, t) in enumerate([("Cari Adı", secili, ""), ("Başlangıç", bas, "tarih"), ("Bitiş", son, "tarih")], start=1):
        ws.write(r, 0, e, d.bicim(bold=True))
        if t:
            ws.write_datetime(r, 1, dt.datetime(v.year, v.month, v.day), d.bicim(num_format="dd.mm.yyyy", align="left", **sari))
        else:
            ws.write(r, 1, v, d.bicim(**sari))
    ws.data_validation(1, 1, 1, 1, {"validate": "list", "source": f"=Cariler!$B$2:$B${N+1}"})
    dev = yuvarla(sum(c[4] or 0 for c in cariler if c[1] == secili) + top(secili, "B", lambda h: h[0] < bas) - top(secili, "A", lambda h: h[0] < bas))
    ws.write(4, 0, "Devreden Bakiye", d.bicim(bold=True))
    P = f"Hareketler!$B$2:$B${H+1},$B$2,Hareketler!$A$2:$A${H+1},\"<\"&$B$3"
    d.formul(ws, 4, 1, f"=ROUND(SUMIFS(Cariler!$G$2:$G${N+1},Cariler!$B$2:$B${N+1},$B$2)+SUMIFS(Hareketler!$F$2:$F${H+1},{P})-SUMIFS(Hareketler!$G$2:$G${H+1},{P}),2)", dev, "para")
    d.formul(ws, 5, 0, f'=IF(MAX(Hareketler!$J$2:$J${H+1})>{E},"Bu aralıkta {E} satırdan çok hareket var; tarih aralığını daraltın.","")', "", "", hesap=False)
    bakiye = dev
    for i in range(E):
        r = i + 8
        v = [None] * 7
        if i < len(ekstre):
            h = ekstre[i]
            b, a = (h[4], None) if h[2] in borclu else (None, h[4])
            bakiye = yuvarla(bakiye + (b or 0) - (a or 0))
            v = [i + 1, h[0], h[2], h[3], b, a, bakiye]
        d.formul(ws, i + 7, 0, f'=IF({i+1}<=MAX(Hareketler!$J$2:$J${H+1}),{i+1},"")', v[0], "adet")
        for c, k, t in ((1, "A", "tarih"), (2, "C", ""), (3, "D", ""), (4, "F", "para"), (5, "G", "para")):
            bos = '&""' if t == "" else ""
            d.formul(ws, i + 7, c, f'=IF($A{r}="","",INDEX(Hareketler!${k}$2:${k}${H+1},MATCH($A{r},Hareketler!$J$2:$J${H+1},0)){bos})', v[c], t)
        once = "$B$5" if i == 0 else f"G{r-1}"
        d.formul(ws, i + 7, 6, f'=IF($A{r}="","",ROUND({once}+N(E{r})-N(F{r}),2))', v[6], "para")

    ws = d.tablo("Yaşlandırma", [("Cari Adı", 28, "", 1, None)] + [(b, 16, "para", 1, None) for b in ("Toplam Alacak", "Vadesi Gelmemiş", "1-30 Gün Gecikmiş", "31-60 Gün Gecikmiş", "61-90 Gün Gecikmiş", "90 Günden Fazla")], N)
    ytop = [0] * 6
    for i in range(N):
        r = i + 2
        v = [None] * 7
        if i < len(cariler) and bak[cariler[i][1]] > 0:
            ad = cariler[i][1]
            kalan = bak[ad]
            v = [ad, kalan]
            for alt, ust in ((None, 0), (0, 30), (30, 60), (60, 90)):
                def uy(h, alt=alt, ust=ust):
                    gec = (GUN - (h[5] or h[0])).days
                    return gec <= 0 if alt is None else alt < gec <= ust
                x = min(kalan, top(ad, "B", uy))
                v.append(yuvarla(x))
                kalan = yuvarla(kalan - x)
            v.append(kalan)
            ytop = [yuvarla(p + q) for p, q in zip(ytop, v[1:])]
        d.formul(ws, i + 1, 0, f'=IF(N(Cariler!E{r})>0,Cariler!B{r},"")', v[0], "")
        d.formul(ws, i + 1, 1, f'=IF($A{r}="","",Cariler!E{r})', v[1], "para")
        S = f"SUMIFS(Hareketler!$F$2:$F${H+1},Hareketler!$B$2:$B${H+1},$A{r},Hareketler!$I$2:$I${H+1},"
        d.formul(ws, i + 1, 2, f'=IF($A{r}="","",MIN(B{r},{S}">="&BUGUN)))', v[2], "para")
        for c, (yeni, eski) in enumerate(((0, 30), (30, 60), (60, 90)), start=3):
            k = kol(c)
            d.formul(ws, i + 1, c, f'=IF($A{r}="","",MIN(ROUND(B{r}-SUM(C{r}:{kol(c-1)}{r}),2),{S}"<"&BUGUN-{yeni},Hareketler!$I$2:$I${H+1},">="&BUGUN-{eski})))', v[c], "para")
        d.formul(ws, i + 1, 6, f'=IF($A{r}="","",ROUND(B{r}-SUM(C{r}:F{r}),2))', v[6], "para")
    al = sum(v for v in bak.values() if v > 0)
    bo = -sum(v for v in bak.values() if v < 0)
    d.ozet("Cari takip özeti", [
        BUGUN,
        ("Toplam alacağınız", f'=SUMIF(Cariler!$E$2:$E${N+1},">0")', al, "para", None, "Size borçlu olan carilerin toplamı."),
        ("Toplam borcunuz", f'=-SUMIF(Cariler!$E$2:$E${N+1},"<0")', bo, "para", None, "Sizin borçlu olduğunuz carilerin toplamı."),
        ("Vadesi geçmiş alacak", f"=SUM(Yaşlandırma!$D$2:$G${N+1})", yuvarla(sum(ytop[2:])), "para", None, "Tahsilatlar en eski vadeli borçtan düşülür."),
        ("90 günden fazla gecikmiş", f"=SUM(Yaşlandırma!$G$2:$G${N+1})", ytop[5], "para", None, "Açılış bakiyesi de bu sütuna girer; çünkü vadesi yazılmamıştır."),
        ("Cariler sayfasında olmayan ad", f'=SUMPRODUCT((Hareketler!$B$2:$B${H+1}<>"")*(COUNTIF(Cariler!$B$2:$B${N+1},Hareketler!$B$2:$B${H+1})=0))', 0, "adet", None, "0 olmalı. Değilse Hareketler sayfasında adı farklı yazılmış satır var."),
    ])
    C = "Cariler!"
    al_ = lambda k: f'=IF({C}${k}{{r}}="","",{C}${k}{{r}})'
    d.aktar([
        ("Cari No", 11, "metin", al_("A")), ("Cari Adı", 28, "", al_("B")), ("Tür", 12, "", al_("C")), ("Telefon", 17, "metin", al_("D")),
        ("Bakiye", 15, "para", f'=IF({C}$B{{r}}="","",IF({C}$C{{r}}="Tedarikçi",-{C}$E{{r}},{C}$E{{r}}))'), ("Not", 30, "", al_("J")),
    ], [[c[0], c[1], c[2], c[3], -bak[c[1]] if c[2] == "Tedarikçi" else bak[c[1]], c[5]] for c in cariler], N)
    d.bitir([
        "Cariler sayfasına müşteri ve tedarikçilerinizi yazın. Önceden gelen borç varsa Açılış Bakiyesi'ne girin: size borçluysa artı, siz borçluysanız eksi.",
        "Her satış, tahsilat, alış ve ödemeyi Hareketler sayfasına tarih sırasıyla yazın. Cari adını ve işlemi listeden seçin; Borç ve Alacak kendiliğinden dolar.",
        "Bakiye = açılış + borç - alacak. Artı bakiye size borçlu olanı, eksi bakiye sizin borcunuzu gösterir.",
        "Ekstre sayfasında cariyi ve tarih aralığını seçin; o carinin dökümü ve yürüyen bakiyesi çıkar.",
        "Yaşlandırma sayfası alacağın ne kadar geciktiğini gösterir. Vade yazılmayan satışta işlem tarihi vade sayılır.",
        SIL,
        "Şablon 300 cari ve 1.000 hareket içindir. Daha fazlasını yazarsanız formüller görmez; o noktada dosyayı yıl yıl ayırın ya da bir programa geçin.",
        "Destek Ofis'e geçerken: Cari ekranında Excel / Sheets'ten Yükle deyip bu dosyanın Programa Aktar sayfasını seçin. Güncel bakiye açılış bakiyesi olur. O sayfada tedarikçiye borcunuz artı yazılır; program tedarikçide böyle okur.",
    ])


def taksit():
    """Taksit takip: plan, vadeler, gecikme ve aylık beklenen tahsilat."""
    d = Dosya("taksit-takip-sablonu.xlsx", "Taksit Takip Şablonu")
    N, T, M = 200, 1000, 36
    K = "'Taksit Kartları'!"
    kart = [
        ("Ayşe Demir", "0500 000 00 01", 60000, 12000, 8, D(2026, 9, 15), "Yatak odası"),
        ("Mehmet Kaya", "0500 000 00 02", 25000, None, 6, D(2026, 10, 31), "Ay sonu vadeli"),
        ("Zeynep Arslan", "0500 000 00 03", 18000, 3000, 3, D(2026, 8, 10), None),
        ("Emre Şahin", "0500 000 00 04", 40000, 10000, 12, D(2027, 1, 5), None),
    ]
    tah = [
        (D(2026, 8, 10), "Zeynep Arslan", 5000, "Nakit"),
        (D(2026, 9, 11), "Zeynep Arslan", 5000, "Nakit"),
        (D(2026, 9, 15), "Ayşe Demir", 6000, "POS"),
        (D(2026, 10, 12), "Zeynep Arslan", 5000, "Havale / EFT"),
        (D(2026, 10, 16), "Ayşe Demir", 6000, "POS"),
        (D(2026, 11, 2), "Mehmet Kaya", 4166.67, "Nakit"),
        (D(2026, 11, 20), "Ayşe Demir", 3500, "Nakit"),
    ]
    ws = d.tablo("Taksit Kartları", [("Müşteri", 26, "", 0, None), ("Telefon", 17, "metin", 0, None), ("Toplam Tutar", 15, "para", 0, None), ("Peşinat", 14, "para", 0, None), ("Taksit Sayısı", 10, "adet", 0, None), ("İlk Vade", 13, "tarih", 0, None), ("Taksit Tutarı", 15, "para", 1, None), ("Ödenen", 15, "para", 1, None), ("Kalan", 15, "para", 1, None), ("Geciken Tutar", 15, "para", 1, None), ("Geciken Taksit", 10, "adet", 1, None), ("Sıradaki Vade", 13, "tarih", 1, None), ("Not", 28, "", 0, None)], N)
    ws.data_validation(1, 4, N, 4, {"validate": "integer", "criteria": "between", "minimum": 1, "maximum": M, "error_title": "Taksit sayısı", "error_message": "1 ile 36 arasında bir sayı yazın."})
    say = lambda v: v or 0
    vade, tt, sonuc = [], [], []
    for i in range(N):
        r = i + 2
        v = [None] * 6
        if i < len(kart):
            ad, tel, top, pes, n, ilk, nt = kart[i]
            for c, x, t in ((0, ad, ""), (1, tel, "metin"), (2, top, "para"), (3, pes, "para"), (4, n, "adet"), (5, ilk, "tarih"), (12, nt, "")):
                d.yaz(ws, i + 1, c, x, t)
            vs = [ay_ekle(ilk, k) for k in range(n)]
            g = yuvarla((top - say(pes)) / n)
            od = yuvarla(say(pes) + sum(x[2] for x in tah if x[1] == ad))
            ka = yuvarla(top - od)
            gelen = sum(x < GUN for x in vs)
            ge = max(0, yuvarla(say(pes) + (top - say(pes) if gelen >= n else gelen * g) - od))
            sr = "Bitti" if ka <= 0 else vs[min(n, int((od - say(pes) + 0.005) / g) + 1) - 1]
            v = [g, od, ka, ge, math.ceil(ge / g) if ge else 0, sr]
            vade.append(vs)
            tt.append(g)
            sonuc.append(v)
        V = f"Vadeler!$B{r}:${kol(M)}{r}"
        d.formul(ws, i + 1, 6, f'=IF(OR($A{r}="",N($E{r})<1),"",ROUND((C{r}-N(D{r}))/E{r},2))', v[0], "para")
        d.formul(ws, i + 1, 7, f'=IF($A{r}="","",ROUND(N(D{r})+SUMIFS(Tahsilatlar!$C$2:$C${T+1},Tahsilatlar!$B$2:$B${T+1},$A{r}),2))', v[1], "para")
        d.formul(ws, i + 1, 8, f'=IF($A{r}="","",ROUND(C{r}-H{r},2))', v[2], "para")
        d.formul(ws, i + 1, 9, f'=IF(G{r}="","",MAX(0,ROUND(N(D{r})+IF(COUNTIF({V},"<"&BUGUN)>=E{r},C{r}-N(D{r}),COUNTIF({V},"<"&BUGUN)*G{r})-H{r},2)))', v[3], "para")
        d.formul(ws, i + 1, 10, f'=IF(G{r}="","",ROUNDUP(J{r}/G{r},0))', v[4], "adet")
        d.formul(ws, i + 1, 11, f'=IF(G{r}="","",IF(I{r}<=0,"Bitti",INDEX({V},1,MIN(E{r},INT((H{r}-N(D{r})+0.005)/G{r})+1))))', v[5], "tarih")
    ws.conditional_format(1, 9, N, 9, {"type": "formula", "criteria": "=N($J2)>0", "format": d.wb.add_format({"font_color": "#9C2B12", "bold": True})})

    ws = d.tablo("Tahsilatlar", [("Tarih", 13, "tarih", 0, None), ("Müşteri", 26, "", 0, f"={K}$A$2:$A${N+1}"), ("Tutar", 15, "para", 0, None), ("Ödeme Yolu", 16, "", 0, YOL), ("Not", 34, "", 0, None)], T)
    for i, x in enumerate(tah):
        for c, t in enumerate(("tarih", "", "para", "")):
            d.yaz(ws, i + 1, c, x[c], t)

    ws = d.tablo("Vadeler", [("Müşteri", 26, "", 1, None)] + [("", 12, "tarih", 1, None)] * M + [("Taksit Tutarı", 14, "para", 1, None)], N)
    bas = d.bicim(bold=True, font_color="#FFFFFF", bg_color="#145A41", border=1, border_color="#FFFFFF", num_format='0". Taksit"')
    for k in range(M):
        ws.write_number(0, k + 1, k + 1, bas)
    for i in range(N):
        r = i + 2
        var = i < len(kart)
        d.formul(ws, i + 1, 0, f'=IF({K}$A{r}="","",{K}$A{r})', kart[i][0] if var else None, "")
        for k in range(M):
            d.formul(ws, i + 1, k + 1, f'=IF(AND(N({K}$E{r})>={kol(k+1)}$1,N({K}$F{r})>0),EDATE({K}$F{r},{kol(k+1)}$1-1),"")', vade[i][k] if var and k < len(vade[i]) else None, "tarih")
        d.formul(ws, i + 1, M + 1, f"=N({K}G{r})", tt[i] if var else 0, "para")
    kosul = f'AND(ISNUMBER(B2),B$1<=INT((N({K}$H2)-N({K}$D2)+0.005)/MAX(0.01,N({K}$G2))))'
    ws.conditional_format(1, 1, N, M, {"type": "formula", "criteria": "=" + kosul, "format": d.wb.add_format({"font_color": "#2F7D5B"}), "stop_if_true": True})
    ws.conditional_format(1, 1, N, M, {"type": "formula", "criteria": "=AND(ISNUMBER(B2),B2<BUGUN)", "format": d.wb.add_format({"font_color": "#9C2B12", "bold": True})})

    ws = d.tablo("Aylık Beklenen", [("Ay", 13, "ay", 1, None), ("Vadesi Gelen Taksit", 14, "adet", 1, None), ("Beklenen Tutar", 16, "para", 1, None)], 12)
    A = f"Vadeler!$B$2:${kol(M)}${N+1}"
    ayv = []
    for i in range(12):
        r = i + 2
        ay = ay_ekle(D(GUN.year, GUN.month, 1), i)
        es = [tt[j] for j, vs in enumerate(vade) for x in vs if (x.year, x.month) == (ay.year, ay.month)]
        ayv.append(yuvarla(sum(es)))
        d.formul(ws, i + 1, 0, f"=EDATE(DATE(YEAR(BUGUN),MONTH(BUGUN),1),{i})", ay, "ay")
        d.formul(ws, i + 1, 1, f'=COUNTIFS({A},">="&A{r},{A},"<"&EDATE(A{r},1))', len(es), "adet")
        d.formul(ws, i + 1, 2, f"=SUMPRODUCT(({A}>=A{r})*({A}<EDATE(A{r},1))*Vadeler!${kol(M+1)}$2:${kol(M+1)}${N+1})", ayv[-1], "para")
    d.ozet("Taksit özeti", [
        BUGUN,
        ("Toplam kalan alacak", f"=SUM({K}$I$2:$I${N+1})", yuvarla(sum(v[2] for v in sonuc)), "para", None, "Bütün kartlarda kalan."),
        ("Geciken tutar", f"=SUM({K}$J$2:$J${N+1})", yuvarla(sum(v[3] for v in sonuc)), "para", None, "Vadesi dünden önce dolmuş, ödenmemiş taksitler."),
        ("Geciken kişi", f'=COUNTIF({K}$J$2:$J${N+1},">0")', sum(v[3] > 0 for v in sonuc), "adet", None, "En az bir taksiti geciken kart sayısı."),
        ("Bu ay vadesi gelen", "='Aylık Beklenen'!$C$2", ayv[0], "para", None, "Bu ayın taksitleri; ödenmiş olanlar da içindedir."),
    ])
    al_ = lambda k: f'=IF({K}${k}{{r}}="","",{K}${k}{{r}})'
    d.aktar([
        ("Müşteri", 26, "", al_("A")), ("Telefon", 17, "metin", al_("B")),
        ("Toplam Tutar", 15, "para", f'=IF({K}$A{{r}}="","",ROUND(N({K}$C{{r}})-N({K}$D{{r}}),2))'),
        ("Taksit Sayısı", 10, "adet", al_("E")), ("İlk Vade", 13, "tarih", al_("F")),
        ("Ödenen", 15, "para", f'=IF({K}$A{{r}}="","",ROUND({K}$H{{r}}-N({K}$D{{r}}),2))'), ("Not", 28, "", al_("M")),
    ], [[x[0], x[1], yuvarla(x[2] - say(x[3])), x[4], x[5], yuvarla(v[1] - say(x[3])), x[6]] for x, v in zip(kart, sonuc)], N)
    d.bitir([
        "Taksit Kartları sayfasında her satış için bir satır doldurun: toplam tutar, varsa peşinat, taksit sayısı (en çok 36) ve ilk vade. Taksit tutarı kendiliğinden bölünür.",
        "Para geldikçe Tahsilatlar sayfasına yazın ve müşteriyi listeden seçin. Tahsilat en eski taksitten başlayarak düşer.",
        "Vadeler sayfasında her taksitin günü görünür: yeşil ödenmiş, kırmızı gecikmiş taksittir. Ayın 31'inde başlayan plan kısa aylarda ayın son gününe düşer.",
        "Aylık Beklenen sayfası önünüzdeki 12 ayda hangi ay ne kadar taksitin vadesi geleceğini gösterir.",
        "Aynı kişiye ikinci plan açarsanız adını ayırın, örneğin Ayşe Demir (2). Tahsilatlar ada göre toplanır.",
        "Bölünme kuruşlu çıkarsa birkaç kuruşluk fark son taksitte kapanır.",
        SIL,
        "Destek Ofis'e geçerken: Taksitler ekranında Excel / Sheets'ten Yükle deyip bu dosyanın Programa Aktar sayfasını seçin. Peşinat o sayfada düşülmüştür; vadeler, ödenen ve kalan aynı gelir.",
    ])


def servis():
    """Okul servisi: öğrenci başına aylık ödeme, plaka özeti, araç tarihleri."""
    d = Dosya("okul-servisi-ucret-takip-sablonu.xlsx", "Okul Servisi Ücret Takip Şablonu")
    N, P = 300, 30
    ogr = [
        ("Elif Aydın", "Hakan Aydın", "0500 000 00 01", "Cumhuriyet İlkokulu", "3-A", "Merkez", "42 S 0001", 3000, None, None, [3000, 3000, 3000, 3000]),
        ("Can Çelik", "Burcu Çelik", "0500 000 00 02", "Cumhuriyet İlkokulu", "2-B", "Merkez", "42 S 0001", 3000, None, None, [3000, 3000, 3000]),
        ("Defne Koç", "Selim Koç", "0500 000 00 03", "Atatürk Ortaokulu", "6-C", "Sanayi", "42 S 0002", 3500, "Ekim", None, [None, 3500, 1500]),
        ("Mert Şahin", "Derya Şahin", "0500 000 00 04", "Atatürk Ortaokulu", "7-A", "Sanayi", "42 S 0002", 3500, None, "Kasım", [3500, 3500, 3500]),
        ("Ada Yıldız", "Okan Yıldız", "0500 000 00 05", "Cumhuriyet İlkokulu", "1-A", "Yeni Mahalle", "42 S 0001", 2800, None, None, [2800, 2800, 2800, 2800]),
    ]
    arac = [("42 S 0001", "Kemal Usta", "0500 000 00 11", D(2027, 1, 12), D(2027, 3, 4)), ("42 S 0002", "Nihat Usta", "0500 000 00 12", D(2027, 5, 20), D(2027, 2, 18))]
    gecen = max(0, min(10, (GUN.year - 2026) * 12 + GUN.month - 8 - (0 if GUN.day > 5 else 1)))
    AY0 = 10
    ws = d.tablo("Öğrenciler", [("Öğrenci", 22, "", 0, None), ("Veli Adı", 20, "", 0, None), ("Veli Telefon", 17, "metin", 0, None), ("Okul", 22, "", 0, None), ("Sınıf", 8, "metin", 0, None), ("Güzergâh", 14, "", 0, None), ("Servis Plaka", 13, "", 0, f"=Araçlar!$A$2:$A${P+1}"), ("Aylık Ücret", 13, "para", 0, None), ("İlk Ay", 10, "", 0, "=$K$1:$T$1"), ("Son Ay", 10, "", 0, "=$K$1:$T$1")] + [(a, 11, "para", 0, None) for a in EGITIM] + [("Toplam Ödenen", 14, "para", 1, None), ("Ödenmesi Gereken", 14, "para", 1, None), ("Geciken", 13, "para", 1, None), ("Durum", 12, "", 1, None), ("Not", 26, "", 0, None)], N)
    so = []
    for i in range(N):
        r = i + 2
        v = [None] * 4
        if i < len(ogr):
            o = ogr[i]
            for c in range(10):
                d.yaz(ws, i + 1, c, o[c], "metin" if c in (2, 4) else "para" if c == 7 else "")
            for c, x in enumerate(o[10]):
                d.yaz(ws, i + 1, AY0 + c, x, "para")
            od = sum(x or 0 for x in o[10])
            il = EGITIM.index(o[8]) + 1 if o[8] else 1
            sn = EGITIM.index(o[9]) + 1 if o[9] else 10
            ge = o[7] * max(0, min(gecen, sn) - il + 1)
            v = [od, ge, max(0, ge - od), "Gecikmiş" if ge > od else "Gecikme Yok"]
            so.append((o[6], o[7], v))
        d.formul(ws, i + 1, 20, f'=IF($A{r}="","",SUM(K{r}:T{r}))', v[0], "para")
        d.formul(ws, i + 1, 21, f'=IF($A{r}="","",N(H{r})*MAX(0,MIN(GECENAY,IF(J{r}="",10,MATCH(J{r},$K$1:$T$1,0)))-IF(I{r}="",1,MATCH(I{r},$K$1:$T$1,0))+1))', v[1], "para")
        d.formul(ws, i + 1, 22, f'=IF($A{r}="","",MAX(0,V{r}-U{r}))', v[2], "para")
        d.formul(ws, i + 1, 23, f'=IF($A{r}="","",IF(W{r}>0,"Gecikmiş","Gecikme Yok"))', v[3], "")
    ws.conditional_format(1, 22, N, 23, {"type": "formula", "criteria": "=N($W2)>0", "format": d.wb.add_format({"font_color": "#9C2B12", "bold": True})})

    ws = d.tablo("Araçlar", [("Servis Plaka", 14, "", 0, None), ("Şoför", 20, "", 0, None), ("Şoför Telefon", 17, "metin", 0, None), ("Öğrenci Sayısı", 11, "adet", 1, None), ("Aylık Toplam", 15, "para", 1, None), ("Toplanan", 15, "para", 1, None), ("Geciken", 15, "para", 1, None), ("Muayene Bitiş Tarihi", 14, "tarih", 0, None), ("Sigorta Bitiş Tarihi", 14, "tarih", 0, None), ("En Yakın Bitişe Kalan Gün", 15, "adet", 1, None), ("Not", 26, "", 0, None)], P)
    for i in range(P):
        r = i + 2
        v = [None] * 5
        if i < len(arac):
            a = arac[i]
            for c, x, t in ((0, a[0], ""), (1, a[1], ""), (2, a[2], "metin"), (7, a[3], "tarih"), (8, a[4], "tarih")):
                d.yaz(ws, i + 1, c, x, t)
            m = [s for s in so if s[0] == a[0]]
            v = [len(m), sum(s[1] for s in m), sum(s[2][0] for s in m), sum(s[2][2] for s in m), (min(a[3], a[4]) - GUN).days]
        d.formul(ws, i + 1, 3, f'=IF($A{r}="","",COUNTIF(Öğrenciler!$G$2:$G${N+1},$A{r}))', v[0], "adet")
        for c, k in ((4, "H"), (5, "U"), (6, "W")):
            d.formul(ws, i + 1, c, f'=IF($A{r}="","",SUMIFS(Öğrenciler!${k}$2:${k}${N+1},Öğrenciler!$G$2:$G${N+1},$A{r}))', v[c - 3], "para")
        d.formul(ws, i + 1, 9, f'=IF(COUNT(H{r}:I{r})=0,"",MIN(H{r}:I{r})-BUGUN)', v[4], "adet")
    ws.conditional_format(1, 9, P, 9, {"type": "formula", "criteria": "=AND(ISNUMBER($J2),$J2<=30)", "format": d.wb.add_format({"font_color": "#9C2B12", "bold": True})})
    d.ozet("Servis özeti", [
        BUGUN,
        ("Eğitim yılının başladığı yıl", 2026, None, "adet", "YIL", "2026-2027 için 2026 yazın."),
        ("Aylık ücretin son ödeme günü", 5, None, "adet", "ODEMEGUNU", "Bu gün geçince o ayın ücreti gecikmiş sayılır."),
        ("Ödeme günü geçen ay sayısı", "=MAX(0,MIN(10,(YEAR(BUGUN)-YIL)*12+MONTH(BUGUN)-8-IF(DAY(BUGUN)>ODEMEGUNU,0,1)))", gecen, "adet", "GECENAY", "Eylül'den bu yana."),
        ("Toplanan", f"=SUM(Öğrenciler!$U$2:$U${N+1})", sum(s[2][0] for s in so), "para", None, "Bu eğitim yılında alınan toplam."),
        ("Geciken", f"=SUM(Öğrenciler!$W$2:$W${N+1})", sum(s[2][2] for s in so), "para", None, "Ödeme günü geçmiş, alınmamış ücret."),
        ("Geciken öğrenci", f'=COUNTIF(Öğrenciler!$W$2:$W${N+1},">0")', sum(s[2][2] > 0 for s in so), "adet", None, "Velisi aranacak öğrenci sayısı."),
        ("Plakası Araçlar sayfasında olmayan öğrenci", f'=SUMPRODUCT((Öğrenciler!$A$2:$A${N+1}<>"")*(COUNTIF(Araçlar!$A$2:$A${P+1},Öğrenciler!$G$2:$G${N+1})=0))', 0, "adet", None, "0 olmalı. Değilse bir öğrencinin plakası boş ya da farklı yazılmış."),
    ])
    O = "Öğrenciler!"
    al_ = lambda k: f'=IF({O}${k}{{r}}="","",{O}${k}{{r}})'
    ilk, sonu = f'IF({O}$I{{r}}="",1,MATCH({O}$I{{r}},{O}$K$1:$T$1,0))', f'IF({O}$J{{r}}="",10,MATCH({O}$J{{r}},{O}$K$1:$T$1,0))'
    bek = []
    for o, s in zip(ogr, so):
        il, sn = EGITIM.index(o[8]) + 1 if o[8] else 1, EGITIM.index(o[9]) + 1 if o[9] else 10
        bek.append([o[0], o[2], o[6], o[5], o[7] * (sn - il + 1), sn - il + 1, ay_ekle(D(2026, 9, 5), il - 1), s[2][0], f"Veli: {o[1]}, {o[3]} {o[4]}"])
    d.aktar([
        ("Öğrenci", 22, "", al_("A")), ("Veli Telefon", 17, "metin", al_("C")), ("Plaka", 13, "", al_("G")), ("Güzergâh", 14, "", al_("F")),
        ("Toplam Tutar", 15, "para", f'=IF({O}$A{{r}}="","",N({O}$H{{r}})*F{{r}})'),
        ("Taksit Sayısı", 10, "adet", f'=IF({O}$A{{r}}="","",MAX(0,{sonu}-{ilk}+1))'),
        ("İlk Vade", 13, "tarih", f'=IF({O}$A{{r}}="","",EDATE(DATE(YIL,9,ODEMEGUNU),{ilk}-1))'), ("Ödenen", 15, "para", al_("U")),
        ("Not", 46, "", f'=IF({O}$A{{r}}="","","Veli: "&{O}$B{{r}}&", "&{O}$D{{r}}&" "&{O}$E{{r}})'),
    ], bek, N)
    d.bitir([
        "Önce Araçlar sayfasına plakaları yazın, sonra Öğrenciler sayfasında her öğrencinin plakasını listeden seçin.",
        "Özet sayfasında eğitim yılını ve ücretin son ödeme gününü yazın. Örnek 2026-2027 ve ayın 5'idir.",
        "Veli ödedikçe o ayın hücresine aldığınız tutarı yazın. Kısmi ödemede aldığınız kadarını yazın; kalanı Geciken sütununda görünür.",
        "Yıl içinde başlayan öğrencide İlk Ay'ı, ayrılan öğrencide Son Ay'ı seçin. Boş bırakılırsa Eylül'den Haziran'a bütün aylar sayılır.",
        "Araçlar sayfası her plakanın öğrenci sayısını, aylık toplamını ve gecikenini verir; muayene ya da sigortaya 30 gün kalınca sayı kırmızı olur.",
        SIL,
        "Destek Ofis'e geçerken: Taksitler ekranında Excel / Sheets'ten Yükle deyip bu dosyanın Programa Aktar sayfasını seçin. Her öğrencinin hesabı ve aylık planı birlikte açılır; plakaya ve güzergâha göre gruplanır, ödenen aylar düşülür.",
    ])


def kira():
    """Kira takip: taşınmaz başına 12 ay, geciken kira, sözleşme bitişi, mülk sahibi özeti."""
    d = Dosya("kira-takip-sablonu.xlsx", "Kira Takip Şablonu")
    N, S = 200, 40
    kr = [
        ("Çınar Apt. D.3", "Ayşe Demir", "0500 000 00 01", "Hasan Yıldız", 15000, 5, D(2026, 3, 1), D(2027, 2, 28), 30000, [None, None] + [15000] * 10),
        ("Çınar Apt. D.7", "Mehmet Kaya", "0500 000 00 02", "Hasan Yıldız", 14000, 1, D(2025, 7, 15), D(2027, 7, 14), 28000, [14000] * 11),
        ("Lale Sok. Dükkân 2", "Koç Ambalaj", "0500 000 00 03", "Fatma Arslan", 22500, 10, D(2026, 9, 1), D(2027, 8, 31), None, [None] * 8 + [22500, 22500, 10000]),
        ("Gül Sitesi B-12", "Emre Şahin", "0500 000 00 04", "Fatma Arslan", 18000, 28, D(2026, 12, 1), D(2027, 11, 30), 18000, [None] * 11),
    ]
    Y = 2026
    ws = d.tablo("Kiralar", [("Taşınmaz", 24, "", 0, None), ("Kiracı", 22, "", 0, None), ("Kiracı Telefon", 17, "metin", 0, None), ("Mülk Sahibi", 20, "", 0, None), ("Kira Bedeli", 14, "para", 0, None), ("Ödeme Günü", 9, "adet", 0, None), ("Sözleşme Başlangıç Tarihi", 14, "tarih", 0, None), ("Sözleşme Bitiş Tarihi", 14, "tarih", 0, None), ("Depozito", 13, "para", 0, None)] + [(a, 12, "para", 0, None) for a in AYLAR] + [("Toplam Ödenen", 14, "para", 1, None), ("Ödenmesi Gereken", 14, "para", 1, None), ("Geciken", 13, "para", 1, None), ("Sözleşme Bitişine Kalan Gün", 14, "adet", 1, None), ("Not", 26, "", 0, None)], N)
    ws.data_validation(1, 5, N, 5, {"validate": "integer", "criteria": "between", "minimum": 1, "maximum": 28, "error_title": "Ödeme günü", "error_message": "1 ile 28 arasında bir gün yazın."})
    so = []
    for i in range(N):
        r = i + 2
        v = [None] * 4
        if i < len(kr):
            k = kr[i]
            for c in range(9):
                d.yaz(ws, i + 1, c, k[c], {2: "metin", 4: "para", 5: "adet", 6: "tarih", 7: "tarih", 8: "para"}.get(c, ""))
            for c, x in enumerate(k[9]):
                d.yaz(ws, i + 1, 9 + c, x, "para")
            od = sum(x or 0 for x in k[9])
            ay = sum(1 for m in range(1, 13) if k[6] <= D(Y, m, k[6].day) <= k[7] and D(Y, m, k[5]) < GUN)
            ge = k[4] * ay
            v = [od, ge, max(0, ge - od), (k[7] - GUN).days]
            so.append((k[3], k[4], v))
        A = "DATE(YIL,{1,2,3,4,5,6,7,8,9,10,11,12},"
        d.formul(ws, i + 1, 21, f'=IF($B{r}="","",SUM(J{r}:U{r}))', v[0], "para")
        d.formul(ws, i + 1, 22, f'=IF($B{r}="","",N(E{r})*SUMPRODUCT(({A}DAY(G{r}))>=G{r})*({A}DAY(G{r}))<=IF(H{r}="",2958465,H{r}))*({A}F{r})<BUGUN)))', v[1], "para")
        d.formul(ws, i + 1, 23, f'=IF($B{r}="","",MAX(0,W{r}-V{r}))', v[2], "para")
        d.formul(ws, i + 1, 24, f'=IF(OR($B{r}="",H{r}=""),"",H{r}-BUGUN)', v[3], "adet")
    ws.conditional_format(1, 23, N, 23, {"type": "formula", "criteria": "=N($X2)>0", "format": d.wb.add_format({"font_color": "#9C2B12", "bold": True})})
    ws.conditional_format(1, 24, N, 24, {"type": "formula", "criteria": "=AND(ISNUMBER($Y2),$Y2<=60)", "format": d.wb.add_format({"font_color": "#9C2B12", "bold": True})})
    ws = d.tablo("Mülk Sahipleri", [("Mülk Sahibi", 24, "", 0, None), ("Telefon", 17, "metin", 0, None), ("Taşınmaz Sayısı", 11, "adet", 1, None), ("Aylık Kira Toplamı", 16, "para", 1, None), ("Toplanan", 16, "para", 1, None), ("Geciken", 16, "para", 1, None), ("Not", 28, "", 0, None)], S)
    for i in range(S):
        r = i + 2
        v = [None] * 4
        if i < 2:
            ad = ("Hasan Yıldız", "Fatma Arslan")[i]
            d.yaz(ws, i + 1, 0, ad, "")
            d.yaz(ws, i + 1, 1, f"0500 000 00 2{i+1}", "metin")
            m = [s for s in so if s[0] == ad]
            v = [len(m), sum(s[1] for s in m), sum(s[2][0] for s in m), sum(s[2][2] for s in m)]
        d.formul(ws, i + 1, 2, f'=IF($A{r}="","",COUNTIF(Kiralar!$D$2:$D${N+1},$A{r}))', v[0], "adet")
        for c, k in ((3, "E"), (4, "V"), (5, "X")):
            d.formul(ws, i + 1, c, f'=IF($A{r}="","",SUMIFS(Kiralar!${k}$2:${k}${N+1},Kiralar!$D$2:$D${N+1},$A{r}))', v[c - 2], "para")
    d.ozet("Kira özeti", [
        BUGUN,
        ("Takip edilen yıl", Y, None, "adet", "YIL", "Yeni yılda dosyanın bir kopyasını alın, yılı değiştirin, ay sütunlarını boşaltın."),
        ("Bu yıl toplanan kira", f"=SUM(Kiralar!$V$2:$V${N+1})", sum(s[2][0] for s in so), "para", None, ""),
        ("Geciken kira", f"=SUM(Kiralar!$X$2:$X${N+1})", sum(s[2][2] for s in so), "para", None, "Ödeme günü geçmiş, alınmamış kira."),
        ("Geciken kiracı", f'=COUNTIF(Kiralar!$X$2:$X${N+1},">0")', sum(s[2][2] > 0 for s in so), "adet", None, ""),
        ("60 gün içinde biten sözleşme", f'=COUNTIFS(Kiralar!$Y$2:$Y${N+1},">=0",Kiralar!$Y$2:$Y${N+1},"<=60")', sum(0 <= s[2][3] <= 60 for s in so), "adet", None, "Kiracı ve mülk sahibiyle görüşülecek."),
    ])
    K = "Kiralar!"
    al_ = lambda k: f'=IF({K}${k}{{r}}="","",{K}${k}{{r}})'
    d.aktar([
        ("Kiracı", 22, "", al_("B")), ("Telefon", 17, "metin", al_("C")), ("Bakiye", 14, "para", al_("X")), ("Taşınmaz", 24, "", al_("A")),
        ("Mülk Sahibi", 20, "", al_("D")), ("Kira Bedeli", 14, "para", al_("E")), ("Ödeme Günü", 9, "adet", al_("F")),
        ("Sözleşme Başlangıç Tarihi", 14, "tarih", al_("G")), ("Sözleşme Bitiş Tarihi", 14, "tarih", al_("H")), ("Not", 26, "", al_("Z")),
    ], [[k[1], k[2], s[2][2], k[0], k[3], k[4], k[5], k[6], k[7], None] for k, s in zip(kr, so)], N)
    d.bitir([
        "Kiralar sayfasında her taşınmaz için bir satır doldurun. Ödeme Günü'ne 1 ile 28 arasında bir sayı yazın.",
        "Kira geldikçe o ayın hücresine aldığınız tutarı yazın. Eksik geldiyse gelen kadarını yazın, kalan Geciken sütununda görünür.",
        "Sözleşme bu yıl başladıysa önceki aylar gecikmiş sayılmaz; bitişten sonraki aylar da istenmez.",
        "Yıl içinde kira bedeli değişirse yeni bedelle ikinci bir satır açın: eski satırın bitiş tarihini, yeni satırın başlangıç tarihini değişikliğin gününe göre yazın.",
        "Mülk Sahipleri sayfasına adları yazın; kaç taşınmazı olduğu, toplanan ve geciken kira kendiliğinden gelir.",
        SIL,
        "Destek Ofis'e geçerken: Cari ekranında Excel / Sheets'ten Yükle deyip bu dosyanın Programa Aktar sayfasını seçin. Her kiracıya hesap açılır, bugüne kadar geciken kirası açılış bakiyesi olur.",
    ])


def police():
    """Poliçe: yenileme listesi, kalan prim, komisyon, şirket özeti."""
    d = Dosya("police-takip-sablonu.xlsx", "Poliçe Takip Şablonu")
    N, L, S = 500, 100, 20
    BR = ["Kasko", "Trafik", "DASK", "Konut", "Sağlık", "İşyeri", "Ferdi Kaza", "Nakliyat"]
    po = [
        ("P-1001", "Ayşe Demir", "0500 000 00 01", "Trafik", "Örnek Sigorta A", "42 ABC 01", D(2026, 1, 9), 9500, 0.1, 9500, None),
        ("P-1002", "Ayşe Demir", "0500 000 00 01", "Kasko", "Örnek Sigorta B", "42 ABC 01", D(2026, 1, 15), 28000, 0.15, 21000, None),
        ("P-1003", "Kaya Mobilya", "0500 000 00 02", "İşyeri", "Örnek Sigorta A", None, D(2025, 12, 20), 16000, 0.18, 16000, None),
        ("P-1004", "Zeynep Arslan", "0500 000 00 03", "DASK", "Örnek Sigorta B", None, D(2025, 12, 22), 1200, 0.12, 1200, "Evet"),
        ("P-1005", "Emre Şahin", "0500 000 00 04", "Trafik", "Örnek Sigorta A", "42 DEF 02", D(2026, 6, 18), 10250, 0.1, 5000, None),
    ]
    ws = d.tablo("Poliçeler", [("Poliçe No", 13, "metin", 0, None), ("Sigortalı", 24, "", 0, None), ("Telefon", 17, "metin", 0, None), ("Branş", 12, "", 0, BR), ("Sigorta Şirketi", 20, "", 0, f"='Şirket Özeti'!$A$2:$A${S+1}"), ("Plaka", 12, "", 0, None), ("Başlangıç Tarihi", 13, "tarih", 0, None), ("Bitiş Tarihi", 13, "tarih", 0, None), ("Prim", 14, "para", 0, None), ("Komisyon Oranı", 11, "oran", 0, None), ("Komisyon", 13, "para", 1, None), ("Ödenen", 14, "para", 0, None), ("Kalan Prim", 14, "para", 1, None), ("Kalan Gün", 9, "adet", 1, None), ("Durum", 14, "", 1, None), ("Yenilendi mi?", 11, "", 0, ["Evet", "Hayır"]), ("Not", 26, "", 0, None), ("Liste Sırası", 11, "", 1, None)], N)
    ws.set_column(17, 17, None, None, {"hidden": True})
    so = []
    for i in range(N):
        r = i + 2
        v = [None] * 5
        if i < len(po):
            p = po[i]
            bit = D(p[6].year + 1, p[6].month, p[6].day)
            for c, x, t in ((0, p[0], "metin"), (1, p[1], ""), (2, p[2], "metin"), (3, p[3], ""), (4, p[4], ""), (5, p[5], ""), (6, p[6], "tarih"), (7, bit, "tarih"), (8, p[7], "para"), (9, p[8], "oran"), (11, p[9], "para"), (15, p[10], "")):
                d.yaz(ws, i + 1, c, x, t)
            kg = (bit - GUN).days
            du = "Yenilendi" if p[10] == "Evet" else "Süresi Doldu" if kg < 0 else "Yenilenecek" if kg <= 30 else "Yürürlükte"
            v = [yuvarla(p[7] * p[8]), yuvarla(p[7] - p[9]), kg, du, seri(bit) + r / 100000 if du in ("Yenilenecek", "Süresi Doldu") else None]
            so.append((p, bit, v))
        d.formul(ws, i + 1, 10, f'=IF($B{r}="","",ROUND(N(I{r})*N(J{r}),2))', v[0], "para")
        d.formul(ws, i + 1, 12, f'=IF($B{r}="","",ROUND(N(I{r})-N(L{r}),2))', v[1], "para")
        d.formul(ws, i + 1, 13, f'=IF(OR($B{r}="",H{r}=""),"",H{r}-BUGUN)', v[2], "adet")
        d.formul(ws, i + 1, 14, f'=IF(N{r}="","",IF(P{r}="Evet","Yenilendi",IF(N{r}<0,"Süresi Doldu",IF(N{r}<=UYARIGUN,"Yenilenecek","Yürürlükte"))))', v[3], "")
        d.formul(ws, i + 1, 17, f'=IF(OR(O{r}="Yenilenecek",O{r}="Süresi Doldu"),H{r}+ROW()/100000,"")', v[4], "")
    ws.conditional_format(1, 14, N, 14, {"type": "formula", "criteria": '=OR($O2="Yenilenecek",$O2="Süresi Doldu")', "format": d.wb.add_format({"font_color": "#9C2B12", "bold": True})})
    liste = sorted((s for s in so if s[2][4]), key=lambda s: s[2][4])
    ws = d.tablo("Yenileme Listesi", [("Bitiş Tarihi", 13, "tarih", 1, None), ("Kalan Gün", 9, "adet", 1, None), ("Sigortalı", 24, "", 1, None), ("Telefon", 17, "", 1, None), ("Branş", 12, "", 1, None), ("Sigorta Şirketi", 20, "", 1, None), ("Plaka", 12, "", 1, None), ("Prim", 14, "para", 1, None), ("Poliçe No", 13, "", 1, None)], L)
    for i in range(L):
        r = i + 2
        v = [None] * 9
        if i < len(liste):
            p, bit, h = liste[i]
            v = [bit, h[2], p[1], p[2], p[3], p[4], p[5] or "", p[7], p[0]]
        R = f"Poliçeler!$R$2:$R${N+1}"
        for c, (k, t) in enumerate((("H", "tarih"), ("N", "adet"), ("B", ""), ("C", ""), ("D", ""), ("E", ""), ("F", ""), ("I", "para"), ("A", ""))):
            bos = '&""' if t == "" else ""
            d.formul(ws, i + 1, c, f'=IF(COUNT({R})<{i+1},"",INDEX(Poliçeler!${k}$2:${k}${N+1},MATCH(SMALL({R},{i+1}),{R},0)){bos})', v[c], t)
    ws = d.tablo("Şirket Özeti", [("Sigorta Şirketi", 24, "", 0, None), ("Poliçe Sayısı", 11, "adet", 1, None), ("Prim Toplamı", 16, "para", 1, None), ("Komisyon Toplamı", 16, "para", 1, None), ("Kalan Prim", 16, "para", 1, None)], S)
    for i in range(S):
        r = i + 2
        v = [None] * 4
        if i < 2:
            ad = ("Örnek Sigorta A", "Örnek Sigorta B")[i]
            d.yaz(ws, i + 1, 0, ad, "")
            m = [s for s in so if s[0][4] == ad]
            v = [len(m), sum(s[0][7] for s in m), sum(s[2][0] for s in m), sum(s[2][1] for s in m)]
        d.formul(ws, i + 1, 1, f'=IF($A{r}="","",COUNTIF(Poliçeler!$E$2:$E${N+1},$A{r}))', v[0], "adet")
        for c, k in ((2, "I"), (3, "K"), (4, "M")):
            d.formul(ws, i + 1, c, f'=IF($A{r}="","",SUMIFS(Poliçeler!${k}$2:${k}${N+1},Poliçeler!$E$2:$E${N+1},$A{r}))', v[c - 1], "para")
    d.ozet("Poliçe özeti", [
        BUGUN,
        ("Kaç gün kala listeye girsin", 30, None, "adet", "UYARIGUN", "Yenileme Listesi bu sayıya göre dolar."),
        ("Yenilenecek ya da süresi dolmuş", f"=COUNT(Poliçeler!$R$2:$R${N+1})", len(liste), "adet", None, "Yenileme Listesi'ndeki poliçe sayısı; liste ilk 100'ünü gösterir."),
        ("Prim toplamı", f"=SUM(Poliçeler!$I$2:$I${N+1})", sum(s[0][7] for s in so), "para", None, ""),
        ("Komisyon toplamı", f"=SUM(Poliçeler!$K$2:$K${N+1})", sum(s[2][0] for s in so), "para", None, "Oranları siz yazarsınız; örnekler uydurmadır."),
        ("Sigortalılardan kalan prim", f"=SUM(Poliçeler!$M$2:$M${N+1})", sum(s[2][1] for s in so), "para", None, ""),
    ])
    d.bitir([
        "Önce Şirket Özeti sayfasına çalıştığınız sigorta şirketlerini yazın. Poliçeler sayfasında şirketi listeden seçersiniz.",
        "Her poliçeyi bir satıra girin. Bitiş tarihini yazınca kalan gün ve durum kendiliğinden gelir.",
        "Yenileme Listesi, bitişine 30 gün kalan ve süresi dolmuş poliçeleri en yakın tarihten başlayarak sıralar. 30 sayısını Özet sayfasından değiştirin.",
        "Poliçeyi yenileyince eski satırda Yenilendi mi? sütununu Evet yapın ve yeni poliçeyi yeni satıra girin. Eski satır listeden düşer.",
        SIL,
        "DestekOfis'te denemek için: dosyayı açılış ekranından yükleyin. Program sigorta acentesini önerir; onaylayınca ekranlar poliçeye göre kurulur. Yüklemeden sonra yalnız Poliçeler sekmesini tutun; hesap sayfalarının sekmelerini silin, yoksa aynı bitiş tarihi iki kez hatırlatılır.",
    ])


def alacak():
    """Alacak ve ödeme sözü: dosya, tahsilat, aranacaklar, alacaklı özeti."""
    d = Dosya("alacak-ve-odeme-sozu-takip-sablonu.xlsx", "Alacak ve Ödeme Sözü Takip Şablonu")
    N, T, L, S = 500, 1500, 100, 40
    ds = [
        ("2026/101", "Burak Çelik", "0500 000 00 01", "Demir Yapı Market", "Örnek 1. İcra Dairesi", D(2026, 5, 12), "İlamsız", 45000, D(2026, 12, 22), 10000, "Ödeme planında"),
        ("2026/118", "Hakan Koç", "0500 000 00 02", "Demir Yapı Market", "Örnek 2. İcra Dairesi", D(2026, 7, 3), "Kambiyo", 82500, D(2026, 12, 27), 20000, "Açık"),
        ("2026/124", "Elif Aydın", "0500 000 00 03", "Kaya Mobilya", "Örnek 1. İcra Dairesi", D(2026, 8, 19), "İlamsız", 12750.75, D(2027, 1, 15), 5000, "Açık"),
        ("2026/130", "Okan Yıldız", "0500 000 00 04", "Kaya Mobilya", "Örnek 3. İcra Dairesi", D(2026, 9, 1), "Kira", 30000, D(2026, 11, 30), 30000, "Kapandı"),
        ("2026/141", "Derya Şahin", "0500 000 00 05", "Kaya Mobilya", "Örnek 3. İcra Dairesi", D(2026, 10, 14), "İlamlı", 64000, D(2026, 12, 30), 16000, "Açık"),
    ]
    tah = [
        (D(2026, 6, 25), "2026/101", 10000, "Havale / EFT"),
        (D(2026, 8, 24), "2026/101", 10000, "Nakit"),
        (D(2026, 9, 30), "2026/118", 22500, "Havale / EFT"),
        (D(2026, 11, 30), "2026/130", 30000, "Havale / EFT"),
        (D(2026, 12, 4), "2026/124", 2750.75, "Nakit"),
    ]
    ws = d.tablo("Dosyalar", [("Takip No", 13, "metin", 0, None), ("Borçlu", 24, "", 0, None), ("Borçlu Telefon", 17, "metin", 0, None), ("Alacaklı", 22, "", 0, None), ("İcra Dairesi", 22, "", 0, None), ("Takip Tarihi", 13, "tarih", 0, None), ("Takip Türü", 12, "", 0, ["İlamsız", "İlamlı", "Kambiyo", "Kira", "İpotek", "Rehin"]), ("Alacak Tutarı", 15, "para", 0, None), ("Tahsil Edilen", 15, "para", 1, None), ("Kalan Borç", 15, "para", 1, None), ("Ödeme Sözü Tarihi", 13, "tarih", 0, None), ("Söz Tutarı", 14, "para", 0, None), ("Söz Durumu", 12, "", 1, None), ("Durum", 18, "", 0, ["Açık", "Haciz aşamasında", "Ödeme planında", "Kapandı"]), ("Not", 28, "", 0, None), ("Liste Sırası", 11, "", 1, None)], N)
    ws.set_column(15, 15, None, None, {"hidden": True})
    so = []
    for i in range(N):
        r = i + 2
        v = [None] * 4
        if i < len(ds):
            x = ds[i]
            for c, y, t in ((0, x[0], "metin"), (1, x[1], ""), (2, x[2], "metin"), (3, x[3], ""), (4, x[4], ""), (5, x[5], "tarih"), (6, x[6], ""), (7, x[7], "para"), (10, x[8], "tarih"), (11, x[9], "para"), (13, x[10], "")):
                d.yaz(ws, i + 1, c, y, t)
            te = sum(q[2] for q in tah if q[1] == x[0])
            ka = yuvarla(x[7] - te)
            du = "Kapandı" if ka <= 0 else "Gecikti" if x[8] < GUN else "Bugün" if x[8] == GUN else "Bekliyor"
            v = [te, ka, du, seri(x[8]) + r / 100000 if du != "Kapandı" and (x[8] - GUN).days <= 7 else None]
            so.append((x, v))
        d.formul(ws, i + 1, 8, f'=IF($B{r}="","",SUMIFS(Tahsilatlar!$C$2:$C${T+1},Tahsilatlar!$B$2:$B${T+1},$A{r}))', v[0], "para")
        d.formul(ws, i + 1, 9, f'=IF($B{r}="","",ROUND(N(H{r})-I{r},2))', v[1], "para")
        d.formul(ws, i + 1, 12, f'=IF(OR($B{r}="",K{r}=""),"",IF(J{r}<=0,"Kapandı",IF(K{r}<BUGUN,"Gecikti",IF(K{r}=BUGUN,"Bugün","Bekliyor"))))', v[2], "")
        d.formul(ws, i + 1, 15, f'=IF(OR(M{r}="",M{r}="Kapandı"),"",IF(K{r}<=BUGUN+ARALIK,K{r}+ROW()/100000,""))', v[3], "")
    ws.conditional_format(1, 12, N, 12, {"type": "formula", "criteria": '=OR($M2="Gecikti",$M2="Bugün")', "format": d.wb.add_format({"font_color": "#9C2B12", "bold": True})})
    ws = d.tablo("Tahsilatlar", [("Tarih", 13, "tarih", 0, None), ("Takip No", 14, "metin", 0, f"=Dosyalar!$A$2:$A${N+1}"), ("Tutar", 15, "para", 0, None), ("Ödeme Yolu", 16, "", 0, YOL), ("Not", 34, "", 0, None)], T)
    for i, x in enumerate(tah):
        for c, t in enumerate(("tarih", "metin", "para", "")):
            d.yaz(ws, i + 1, c, x[c], t)
    liste = sorted((s for s in so if s[1][3]), key=lambda s: s[1][3])
    ws = d.tablo("Aranacaklar", [("Söz Tarihi", 13, "tarih", 1, None), ("Söz Durumu", 12, "", 1, None), ("Borçlu", 24, "", 1, None), ("Borçlu Telefon", 17, "", 1, None), ("Söz Tutarı", 15, "para", 1, None), ("Kalan Borç", 15, "para", 1, None), ("Takip No", 13, "", 1, None), ("Alacaklı", 22, "", 1, None)], L)
    R = f"Dosyalar!$P$2:$P${N+1}"
    for i in range(L):
        r = i + 2
        v = [None] * 8
        if i < len(liste):
            x, h = liste[i]
            v = [x[8], h[2], x[1], x[2], x[9], h[1], x[0], x[3]]
        for c, (k, t) in enumerate((("K", "tarih"), ("M", ""), ("B", ""), ("C", ""), ("L", "para"), ("J", "para"), ("A", ""), ("D", ""))):
            bos = '&""' if t == "" else ""
            d.formul(ws, i + 1, c, f'=IF(COUNT({R})<{i+1},"",INDEX(Dosyalar!${k}$2:${k}${N+1},MATCH(SMALL({R},{i+1}),{R},0)){bos})', v[c], t)
    ws = d.tablo("Alacaklı Özeti", [("Alacaklı", 26, "", 0, None), ("Dosya Sayısı", 11, "adet", 1, None), ("Alacak Toplamı", 16, "para", 1, None), ("Tahsil Edilen", 16, "para", 1, None), ("Kalan", 16, "para", 1, None)], S)
    for i in range(S):
        r = i + 2
        v = [None] * 4
        if i < 2:
            ad = ("Demir Yapı Market", "Kaya Mobilya")[i]
            d.yaz(ws, i + 1, 0, ad, "")
            m = [s for s in so if s[0][3] == ad]
            v = [len(m), sum(s[0][7] for s in m), sum(s[1][0] for s in m), yuvarla(sum(s[1][1] for s in m))]
        d.formul(ws, i + 1, 1, f'=IF($A{r}="","",COUNTIF(Dosyalar!$D$2:$D${N+1},$A{r}))', v[0], "adet")
        for c, k in ((2, "H"), (3, "I"), (4, "J")):
            d.formul(ws, i + 1, c, f'=IF($A{r}="","",SUMIFS(Dosyalar!${k}$2:${k}${N+1},Dosyalar!$D$2:$D${N+1},$A{r}))', v[c - 1], "para")
    d.ozet("Alacak özeti", [
        BUGUN,
        ("Kaç gün sonraki sözler listelensin", 7, None, "adet", "ARALIK", "Aranacaklar sayfası geciken, bugünkü ve bu kadar gün içindeki sözleri gösterir."),
        ("Alacak toplamı", f"=SUM(Dosyalar!$H$2:$H${N+1})", yuvarla(sum(s[0][7] for s in so)), "para", None, ""),
        ("Tahsil edilen", f"=SUM(Dosyalar!$I$2:$I${N+1})", yuvarla(sum(s[1][0] for s in so)), "para", None, ""),
        ("Kalan", f"=SUM(Dosyalar!$J$2:$J${N+1})", yuvarla(sum(s[1][1] for s in so)), "para", None, "Faiz, harç ve masraf hesaplanmaz; alacağa kendiniz eklersiniz."),
        ("Geciken söz", f'=COUNTIF(Dosyalar!$M$2:$M${N+1},"Gecikti")', sum(s[1][2] == "Gecikti" for s in so), "adet", None, "Söz günü geçmiş, borcu kapanmamış dosya."),
        ("Bugünkü söz", f'=COUNTIF(Dosyalar!$M$2:$M${N+1},"Bugün")', sum(s[1][2] == "Bugün" for s in so), "adet", None, ""),
        ("Dosyalar sayfasında olmayan takip no", f'=SUMPRODUCT((Tahsilatlar!$B$2:$B${T+1}<>"")*(COUNTIF(Dosyalar!$A$2:$A${N+1},Tahsilatlar!$B$2:$B${T+1})=0))', 0, "adet", None, "0 olmalı. Değilse bir tahsilatın takip numarası farklı yazılmış."),
    ])
    d.bitir([
        "Dosyalar sayfasında her takip için bir satır açın. Alacak Tutarı'na güncel alacağı yazın; şablon faiz, harç ve masraf hesaplamaz.",
        "Gelen her parayı Tahsilatlar sayfasına takip numarasıyla yazın. Tahsil Edilen ve Kalan Borç kendiliğinden güncellenir.",
        "Borçlu söz verince Ödeme Sözü Tarihi'ni ve Söz Tutarı'nı girin. Yeni söz alınca eski tarihin üstüne yazın.",
        "Aranacaklar sayfası geciken, bugünkü ve 7 gün içindeki sözleri tarih sırasıyla dizer; güne bu sayfadan başlayın.",
        "Alacaklı Özeti sayfasına müvekkil ya da alacaklı adlarını yazın; dosya sayısı, tahsilat ve kalan gelir.",
        SIL,
        "DestekOfis'te denemek için: dosyayı açılış ekranından yükleyin. Program hukuk ve icra sektörünü önerir; onaylayınca ekranlar dosyalarınıza göre kurulur. Yüklemeden sonra yalnız Dosyalar sekmesini tutabilirsiniz.",
    ])


if __name__ == "__main__":
    os.makedirs(HEDEF, exist_ok=True)
    for f in (cari, taksit, servis, kira, police, alacak):
        f()
        print(f.__name__, "tamam")
