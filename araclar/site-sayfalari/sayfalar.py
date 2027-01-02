"""Sektör, şablon ve rehber sayfalarını, sitemap.xml'i üretir.

Kullanım: python3 sayfalar.py   (gereken kitaplık: openpyxl; önce sablonlar.py çalışmış olmalı)
Metinler icerik.py'dedir. Üretilen HTML elle düzenlenmez; metni değiştirip bu dosyayı yeniden çalıştırın.
"""
import datetime as dt
import html
import json
import os

import openpyxl

from icerik import OZELLIK, REHBER, SABLON, SEKTOR

WEB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "web")
SITE = "https://destekofis.net"
TARIH = "2026-12-27"  # içerik değişince güncellenir (sitemap lastmod ve yazı tarihi)
AY = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"]
# Sonradan eklenen ya da metni değişen sayfalar; öbürleri TARIH'i kullanır.
DEGISEN = {"": "2027-01-02", "rehber": "2027-01-02", "okul-servisi-programi": "2027-01-02", "sigorta-acente-programi": "2027-01-02",
           **{yol: o["tarih"] for yol, o in OZELLIK.items()}, **{"rehber/" + ad: r["tarih"] for ad, r in REHBER.items() if "tarih" in r}}


def tarih_yazi(t):
    return f"{int(t[8:])} {AY[int(t[5:7]) - 1]} {t[:4]}"


def e(metin, quote=True):
    metin = html.escape(metin, quote=False)
    return metin.replace('"', "&quot;") if quote else metin


UST = """<!doctype html>
<html lang="tr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{baslik} | Destek Ofis</title>
  <meta name="description" content="{aciklama}">
  <link rel="canonical" href="{url}">
  <meta property="og:type" content="{ogtur}">
  <meta property="og:locale" content="tr_TR">
  <meta property="og:site_name" content="Destek Ofis">
  <meta property="og:title" content="{baslik}">
  <meta property="og:description" content="{aciklama}">
  <meta property="og:url" content="{url}">
  <meta property="og:image" content="https://destekofis.net/assets/og.png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="theme-color" content="#1f7a57">
  <link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&amp;display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/assets/style.css">
  <script type="application/ld+json">{ld}</script>
</head>
<body>
  <div class="bg-glow" aria-hidden="true"></div>

  <header class="nav" id="top">
    <div class="container nav-inner">
      <a href="/" class="brand" aria-label="Destek Ofis ana sayfa">
        <img src="/assets/favicon.svg" alt="" width="32" height="32">
        <span>Destek Ofis</span>
      </a>
      <nav class="nav-links" id="navLinks" aria-label="Ana menü">
        <a href="/#ozellikler">Özellikler</a>
        <a href="/whatsapp-toplu-ekstre-gonderme">WhatsApp Ekstre</a>
        <a href="/#sektorler">Sektörler</a>
        <a href="/sablonlar">Excel şablonları</a>
        <a href="/rehber">Rehber</a>
        <a href="/#demo">Demo</a>
        <a href="/#sss">SSS</a>
        <a href="/#iletisim">İletişim</a>
      </nav>
      <div class="nav-actions">
        <button class="icon-btn" id="themeToggle" aria-label="Tema değiştir" title="Tema değiştir">
          <svg class="i-sun" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>
          <svg class="i-moon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>
        </button>
        <a href="/#indir" class="btn btn-primary btn-sm">Demoyu indir</a>
        <button class="icon-btn menu-btn" id="menuBtn" aria-label="Menüyü aç" aria-expanded="false" aria-controls="navLinks">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
        </button>
      </div>
    </div>
  </header>

"""
ALT = """
  <footer class="footer">
    <div class="container footer-inner">
      <a href="/" class="brand"><img src="/assets/favicon.svg" alt="" width="26" height="26"><span>Destek Ofis</span></a>
      <p>© <span id="year">2026</span> Destek Ofis. Tüm hakları saklıdır.<br><span class="footer-support">Teknik Destek ve Satın Alımlar İçin: <a href="tel:+905367715055">0536 771 50 55</a></span><br><span class="footer-legal">Destek Ofis, UĞUR ÇETİN şahıs işletmesidir · Kumköprü Mah. Halıköy Sk. No:4/9 42290 Karatay / Konya / Türkiye</span></p>
      <nav aria-label="Alt menü"><a href="/whatsapp-toplu-ekstre-gonderme">WhatsApp'tan toplu ekstre</a><a href="/sablonlar">Excel şablonları</a><a href="/rehber">Rehber</a><a href="/#demo">Demo</a><a href="/#iletisim">İletişim</a><a href="/kvkk">KVKK Aydınlatma Metni</a><a href="/gizlilik">Gizlilik Politikası</a><a href="/veri-silme">Veri Silme</a></nav>
    </div>
  </footer>

  <script src="/assets/main.js"></script>
</body>
</html>
"""
SAYFALAR = []


def kaydet(yol, baslik, aciklama, kirinti, govde, ek_ld=None):
    url = f"{SITE}/{yol}"
    izler = [("Ana sayfa", "")] + kirinti
    ld = [{"@type": "BreadcrumbList", "itemListElement": [{"@type": "ListItem", "position": i, "name": ad, "item": f"{SITE}/{y}"} for i, (ad, y) in enumerate(izler, 1)]}]
    if ek_ld:
        ld.append({**ek_ld, "url": url})
    ld = json.dumps({"@context": "https://schema.org", "@graph": ld}, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    gez = " <i>/</i> ".join(f'<a href="/{y}">{e(ad)}</a>' if i < len(izler) - 1 else f'<span aria-current="page">{e(ad)}</span>' for i, (ad, y) in enumerate(izler))
    ust = UST.format(baslik=e(baslik), aciklama=e(aciklama), url=url, ld=ld, ogtur="article" if yol.startswith("rehber/") else "website")
    dosya = os.path.join(WEB, yol + ".html")
    os.makedirs(os.path.dirname(dosya), exist_ok=True)
    with open(dosya, "w", encoding="utf-8", newline="\n") as f:
        f.write(ust + govde.replace("{gez}", f'<nav class="kirinti" aria-label="Sayfa yolu">{gez}</nav>') + ALT)
    SAYFALAR.append(yol)


def tablo(baslar, satirlar, aciklama=""):
    sayi = [all(not r[i] or r[i].replace(".", "").replace(",", "").replace("-", "").replace("−", "").isdigit() and not (r[i].count(".") == 2 and len(r[i]) == 10) for r in satirlar) for i in range(len(baslar))]
    s = lambda i: ' class="say"' if sayi[i] else ""
    t = "".join(f'<th scope="col"{s(i)}>{e(b)}</th>' for i, b in enumerate(baslar))
    g = "\n".join("            <tr>" + "".join(f"<td{s(i)}>{e(h)}</td>" for i, h in enumerate(r)) + "</tr>" for r in satirlar)
    alt = f'\n        <p class="tablo-not">{aciklama}</p>' if aciklama else ""
    return f"""        <div class="table-wrap" tabindex="0"><table class="ornek">
          <thead><tr>{t}</tr></thead>
          <tbody>
{g}
          </tbody>
        </table></div>{alt}"""


def kart(href, ad, metin, etiket):
    return f'          <a class="card sector bag" href="{href}"><small>{e(etiket)}</small><h3>{e(ad)}</h3><p>{e(metin)}</p></a>'


def deneme(baslik):
    return f"""    <section class="section ic-son">
      <div class="container">
        <div class="download">
          <div>
            <p class="eyebrow light">30 gün ücretsiz</p>
            <h2>{baslik}</h2>
            <p>Deneme bütün özellikleriyle çalışır; kredi kartı ve üyelik istemez. 64 bit Windows 10 ya da 11 yeter.</p>
          </div>
          <div class="download-actions">
            <a href="/#indir" class="btn btn-white btn-lg">Demoyu indir</a>
            <a href="tel:+905367715055" class="btn btn-outline-white btn-lg">0536 771 50 55</a>
          </div>
        </div>
      </div>
    </section>
"""


WA_ORNEK = """<figure class="wa-gorsel">
          <div class="wa-mock" role="img" aria-label="Örnek ileti: firmanızdan giden WhatsApp mesajında müşterinin PDF ekstresi ekli, altında dönem ve bakiye yazıyor; yanda gönderilen kişilerin durumu">
            <div class="wa-ileti">
              <div class="wa-dosya"><i>PDF</i><span><b>Ahmet Yılmaz Ekstre.pdf</b><small>1 sayfa</small></span></div>
              <p>Sayın Ahmet Yılmaz, Örnek Ticaret Ltd. Şti. firmasındaki cari hesabınızın 01.12.2026 – 31.12.2026 dönemine ait ekstresi ektedir. Dönem sonu bakiyesi: 1.250,00 TL (borç). İyi günler dileriz.</p>
              <small>09.12 <em>✓✓</em></small>
            </div>
            <div class="wa-liste">
              <div class="wa-ust"><b>Gönderimler</b><span>Geçen Ay · 4 kişi</span></div>
              <div><span>Ahmet Yılmaz</span><i class="wa-ok">Okundu</i></div>
              <div><span>Ayşe Demir</span><i class="wa-ok">Teslim Edildi</i></div>
              <div><span>Kaya Mobilya</span><i class="wa-ok">Teslim Edildi</i></div>
              <div><span>Burak Çelik</span><i class="wa-bilgi">Gönderildi</i></div>
            </div>
          </div>
          <figcaption>Temsili görünüm; kişiler, firma ve tutarlar uydurmadır.</figcaption>
        </figure>"""


def ozellikler():
    for yol, o in OZELLIK.items():
        rh, sk = REHBER[o["rehber"]], SEKTOR[o["sektor"]]
        kartlar = lambda liste: "\n".join(f'          <article class="card"><h3>{e(b)}</h3><p>{m}</p></article>' for b, m in liste)
        adimlar = "\n".join(f'          <article class="card step"><span class="step-no">{i:02d}</span><h3>{e(b)}</h3><p>{m}</p></article>' for i, (b, m) in enumerate(o["adimlar"], 1))
        sss = "\n".join(f"          <details>\n            <summary>{e(q)}</summary>\n            <p>{a}</p>\n          </details>" for q, a in o["sss"])
        kaydet(yol, o["baslik"], o["aciklama"], [(o["kisa"], yol)], f"""  <main>
    <section class="ic-hero">
      <div class="container wa-grid">
        <div>
          {{gez}}
          <h1>{e(o["h1"])}</h1>
          <p class="lead">{o["giris"]}</p>
          <div class="cta-row">
            <a href="/#indir" class="btn btn-primary btn-lg">Ücretsiz demoyu indir</a>
            <a href="/#iletisim" class="btn btn-ghost btn-lg">Bize ulaşın</a>
          </div>
        </div>
        {WA_ORNEK}
      </div>
    </section>

    <section class="section ic-bolum">
      <div class="container">
        <div class="section-head"><h2>{e(o["adimlar_baslik"])}</h2></div>
        <div class="steps dort">
{adimlar}
        </div>
      </div>
    </section>

    <section class="section ic-bolum">
      <div class="container">
        <div class="section-head"><h2>{e(o["isler_baslik"])}</h2></div>
        <div class="sectors isler">
{kartlar(o["isler"])}
        </div>
      </div>
    </section>

    <section class="section ic-bolum">
      <div class="container">
        <div class="section-head"><h2>{e(o["yol_baslik"])}</h2></div>
{tablo(*o["yol"]).replace('class="ornek"', 'class="ornek sarili"')}
      </div>
    </section>

    <section class="section trust ic-bolum">
      <div class="container trust-inner">
        <div class="trust-copy"><h2>{e(o["ek_baslik"])}</h2></div>
        <p class="sub ek-metin">{o["ek"]}</p>
      </div>
    </section>

    <section class="section ic-bolum">
      <div class="container narrow">
        <div class="section-head"><h2>Sık sorulanlar</h2></div>
        <div class="faq">
{sss}
        </div>
      </div>
    </section>

    <section class="section ic-bolum">
      <div class="container">
        <div class="sectors iki">
{kart("/rehber/" + o["rehber"], rh["h1"], rh["ozet"], "Rehber")}
{kart("/" + o["sektor"], sk["h1"], sk["aciklama"], "Program")}
        </div>
      </div>
    </section>

{deneme("Kendi carilerinizle deneyin")}  </main>
""")


def sektorler():
    for yol, s in SEKTOR.items():
        sb, rh = SABLON[s["sablon"]], REHBER[s["rehber"]]
        isler = "\n".join(f'          <article class="card"><h3>{e(b)}</h3><p>{m}</p></article>' for b, m in s["isler"])
        sss = "\n".join(f"          <details>\n            <summary>{e(q)}</summary>\n            <p>{a}</p>\n          </details>" for q, a in s["sss"])
        obur = "\n".join(f'          <li><a href="/{y}">{e(o["baslik"])}</a></li>' for y, o in SEKTOR.items() if y != yol)
        kaydet(yol, s["baslik"], s["aciklama"], [(s["kisa"], yol)], f"""  <main>
    <section class="ic-hero">
      <div class="container">
        {{gez}}
        <h1>{e(s["h1"])}</h1>
        <p class="lead">{s["giris"]}</p>
        <div class="cta-row">
          <a href="/#indir" class="btn btn-primary btn-lg">Ücretsiz demoyu indir</a>
          <a href="/sablonlar/{s["sablon"]}" class="btn btn-ghost btn-lg">Excel şablonunu al</a>
        </div>
      </div>
    </section>

    <section class="section ic-bolum">
      <div class="container">
        <div class="section-head">
          <h2>Tablonuz neyse ekranınız o</h2>
          <p class="sub">Hazır kalıba uymanız gerekmez. Aşağıdaki gibi bir listeyi yüklediğinizde program sütunları tanır, sektörünüzü önerir; siz onaylayınca kurulur.</p>
        </div>
{tablo(*s["tablo"], "Örnek liste; kişiler, firmalar ve tutarlar uydurmadır.")}
      </div>
    </section>

    <section class="section ic-bolum">
      <div class="container">
        <div class="section-head"><h2>{e(s["isler_baslik"])}</h2></div>
        <div class="sectors isler">
{isler}
        </div>
      </div>
    </section>

    <section class="section trust ic-bolum">
      <div class="container trust-inner">
        <div class="trust-copy"><h2>{e(s["ek_baslik"])}</h2></div>
        <p class="sub ek-metin">{s["ek"]}</p>
      </div>
    </section>

    <section class="section ic-bolum">
      <div class="container narrow">
        <div class="section-head"><h2>Sık sorulanlar</h2></div>
        <div class="faq">
{sss}
        </div>
      </div>
    </section>

    <section class="section ic-bolum">
      <div class="container">
        <div class="section-head"><h2>Programdan önce Excel'le başlayın</h2></div>
        <div class="sectors iki">
{kart("/sablonlar/" + s["sablon"], sb["h1"], sb["giris"], "Ücretsiz şablon")}
{kart("/rehber/" + s["rehber"], rh["h1"], rh["ozet"], "Rehber")}
        </div>
        <ul class="obur" aria-label="Öbür sektörler">
{obur}
        </ul>
      </div>
    </section>

{deneme("Kendi listenizle deneyin")}  </main>
""")


def bicim(v):
    if v is None:
        return ""
    if isinstance(v, dt.datetime):
        return v.strftime("%d.%m.%Y")
    if isinstance(v, (int, float)):
        t = f"{v:,.2f}" if v != int(v) else f"{int(v):,}"
        return t.replace(",", "_").replace(".", ",").replace("_", ".")
    return str(v)


def onizleme(dosya, sayfa, kolonlar):
    ws = openpyxl.load_workbook(os.path.join(WEB, "indir", dosya), data_only=True)[sayfa]
    bas = [c.value for c in ws[1]]
    yer = [bas.index(k) for k in kolonlar]
    satir = [[bicim(r[i]) for i in yer] for r in ws.iter_rows(min_row=2, max_row=7, values_only=True) if r[0]]
    # Boş kalan hücre: metin sütununda da sayı sütununda da boş görünür.
    return tablo(kolonlar, satir, f"<b>{e(sayfa)}</b> sayfasından; örnek kayıtların 27 Aralık 2026 günkü hâli.")


def sablonlar():
    for ad, s in SABLON.items():
        yol = "sablonlar/" + ad
        sk, rh = SEKTOR[s["sektor"]], REHBER[s["rehber"]]
        boy = round(os.path.getsize(os.path.join(WEB, "indir", s["dosya"])) / 1024)
        icinde = "\n".join(f"          <li><b>{e(b)}</b><span>{e(m)}</span></li>" for b, m in s["sayfalar"])
        adim = "\n".join(f"          <li>{e(a)}</li>" for a in s["adimlar"])
        kaydet(yol, s["baslik"], s["aciklama"], [("Excel şablonları", "sablonlar"), (s["kisa"], yol)], f"""  <main>
    <section class="ic-hero">
      <div class="container">
        {{gez}}
        <h1>{e(s["h1"])}</h1>
        <p class="lead">{e(s["giris"])}</p>
        <div class="cta-row">
          <a href="/indir/{s["dosya"]}" class="btn btn-primary btn-lg" download>Şablonu indir (.xlsx)</a>
        </div>
        <p class="indir-not">Ücretsiz, {boy} KB. Üyelik ve e-posta istemez, makro içermez.</p>
      </div>
    </section>

    <section class="section ic-bolum">
      <div class="container">
        <div class="section-head"><h2>Dosyadan bir bakış</h2></div>
{chr(10).join(onizleme(s["dosya"], *o) for o in s["onizle"])}
      </div>
    </section>

    <section class="section trust ic-bolum">
      <div class="container trust-inner">
        <div class="trust-copy">
          <h2>İçinde ne var?</h2>
          <p class="sub">Açık yeşil hücreler hesaplanır, onlara yazmayın. Beyaz ve sarı hücreler sizindir.</p>
        </div>
        <ul class="trust-list">
{icinde}
        </ul>
      </div>
    </section>

    <section class="section ic-bolum">
      <div class="container narrow yazi">
        <h2>Nasıl kullanılır?</h2>
        <ol>
{adim}
        </ol>
        <p>Dosyadaki örnek kayıtlar uydurmadır. Başlamadan önce beyaz hücrelerdeki örnekleri silin, yeşil hücrelere dokunmayın.</p>
        <h2>Nereye kadar yeter?</h2>
        <p>{e(s["sinir"])}</p>
        <h2>Aynı dosyayla programa geçin</h2>
        <p>{s["yukle"]} Verinizi yeniden yazmazsınız, Excel dosyanız da değişmez.</p>
      </div>
    </section>

    <section class="section ic-bolum">
      <div class="container">
        <div class="sectors iki">
{kart("/rehber/" + s["rehber"], rh["h1"], rh["ozet"], "Rehber")}
{kart("/" + s["sektor"], sk["h1"], sk["aciklama"], "Program")}
        </div>
      </div>
    </section>

{deneme("Excel yetmediğinde Destek Ofis")}  </main>
""")
    kartlar = "\n".join(kart("/sablonlar/" + a, s["h1"], s["giris"], ".xlsx") for a, s in SABLON.items())
    kaydet("sablonlar", "Ücretsiz Excel Şablonları: Cari, Taksit, Kira, Servis", "Cari takip, taksit, kira, poliçe, okul servisi ve ödeme sözü için formülleri hazır ücretsiz Excel şablonları. Üyelik yok, makro yok.", [("Excel şablonları", "sablonlar")], f"""  <main>
    <section class="ic-hero">
      <div class="container">
        {{gez}}
        <h1>Ücretsiz Excel şablonları</h1>
        <p class="lead">Altı hazır dosya, formülleri içinde. İndirin, örnekleri silin, kendi kayıtlarınızı yazın. Üyelik ve e-posta istemez.</p>
      </div>
    </section>
    <section class="section ic-bolum">
      <div class="container">
        <div class="sectors">
{kartlar}
        </div>
      </div>
    </section>

{deneme("Şablonu dolduran Destek Ofis'e de geçer")}  </main>
""")


def rehberler():
    for ad, r in REHBER.items():
        yol = "rehber/" + ad
        tarih = DEGISEN.get(yol, TARIH)
        p = []
        for b in r["govde"]:
            k = b[0]
            if k == "h":
                p.append(f"        <h2>{e(b[1])}</h2>")
            elif k == "p":
                p.append(f"        <p>{b[1]}</p>")
            elif k == "k":
                p.append(f'        <div class="box"><p>{b[1]}</p></div>')
            elif k == "f":
                p.append(f'        <figure class="formul"><pre><code>{e(b[1], quote=False)}</code></pre><figcaption>{e(b[2], quote=False)}</figcaption></figure>')
            elif k in "ls":
                t = "ul" if k == "l" else "ol"
                p.append(f"        <{t}>\n" + "\n".join(f"          <li>{x}</li>" for x in b[1]) + f"\n        </{t}>")
            elif k == "t":
                p.append(tablo(*b[1]))
        sb, sk = SABLON[r["sablon"]], SEKTOR[r["sektor"]]
        kurum = {"@type": "Organization", "name": "Destek Ofis", "url": SITE + "/"}
        kaydet(yol, r["baslik"], r["aciklama"], [("Rehber", "rehber"), (r["kisa"], yol)], f"""  <main>
    <article class="ic-hero">
      <div class="container narrow yazi">
        {{gez}}
        <h1>{e(r["h1"])}</h1>
        <p class="tarih">Destek Ofis · <time datetime="{tarih}">{tarih_yazi(tarih)}</time></p>
        <div class="box"><p><b>Kısaca:</b> {e(r["ozet"])}</p></div>
{chr(10).join(p)}
        <p class="tablo-not">{"Formüller Türkçe Excel içindir. İngilizce Excel'de işlev adları ve ayırıcı (; yerine ,) farklıdır. " if any(b[0] == "f" for b in r["govde"]) else ""}Örnek ad ve tutarlar uydurmadır.</p>
      </div>
    </article>
    <section class="section ic-bolum">
      <div class="container">
        <div class="sectors iki">
{kart("/sablonlar/" + r["sablon"], sb["h1"], ("Bu yazıdaki hesabın hazır hâli. " if any(b[0] == "f" for b in r["govde"]) else "") + sb["giris"], "Ücretsiz şablon")}
{kart("/" + r["sektor"], sk["h1"], sk["aciklama"], "Program")}
        </div>
      </div>
    </section>
  </main>
""", {"@type": "Article", "headline": r["h1"], "description": r["aciklama"], "inLanguage": "tr", "datePublished": tarih, "dateModified": tarih, "image": SITE + "/assets/og.png", "author": kurum, "publisher": kurum})
    kartlar = "\n".join(kart("/rehber/" + a, r["h1"], r["ozet"], "Rehber") for a, r in REHBER.items())
    kaydet("rehber", "Rehber: Excel'de Cari, Taksit ve Kira Takibi", "Excel'de cari hesap, taksit, kira, servis ücreti ve geciken alacak takibi. Formülleri tek tek açıklanmış, örnekli Türkçe anlatımlar.", [("Rehber", "rehber")], f"""  <main>
    <section class="ic-hero">
      <div class="container">
        {{gez}}
        <h1>Rehber</h1>
        <p class="lead">Alacak ve ödeme takibini Excel'de doğru kurmak için kısa, örnekli anlatımlar. Her yazının hazır şablonu da var.</p>
      </div>
    </section>
    <section class="section ic-bolum">
      <div class="container">
        <div class="sectors">
{kartlar}
        </div>
      </div>
    </section>
  </main>
""")


if __name__ == "__main__":
    ozellikler()
    sektorler()
    sablonlar()
    rehberler()
    url = [(s, DEGISEN.get(s, TARIH)) for s in [""] + SAYFALAR] + [("indir/DestekOfis-Kullanim-Kilavuzu.pdf", None), ("kvkk", None), ("gizlilik", None), ("veri-silme", None)]
    with open(os.path.join(WEB, "sitemap.xml"), "w", encoding="utf-8", newline="\n") as f:
        f.write('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n')
        for y, t in url:
            f.write(f"  <url><loc>{SITE}/{y}</loc>" + (f"<lastmod>{t}</lastmod>" if t else "") + "</url>\n")
        f.write("</urlset>\n")
    print(len(SAYFALAR), "sayfa")
