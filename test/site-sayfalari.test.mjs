// Tanıtım sitesinin arama motoru düzeni: başlık, açıklama, canonical, yapısal veri, site haritası, iç bağlantılar.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const SITE = "https://destekofis.net/";
const oku = ad => readFileSync(path.join(WEB, ad), "utf8");
const sayfalar = ["", "sablonlar", "rehber"].flatMap(klasor =>
  readdirSync(path.join(WEB, klasor)).filter(ad => ad.endsWith(".html") && ad !== "admin.html").map(ad => (klasor ? `${klasor}/` : "") + ad));
const adres = dosya => SITE + (dosya === "index.html" ? "" : dosya.replace(/\.html$/, ""));
const harita = [...oku("sitemap.xml").matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
const bir = (html, desen, ad) => {
  const hepsi = [...html.matchAll(desen)];
  assert.equal(hepsi.length, 1, `${ad}: ${hepsi.length} kez`);
  return hepsi[0][1];
};
const dosyaVar = yol => [yol, `${yol}.html`].some(ad => existsSync(path.join(WEB, ad)) && path.extname(ad));

describe("site sayfaları", () => {
  it("sayfa bulundu", () => assert.ok(sayfalar.length >= 23, String(sayfalar.length)));

  for (const dosya of sayfalar) it(dosya, () => {
    const html = oku(dosya);
    const baslik = bir(html, /<title>([^<]+)<\/title>/g, "title");
    const aciklama = bir(html, /<meta name="description" content="([^"]+)">/g, "description");
    assert.ok(baslik.length <= 75, `başlık ${baslik.length}`);
    assert.ok(aciklama.length >= 70 && aciklama.length <= 170, `açıklama ${aciklama.length}`);
    assert.equal(bir(html, /<link rel="canonical" href="([^"]+)">/g, "canonical"), adres(dosya));
    bir(html, /<h1[^>]*>([\s\S]*?)<\/h1>/g, "h1");
    assert.ok(harita.includes(adres(dosya)), "site haritasında yok");
    assert.doesNotMatch(html, /name="robots"[^>]*noindex/);
    for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
      const veri = JSON.parse(m[1]);
      assert.equal(veri["@context"], "https://schema.org");
      // Fiyat, puan ve yorum yapısal veriye yazılmaz (fiyat açıklanmıyor, yorum toplanmıyor).
      assert.doesNotMatch(m[1], /"(offers|price|aggregateRating|review)"/);
    }
    const kimlikler = [...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
    assert.equal(new Set(kimlikler).size, kimlikler.length, "aynı id iki kez");
    for (const [, hedef] of html.matchAll(/\s(?:href|src)="([^"]*)"/g)) {
      if (/^(https?:|tel:|mailto:)/.test(hedef)) continue;
      const [yol, capa] = hedef.split("#");
      const hedefDosya = yol === "" ? dosya : yol === "/" ? "index.html" : yol.startsWith("/") ? yol.slice(1) : path.posix.join(path.posix.dirname(dosya), yol);
      assert.ok(dosyaVar(hedefDosya), `kırık bağlantı: ${hedef}`);
      if (capa) assert.ok(oku(existsSync(path.join(WEB, hedefDosya)) ? hedefDosya : `${hedefDosya}.html`).includes(`id="${capa}"`), `olmayan çapa: ${hedef}`);
    }
  });

  it("başlık ve açıklamalar birbirinden farklı", () => {
    for (const desen of [/<title>([^<]+)/, /name="description" content="([^"]+)/]) {
      const hepsi = sayfalar.map(ad => oku(ad).match(desen)[1]);
      assert.equal(new Set(hepsi).size, hepsi.length);
    }
  });

  it("site haritasındaki her adres bir dosyadır; yönetim ve API yoktur", () => {
    assert.equal(new Set(harita).size, harita.length);
    for (const url of harita) {
      assert.ok(url.startsWith(SITE), url);
      assert.doesNotMatch(url, /\/(admin|api)/);
      assert.ok(url === SITE || dosyaVar(url.slice(SITE.length)), url);
    }
  });

  it("robots.txt: API kapalı, site haritası yazılı; /admin noindex başlığıyla kapalı kalır", () => {
    const robots = oku("robots.txt");
    assert.match(robots, /^Disallow: \/api\/$/m);
    assert.match(robots, /^Sitemap: https:\/\/destekofis\.net\/sitemap\.xml$/m);
    // /admin robots.txt'ye yazılmaz: yazılırsa arama motoru noindex başlığını okuyamaz.
    assert.doesNotMatch(robots, /admin/);
    const kural = JSON.parse(oku("vercel.json")).headers.find(h => h.source === "/admin");
    assert.ok(kural.headers.some(h => h.key === "X-Robots-Tag" && /noindex/.test(h.value)));
  });

  it("şablon dosyaları gerçek .xlsx", () => {
    const dosyalar = readdirSync(path.join(WEB, "indir")).filter(ad => ad.endsWith(".xlsx"));
    assert.equal(dosyalar.length, 6);
    for (const ad of dosyalar) assert.equal(readFileSync(path.join(WEB, "indir", ad)).subarray(0, 2).toString(), "PK");
  });

  // Çalışma sayfaları programa doğrudan yüklenirse tedarikçi bakiyesi ters döner, peşinat taksitlere bölünür. Bu dört dosya
  // "Programa Aktar" sayfasıyla yüklenir; sayfa metni de o sayfayı söyler.
  it("para taşıyan şablonlarda Programa Aktar sayfası var ve metin onu gösteriyor", () => {
    const calismaKitabi = ad => {
      const b = readFileSync(path.join(WEB, "indir", ad));
      for (let i = b.indexOf("PK\x01\x02", 0, "latin1"); i >= 0; i = b.indexOf("PK\x01\x02", i + 4, "latin1")) {
        const [boy, adBoyu, yer] = [b.readUInt32LE(i + 20), b.readUInt16LE(i + 28), b.readUInt32LE(i + 42)];
        if (b.toString("utf8", i + 46, i + 46 + adBoyu) !== "xl/workbook.xml") continue;
        const bas = yer + 30 + b.readUInt16LE(yer + 26) + b.readUInt16LE(yer + 28);
        const veri = b.subarray(bas, bas + boy);
        return (b.readUInt16LE(i + 10) ? inflateRawSync(veri) : veri).toString("utf8");
      }
      return "";
    };
    for (const ad of ["cari-takip", "taksit-takip", "okul-servisi-ucret-takip", "kira-takip"]) {
      assert.match(calismaKitabi(`${ad}-sablonu.xlsx`), /name="Programa Aktar"/, ad);
      assert.match(oku(`sablonlar/${ad}.html`), /<b>Programa Aktar<\/b> sayfasını seçin/, ad);
    }
  });
});
