/* Destek Ofis — Operatör Merkezi.
 * Lisansları ve programı kullanan ofisleri yönetir. Sunucu: POST /api/operator { action, args }.
 * Oturum HttpOnly çerezdedir; bu sayfa hiçbir gizli bilgi saklamaz. Ekrandaki her metin kaçışlanarak basılır. */
(() => {
  "use strict";

  // Gösterim kuralları ayrı dosyada (assets/admin-kurallar.js; birim testi test/operator-kurallar.test.mjs).
  const { hasLicense, edocTotals, EVENT_LIMIT, addMonthsYmd, splitInstallations, overviewCounts, splitAttention, groupEvents, overviewEvents, limitReached } = globalThis.OperatorKurallari;
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const TZ = "Europe/Istanbul";
  const DAY = 86_400_000;
  // Müşteriye giden lisans mesajındaki numara: teknik destek ve satın alımlar hattı.
  const SUPPORT_PHONE = "0536 771 50 55";

  const state = {
    session: null,
    filters: { kullananlar: "all", lisanslar: "all", hareketler: "all" },
    edoc: { env: "live", month: "" }, // e-Belge Kullanımı: ortam (varsayılan Canlı) ve ay ("" = Tüm Aylar)
    search: { kullananlar: "", lisanslar: "" },
    infra: null, // Altyapı limitleri: { at, data } — 10 dakika önbellek (her sayfa açılışında sunucuya gidilmez)
  };

  // ---------- Biçimlendirme ----------
  const dateFormat = new Intl.DateTimeFormat("tr-TR", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" });
  const dateTimeFormat = new Intl.DateTimeFormat("tr-TR", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const fmtDate = iso => (iso ? dateFormat.format(new Date(iso)) : "—");
  const fmtDateTime = iso => (iso ? dateTimeFormat.format(new Date(iso)) : "—");
  const fmtInt = value => new Intl.NumberFormat("tr-TR").format(Math.round(Number(value) || 0));
  const fmtPct = value => new Intl.NumberFormat("tr-TR", { maximumFractionDigits: Number(value) < 1 ? 2 : 1 }).format(Number(value) || 0);
  // Cloudflare kotaları ondalık birimle (1 GB = 10^9 bayt) faturalanır; R2 ölçüsü bu birimle gösterilir.
  function fmtBytesDecimal(value) {
    const n = Number(value) || 0;
    if (n >= 1e9) return `${new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 2 }).format(n / 1e9)} GB`;
    if (n >= 1e6) return `${new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 1 }).format(n / 1e6)} MB`;
    if (n >= 1e3) return `${new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 0 }).format(n / 1e3)} KB`;
    return `${fmtInt(n)} B`;
  }
  function fmtBytes(value) {
    const n = Number(value) || 0;
    if (n >= 1073741824) return `${new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 2 }).format(n / 1073741824)} GB`;
    if (n >= 1048576) return `${new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 1 }).format(n / 1048576)} MB`;
    if (n >= 1024) return `${new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 0 }).format(n / 1024)} KB`;
    return `${fmtInt(n)} B`;
  }
  const INFRA_METRIC = { "vercel.requests": "Vercel fonksiyon çağrısı", "vercel.transfer": "Vercel veri aktarımı", "supabase.db": "Supabase veritabanı boyutu", "supabase.egress": "Supabase egress" };
  const INFRA_LEVEL_TEXT = { ok: "Normal", warn: "%70'i aştı", bad: "%90'ı aştı" };
  const INFRA_RANK = { ok: 0, warn: 1, bad: 2 };
  function ago(iso) {
    if (!iso) return "henüz bağlanmadı";
    const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
    if (minutes < 2) return "az önce";
    if (minutes < 60) return `${minutes} dakika önce`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours} saat önce`;
    const days = Math.round(hours / 24);
    if (days < 31) return `${days} gün önce`;
    return fmtDate(iso);
  }
  const installCode = machine => String(machine || "").toUpperCase().match(/.{4}/g)?.join("-") || "—";
  const normalizeCode = value => {
    const clean = String(value || "").replace(/[\s-]/g, "").toLowerCase();
    return /^[0-9a-f]{32}$/.test(clean) ? clean : null;
  };
  const telHref = phone => {
    const digits = String(phone).replace(/[^\d+]/g, "");
    return digits.startsWith("0") ? `+9${digits}` : digits;
  };
  // Tarih seçicideki gün İstanbul'da günün sonuna kadar geçerlidir (Türkiye yıl boyu UTC+3).
  const endOfDay = ymd => new Date(`${ymd}T23:59:59+03:00`).toISOString();
  const ymdOf = date => new Date(date.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
  const addDays = (base, days) => new Date(base.getTime() + days * DAY);
  const lower = value => String(value || "").toLocaleLowerCase("tr-TR");
  // Ofisin yazdığı e-posta sade bir adresse bağlantı olur; ek alıcı ya da ileti metni taşıyan (?, &, virgül, %) değer düz yazı kalır.
  const mailHtml = email => (/^[^\s@,;?&%<>"]+@[^\s@,;?&%<>"]+$/.test(email) ? `<a class="tel" href="mailto:${esc(email)}">${esc(email)}</a>` : esc(email));

  // ---------- Durum metinleri ----------
  function installationState(item) {
    switch (item.state) {
      case "trial":
        return { tone: (item.trial?.daysLeft ?? 99) <= 7 ? "warn" : "info", text: `Denemede · ${item.trial?.daysLeft ?? "?"} gün kaldı` };
      case "trial_expired":
        return { tone: "warn", text: "Denemesi bitti" };
      case "licensed":
        return { tone: "ok", text: item.license?.expiresAt ? `Lisanslı · bitiş ${fmtDate(item.license.expiresAt)}` : "Lisanslı · süresiz" };
      case "license_expired":
        return { tone: "bad", text: "Lisansı bitti" };
      case "blocked":
        return { tone: "bad", text: "Engelli" };
      default:
        return { tone: "muted", text: "Lisans yok" };
    }
  }
  function licenseState(license) {
    switch (license.state) {
      case "active":
        return { tone: "ok", text: "Kullanımda" };
      case "unused":
        return { tone: "info", text: "Henüz kullanılmadı" };
      case "expired":
        return { tone: "bad", text: "Süresi doldu" };
      case "blocked":
        return { tone: "bad", text: "Engelli" };
      default:
        return { tone: "muted", text: license.state };
    }
  }
  // 2.4.7 M2: program başına en çok eşli uzaktan cihaz (telefon, tablet, uzak tarayıcı; iki şirket birlikte). Varsayılan 3, 0–100.
  // Veritabanı da aynı sınırı denetler (lisans.mobile_devices_of); program yeni sınırı bir sonraki doğrulamada alır.
  const MOBILE_DEFAULT = 3;
  const MOBILE_ERROR = "Mobil cihaz sınırı 0 ile 100 arasında bir tam sayı olmalı.";
  const mobileText = license => `${license.mobileDevices ?? MOBILE_DEFAULT} mobil cihaz`;
  function mobileValue(raw) {
    const text = String(raw ?? "").trim();
    if (!/^\d{1,3}$/.test(text)) return null;
    const number = Number(text);
    return number <= 100 ? number : null;
  }
  const mobileField = current =>
    `<label class="field"><span>Mobil Cihaz Sınırı</span><input name="mobileDevices" type="number" inputmode="numeric" min="0" max="100" step="1" value="${esc(String(current))}"><small>Telefon, tablet ve uzaktaki bilgisayar sayılır (iki şirket birlikte). 0: yeni cihaz eşlenemez. Program yeni sınırı bir sonraki doğrulamada alır.</small></label>`;

  const expiryText = license => (license.expiresAt ? `${fmtDate(license.expiresAt)}${license.daysLeft != null && license.state !== "expired" ? ` (${license.daysLeft} gün)` : ""}` : "Süresiz");

  const EVENTS = {
    "trial.started": "Ücretsiz deneme başlatıldı",
    "trial.repeated": "Deneme yeniden istendi",
    "trial.rate_limited": "Deneme isteği sınırlandı (aynı adresten çok istek)",
    "trial.extended": event => `Deneme bitişi değiştirildi: ${fmtDate(event.detail?.to)}`,
    "trial.blocked": "Deneme engellendi",
    "trial.unblocked": "Deneme engeli kaldırıldı",
    "license.created": "Lisans oluşturuldu",
    "license.assigned": "Lisans bilgisayara tanımlandı",
    "license.activated": "Lisans anahtarı programda etkinleştirildi",
    "license.reactivated": "Lisans anahtarı aynı bilgisayarda yeniden girildi",
    "license.delivered": "Tanımlanan lisans programa ulaştı",
    "license.not_found": "Hatalı lisans anahtarı denendi",
    "license.rejected": event => ({ blocked: "Engelli lisans denendi", expired: "Süresi dolmuş lisans denendi", in_use: "Başka bilgisayardaki lisans denendi" })[event.detail?.reason] || "Lisans reddedildi",
    "license.extended": event => `Lisans bitişi değiştirildi: ${event.detail?.to ? fmtDate(event.detail.to) : "süresiz"}`,
    "license.updated": "Lisans bilgileri düzenlendi",
    "license.mobile_devices": event => `Mobil cihaz sınırı değiştirildi: ${event.detail?.from ?? "—"} → ${event.detail?.to ?? "—"}`,
    "license.blocked": "Lisans engellendi",
    "license.unblocked": "Lisans engeli kaldırıldı",
    "license.released": "Lisans bilgisayardan ayrıldı (taşıma)",
    "license.deleted": "Lisans silindi",
    "license.code_issued": "İnternetsiz etkinleştirme kodu üretildi",
    "license.stop_sent": "Taşınan lisansın eski bilgisayarı durduruldu",
    "check.unknown": "Tanınmayan lisansla doğrulama denendi",
    "installation.contact": "Firma bilgilerini bıraktı (denemenin 3. günü)",
    "installation.updated": "Ofis bilgileri düzenlendi",
    "installation.forgotten": "Kişisel bilgiler silindi (KVKK)",
    "infra.warning": event => `Altyapı kullanımı eşiği aştı: ${INFRA_METRIC[event.detail?.metric] || event.detail?.metric} %${fmtPct(event.detail?.pct)}`,
    "infra.limits_updated": "Altyapı kotaları güncellendi",
    "operator.login": "Operatör giriş yaptı",
    "operator.login_failed": "Hatalı parolayla giriş denendi",
    "operator.password_changed": "Operatör parolası değiştirildi",
    "operator.password_failed": "Parola değiştirilirken mevcut parola yanlış yazıldı",
  };
  const ALERTS = new Set(["license.not_found", "license.rejected", "trial.rate_limited", "operator.login_failed", "operator.password_failed", "check.unknown", "license.stop_sent"]);
  const eventText = event => {
    const value = EVENTS[event.type];
    return typeof value === "function" ? value(event) : value || event.type;
  };
  function eventDetail(event) {
    const detail = event.detail || {};
    const parts = [];
    if (event.type === "trial.started" || event.type === "installation.contact") {
      if (detail.contact) parts.push(detail.contact);
      if (detail.phone) parts.push(detail.phone);
    }
    if (detail.message) parts.push(`“${detail.message}”`);
    if (event.type === "license.not_found" && detail.keyEnd) parts.push(`anahtarın sonu …${detail.keyEnd}`);
    if (event.type.startsWith("operator.") && event.ip) parts.push(`adres ${event.ip}`);
    if (event.actor === "operator" && !event.type.startsWith("operator.")) parts.push("operatör");
    return parts.join(" · ");
  }
  const EVENT_FILTERS = [
    ["all", "Tümü", () => true],
    ["deneme", "Deneme", event => event.type.startsWith("trial.")],
    ["lisans", "Lisans", event => event.type.startsWith("license.") || event.type.startsWith("check.")],
    ["operator", "Operatör", event => event.actor === "operator"],
    ["uyari", "Uyarılar", event => ALERTS.has(event.type)],
  ];
  const INSTALL_FILTERS = [
    ["all", "Tümü", () => true],
    ["trial", "Denemede", item => item.state === "trial"],
    ["trial_expired", "Denemesi biten", item => item.state === "trial_expired"],
    ["licensed", "Lisanslı", item => item.state === "licensed"],
    ["blocked", "Engelli / süresi biten", item => ["blocked", "license_expired", "none"].includes(item.state)],
  ];
  const LICENSE_FILTERS = [
    ["all", "Tümü", () => true],
    ["active", "Kullanımda", item => item.state === "active"],
    ["unused", "Kullanılmamış", item => item.state === "unused"],
    ["expired", "Süresi dolan", item => item.state === "expired"],
    ["blocked", "Engelli", item => item.state === "blocked"],
  ];

  // ---------- Sunucu ----------
  class UiError extends Error {
    constructor(message, silent = false) {
      super(message);
      this.silent = silent;
    }
  }
  async function api(action, args = {}, extra = {}, { quiet = false } = {}) {
    let response;
    try {
      response = await fetch("/api/operator", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", "x-destekofis": "operator" },
        body: JSON.stringify({ action, args, ...extra }),
      });
    } catch {
      throw new UiError("Sunucuya ulaşılamadı. İnternet bağlantınızı kontrol edin.");
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      // aşağıda ele alınır
    }
    if (response.status === 401 && data?.code === "SESSION") {
      if (!quiet) showLogin(data.error || "Oturumunuz kapandı. Lütfen yeniden giriş yapın.");
      throw new UiError(data.error, true);
    }
    if (!response.ok || !data?.ok) throw new UiError(data?.error || `Sunucu hatası (${response.status}). Biraz sonra tekrar deneyin.`);
    return data;
  }
  // Altyapı limitleri: sayım veritabanında yapılır (her isteğin kendi işleminde); Vercel'e ya da Supabase'e ek istek yoktur.
  // Bu çağrının kendisi tek bir veritabanı isteğidir ve 10 dakika önbelleklenir.
  async function loadInfra(force = false) {
    if (!force && state.infra && Date.now() - state.infra.at < 10 * 60_000) return state.infra.data;
    const data = await api("infra", force ? { refresh: true } : {});
    state.infra = { at: Date.now(), data };
    paintInfraBadge(data);
    return data;
  }
  function paintInfraBadge(data) {
    const badge = $("#infraBadge");
    if (!badge) return;
    const cf = data?.cloudflare;
    const cfLevel = cf && (cf.status === "connected" || cf.status === "partial") ? cf.level : "ok";
    const level = INFRA_RANK[cfLevel] > INFRA_RANK[data?.level || "ok"] ? cfLevel : data?.level || "ok";
    badge.hidden = level === "ok";
    badge.className = `infra-badge ${level}`;
    const worst = Math.max(data?.vercel?.requestsPct || 0, data?.vercel?.transferPct || 0, data?.supabase?.dbPct || 0, data?.supabase?.egressPct || 0, cfLevel === "ok" ? 0 : cf.worstPct || 0);
    badge.textContent = `Altyapı %${fmtPct(worst)}`;
  }
  function meterHtml(label, used, limit, pct, note, unit = "bytes") {
    const level = pct >= 90 ? "bad" : pct >= 70 ? "warn" : "ok";
    const fmt = unit === "bytes" ? fmtBytes : unit === "decimal-bytes" ? fmtBytesDecimal : fmtInt;
    return `<div class="meter ${level}">
      <div class="meter-head"><span>${esc(label)}</span><b>${esc(fmt(used))} / ${esc(fmt(limit))}</b></div>
      <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(100, Math.max(0, pct))}" aria-label="${esc(label)}"><i data-pct="${Math.min(100, Math.max(0.4, pct))}"></i></div>
      <small>%${esc(fmtPct(pct))} kullanıldı · kalan ${esc(fmt(Math.max(0, limit - used)))}${note ? ` · ${esc(note)}` : ""}</small>
    </div>`;
  }
  function infraHtml(data) {
    const v = data.vercel;
    const s = data.supabase;
    const since = data.measuredSince ? `Sayım ${fmtDate(data.measuredSince)} tarihinden beri` : "Henüz sayım yok";
    const idleDays = data.lastRequestAt ? (Date.now() - new Date(data.lastRequestAt).getTime()) / 86400000 : null;
    const idleNote = idleDays != null && idleDays >= 5 ? `<div class="note warn">Programlardan ${Math.floor(idleDays)} gündür istek gelmedi. Supabase ücretsiz planda 7 gün istek almayan projeyi duraklatır; panodan uyandırmak gerekir.</div>` : "";
    const levelPill = level => `<span class="pill ${level}">${esc(INFRA_LEVEL_TEXT[level] || level)}</span>`;
    return `<div class="infra-grid three">
      <article class="infra-card ${esc(v.level)}" data-infra="vercel">
        <header><div><b>Vercel</b><small>Lisans servisi ve site · Hobby planı</small></div>${levelPill(v.level)}</header>
        ${meterHtml("Fonksiyon çağrısı (bu dönem)", v.requests, v.requestsLimit, v.requestsPct, `bugün ${fmtInt(v.todayRequests)}`, "count")}
        ${meterHtml("Veri aktarımı (API yanıtları)", v.transferBytes, v.transferLimitBytes, v.transferPct, "yaklaşık")}
        <footer><small>Site sayfaları ve indirmeler sayıma girmez (indirme dosyaları GitHub'dadır). Resmî rakam: Vercel panosu › Usage.</small></footer>
      </article>
      <article class="infra-card ${esc(s.level)}" data-infra="supabase">
        <header><div><b>Supabase</b><small>Lisans veritabanı · Free planı</small></div>${levelPill(s.level)}</header>
        ${meterHtml("Veritabanı boyutu", s.dbBytes, s.dbLimitBytes, s.dbPct, `${fmtInt(s.rows.installations)} kurulum · ${fmtInt(s.rows.licenses)} lisans · ${fmtInt(s.rows.events)} hareket`)}
        ${meterHtml("Egress (API yanıtları, bu dönem)", s.egressBytes, s.egressLimitBytes, s.egressPct, "yaklaşık")}
        <footer><small>Son program isteği: ${data.lastRequestAt ? esc(ago(data.lastRequestAt)) : "henüz yok"}. Resmî rakam: Supabase panosu › Usage.</small></footer>
      </article>
      ${cloudflareCardHtml(data.cloudflare)}
    </div>
    ${idleNote}
    <p class="muted infra-foot">Dönem ${esc(fmtDate(data.period.start))} – ${esc(fmtDate(data.period.end))} (${fmtInt(data.period.daysLeft)} gün kaldı). ${esc(since)}; Vercel ve Supabase sayımı isteğin kendi işleminde yapılır, dış servise ek istek atılmaz; Cloudflare kartı Cloudflare API'sinden salt okunur ve 10 dakika önbelleklenir. %70'te sarı, %90'da kırmızı uyarı verilir; Vercel ve Supabase uyarıları hareketlere de yazılır. Vercel ve Supabase kotaları <a href="#ayarlar">Ayarlar</a>'dan değiştirilir (Cloudflare kotaları ücretsiz planın sabit değerleridir).</p>`;
  }
  // 2.4.8 C1: Cloudflare (Mobil) kartı. Veri sunucuda Cloudflare API'sinden okunur (web/api/_lib/cloudflare.mjs); okunamayan satır "Okunamadı" der, 0 göstermez.
  function cloudflareCardHtml(cf) {
    const head = pill => `<header><div><b>Cloudflare (Mobil)</b><small>Mobil kapıcı, özet deposu ve ofis tünelleri · Ücretsiz plan</small></div>${pill}</header>`;
    const foot = verified => `<footer><small>Hesap geneli sayılır (bütün Worker'lar ve kovalar). Worker sınırı UTC 00:00'da, R2 işlemleri ay başında sıfırlanır.${verified ? "" : " Kota rakamları Cloudflare belgesinden doğrulanacak."} Resmî rakam: Cloudflare panosu › Workers ve R2.</small></footer>`;
    if (!cf || cf.status === "not_configured") {
      const missing = (cf?.missing || ["CF_ACCOUNT_ID", "CF_ANALYTICS_TOKEN"]).map(name => `<code>${esc(name)}</code>`).join(" ve ");
      return `<article class="infra-card" data-infra="cloudflare" data-cf-status="not_configured">
        ${head('<span class="pill muted">Bağlantı Kurulmadı</span>')}
        <p class="muted">Kullanım okunamıyor: Vercel'de ${missing} tanımlı değil. Cloudflare'de yalnız okuma yetkili bir API belirteci (Account Analytics, Workers R2 Storage ve Cloudflare Tunnel okuma) açıp Vercel › destek-ofis › Settings › Environment Variables'a girin, ardından yeniden yayımlayın.</p>
        ${foot(cf?.limitsVerified)}
      </article>`;
    }
    if (cf.status === "error") {
      return `<article class="infra-card" data-infra="cloudflare" data-cf-status="error">
        ${head('<span class="pill bad">Okunamadı</span>')}
        <p class="form-error">${esc(cf.error || "Okunamadı")}</p>
        ${foot(cf.limitsVerified)}
      </article>`;
    }
    const failed = text => `<div class="meter unknown"><div class="meter-head"><span>${esc(text.label)}</span><b>Okunamadı</b></div><small>${esc(text.error)}</small></div>`;
    const w = cf.workers;
    const r = cf.r2;
    const t = cf.tunnels;
    const workers = w.error ? failed({ label: "Worker İstekleri (Bugün)", error: w.error })
      : meterHtml("Worker İstekleri (Bugün)", w.requests, w.limit, w.pct, "günlük sınır", "count");
    const r2 = r.error ? failed({ label: "R2 Depolama ve İşlemler", error: r.error })
      : `${meterHtml("R2 Depolama", r.storageBytes, r.storageLimitBytes, r.storagePct, `${fmtInt(r.buckets)} kova · ${fmtInt(r.objects)} nesne`, "decimal-bytes")}
        ${meterHtml("R2 A Sınıfı İşlem (Bu Ay)", r.classA, r.classALimit, r.classAPct, "yazma / listeleme", "count")}
        ${meterHtml("R2 B Sınıfı İşlem (Bu Ay)", r.classB, r.classBLimit, r.classBPct, "okuma", "count")}`;
    const tunnels = t.error ? failed({ label: "Tünel Sayısı", error: t.error })
      : meterHtml("Tünel Sayısı", t.total, t.limit, t.pct, `şu an bağlı ${fmtInt(t.connected)}`, "count");
    const d = cf.dns || { error: "Okunamadı: sunucu bu ölçüyü vermedi" };
    const dnsLabel = `DNS Kayıtları (${d.zone || "destekofis.net"})`;
    const dns = d.error ? failed({ label: dnsLabel, error: d.error })
      : meterHtml(dnsLabel, d.total, d.limit, d.pct, "Her mobil ofis bir kayıt kullanır", "count");
    // Kısmi okumada seviye (okunan ölçülerden) yine gösterilir; kırmızı bir ölçü "Kısmen Okunamadı" arkasında kalmaz.
    const levelPill = `<span class="pill ${esc(cf.level)}">${esc(INFRA_LEVEL_TEXT[cf.level] || cf.level)}</span>`;
    const pill = cf.status === "partial" ? `<span class="pill-pair">${levelPill}<span class="pill warn">Kısmen Okunamadı</span></span>` : levelPill;
    return `<article class="infra-card ${esc(cf.level)}" data-infra="cloudflare" data-cf-status="${esc(cf.status)}">
        ${head(pill)}
        ${workers}
        ${r2}
        ${tunnels}
        ${dns}
        ${foot(cf.limitsVerified)}
      </article>`;
  }
  async function renderInfra(section, force = false) {
    const box = $("[data-infra-body]", section);
    box.innerHTML = '<p class="faint">Kullanım okunuyor…</p>';
    try {
      const data = await loadInfra(force);
      box.innerHTML = infraHtml(data);
      // Güvenlik başlığı satır içi stili düşürür; genişlik betikten verilir.
      $$(".bar i[data-pct]", box).forEach(bar => (bar.style.width = `${bar.dataset.pct}%`));
    } catch (error) {
      box.innerHTML = `<p class="form-error">Altyapı kullanımı alınamadı: ${esc(error.message)}</p>`;
    }
  }
  // Listeler saklanmaz, her sayfa ve kart güncelini okur: saklanan liste Özet'in kutularından ayrılıyor, düzenleme formu bu arada değişen adı ve telefonu eskisiyle eziyordu.
  const loadInstallations = async () => (await api("installations")).items;
  const loadLicenses = async () => (await api("licenses")).items;

  // ---------- Bildirim, kopyalama ----------
  let toastTimer = null;
  function toast(message, error = false) {
    const element = $("#toast");
    element.textContent = message;
    element.classList.toggle("error", error);
    element.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => element.classList.remove("show"), error ? 6500 : 3500);
  }
  async function copy(text, label = "Kopyalandı") {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.className = "copy-helper";
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    toast(label);
  }

  // ---------- Pencere ----------
  const modal = {
    busy: false,
    lastFocus: null,
    serial: 0, // pencere açıldıkça, kapandıkça ve sayfa değiştikçe artar (freshRecord)
    open({ eyebrow = "", title, html }) {
      this.serial += 1;
      this.lastFocus = document.activeElement;
      $("#modalEyebrow").textContent = eyebrow;
      $("#modalEyebrow").hidden = !eyebrow;
      $("#modalTitle").textContent = title;
      // Her pencere yeni bir gövde öğesiyle açılır: önceki pencerenin olay dinleyicileri taşınmaz.
      const previous = $("#modalBody");
      const body = previous.cloneNode(false);
      previous.replaceWith(body);
      body.innerHTML = html;
      $("#modal").hidden = false;
      document.body.classList.add("modal-open");
      const first = $("#modalBody [autofocus]");
      setTimeout(() => (first || $("#modalClose")).focus(), 20);
      return $("#modalBody");
    },
    // Kullanıcı pencerede bir alanı değiştirdiyse (varsayılanından farklıysa) pencere "üzerinde çalışılıyor" sayılır.
    dirty() {
      return [...$("#modalBody").querySelectorAll("input, textarea, select")].some(element => {
        if (element.type === "checkbox" || element.type === "radio") return element.checked !== element.defaultChecked;
        if (element.tagName === "SELECT") {
          const options = [...element.options];
          const initial = Math.max(0, options.findIndex(option => option.defaultSelected));
          return element.selectedIndex !== initial;
        }
        return element.value !== element.defaultValue;
      });
    },
    // Sekme tuşu pencerenin içinde döner; odak arkadaki sayfaya geçmez.
    trapFocus(event) {
      const card = $("#modal .modal");
      const items = [...card.querySelectorAll("button, summary, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])")]
        .filter(element => !element.hidden && !element.disabled && element.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (!card.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    },
    close(force = false) {
      if (this.busy && !force) return;
      this.serial += 1;
      $("#modal").hidden = true;
      $("#modalBody").innerHTML = "";
      document.body.classList.remove("modal-open");
      if (this.lastFocus?.isConnected) this.lastFocus.focus();
    },
  };
  $("#modalClose").addEventListener("click", () => modal.close());
  // Pencerenin dışına tıklamak pencereyi KAPATMAZ: doldurulmakta olan bir kart (lisans tanımlama gibi) yanlışlıkla kaybolmasın.
  // Kapatma yalnızca × düğmesi, "Vazgeç" düğmeleri ve Esc iledir; Esc de üzerinde değişiklik yapılmış bir formu kapatmaz.
  document.addEventListener("keydown", event => {
    if ($("#modal").hidden) return;
    if (event.key === "Escape") {
      if (modal.dirty()) return;
      modal.close();
    } else if (event.key === "Tab") {
      modal.trapFocus(event);
    }
  });
  document.addEventListener("click", event => {
    const copyButton = event.target.closest("[data-copy]");
    if (copyButton) {
      event.preventDefault();
      copy(copyButton.dataset.copy, copyButton.dataset.copyLabel || "Kopyalandı");
      return;
    }
    if (event.target.closest("[data-close]")) modal.close();
  });

  // Düğmeyi işlem bitene kadar kilitler; hata olursa formdaki alana veya bildirime yazar. Başarıda sonucu döndürür.
  async function run(button, task, errorElement = null) {
    if (errorElement) errorElement.textContent = "";
    if (button) button.disabled = true;
    modal.busy = true;
    try {
      return await task();
    } catch (error) {
      if (!error.silent) {
        if (errorElement) errorElement.textContent = error.message;
        else toast(error.message, true);
      }
      return null;
    } finally {
      modal.busy = false;
      if (button) button.disabled = false;
    }
  }

  // Basit onay penceresi; isteğe bağlı açıklama kutusu.
  function confirmAction({ eyebrow, title, html, confirmLabel, danger = false, messageLabel = null, task }) {
    const body = modal.open({
      eyebrow,
      title,
      html: `${html}
        <form data-confirm novalidate>
          ${messageLabel ? `<label class="field"><span>${esc(messageLabel)}</span><textarea name="message" maxlength="300" rows="2" autofocus></textarea></label>` : ""}
          <p class="form-error" data-error></p>
          <div class="modal-actions"><button type="button" class="btn btn-ghost" data-close>Vazgeç</button><button type="submit" class="btn ${danger ? "btn-danger" : "btn-primary"}">${esc(confirmLabel)}</button></div>
        </form>`,
    });
    const form = $("[data-confirm]", body);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const message = form.elements.namedItem("message")?.value.trim() || "";
      await run($("button[type=submit]", form), () => task(message), $("[data-error]", form));
    });
  }

  // ---------- Giriş / çıkış ----------
  // Çıkıştan sonra sayfa yeniden yüklenir: müşteri bilgisi ne ekranda ne bellekte kalır. Açık öbür sekmeler de haber alıp aynısını yapar.
  const LOGGED_OUT = "?cikis";
  const tabs = "BroadcastChannel" in globalThis ? new BroadcastChannel("destekofis-operator") : null;
  const leave = () => location.replace(location.pathname + LOGGED_OUT);
  tabs?.addEventListener("message", event => {
    if (event.data === LOGGED_OUT) leave();
  });

  function showLogin(message = "") {
    modal.close(true);
    state.session = null;
    state.infra = null;
    // Oturum kapanınca ekrandaki müşteri bilgisi gizli bölümde kalmaz; süren istek de geç gelip yeniden çizemez.
    routeSerial += 1;
    $("#content").replaceChildren();
    $("#content").dataset.view = "";
    $("#modalEyebrow").textContent = "";
    $("#modalTitle").textContent = "";
    $("#app").hidden = true;
    $("#login").hidden = false;
    $("#loginError").textContent = message;
    $("#loginPassword").value = "";
    setTimeout(() => $("#loginPassword").focus(), 20);
  }
  function showApp() {
    $("#loginPassword").value = ""; // parola, oturum açıkken gizli kutuda durmasın
    $("#login").hidden = true;
    $("#app").hidden = false;
    route();
    loadInfra().catch(() => {});
  }
  $("#loginForm").addEventListener("submit", async event => {
    event.preventDefault();
    const password = $("#loginPassword").value;
    if (!password) {
      $("#loginError").textContent = "Parolayı yazın.";
      return;
    }
    const button = $("#loginButton");
    button.disabled = true;
    $("#loginError").textContent = "";
    try {
      await api("login", {}, { password });
      state.session = (await api("me")).session;
      showApp();
    } catch (error) {
      $("#loginError").textContent = error.message;
      $("#loginPassword").select();
    } finally {
      button.disabled = false;
    }
  });
  async function logout() {
    try {
      await api("logout", {}, {}, { quiet: true });
    } catch (error) {
      if (!error.silent) throw error; // sessiz hata: oturum zaten kapanmış
    }
    tabs?.postMessage(LOGGED_OUT);
    leave();
  }
  $("#logoutButton").addEventListener("click", async () => {
    const button = $("#logoutButton");
    button.disabled = true;
    try {
      await logout();
    } catch (error) {
      confirmAction({
        eyebrow: "Çıkış",
        title: "Çıkış tamamlanamadı",
        html: `<div class="note bad"><b>Oturumunuz açık kalmış olabilir.</b> ${esc(error.message)}</div>
          <p class="muted">Bu bilgisayarı başkası da kullanıyorsa sayfayı bırakmadan önce yeniden deneyin. Oturum 12 saat dolunca kendiliğinden kapanır.</p>`,
        confirmLabel: "Yeniden dene",
        task: logout,
      });
    } finally {
      button.disabled = false;
    }
  });
  $("#refreshButton").addEventListener("click", () => route());

  // ---------- Yönlendirme ----------
  const VIEWS = { ozet: renderOverview, kullananlar: renderInstallations, lisanslar: renderLicenses, ebelge: renderEdocUsage, hareketler: renderEvents, ayarlar: renderSettings };
  const currentView = () => {
    const view = location.hash.slice(1);
    return VIEWS[view] ? view : "ozet";
  };
  let routeSerial = 0;
  async function route() {
    const view = currentView();
    const serial = ++routeSerial;
    $$(".tabs a").forEach(link => link.classList.toggle("on", link.dataset.view === view));
    const content = $("#content");
    if (!content.dataset.view || content.dataset.view !== view) content.innerHTML = '<p class="loading">Yükleniyor…</p>';
    content.dataset.view = view;
    try {
      await VIEWS[view](content, () => serial === routeSerial);
    } catch (error) {
      if (!error.silent && serial === routeSerial) content.innerHTML = `<div class="empty">${esc(error.message)}</div>`;
    }
  }
  window.addEventListener("hashchange", () => {
    if (!$("#app").hidden) {
      modal.serial += 1;
      $("#content").dataset.view = "";
      route();
      $("#content").focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  });
  function go(view, filter = null) {
    if (filter) state.filters[view] = filter;
    if (location.hash === `#${view}`) {
      $("#content").dataset.view = "";
      route();
    } else location.hash = view;
  }
  // Ekrandaki kayıtlar değişince görünümü sessizce tazeler (açık pencere kapanmaz).
  const refreshView = () => route();

  // Kartın güncel kaydı. Yanıt beklenirken başka pencere açılır, sayfa değişir ya da çıkış yapılırsa geç gelen kart açılmaz: yazılmakta olan formu silerdi.
  async function freshRecord(load, test, missing) {
    const ticket = ++modal.serial;
    let items;
    try {
      items = await load();
    } catch (error) {
      if (ticket === modal.serial && !error.silent) toast(error.message, true);
      return null;
    }
    if (ticket !== modal.serial) return null;
    const item = items.find(test);
    if (!item) toast(missing, true);
    return item || null;
  }
  const freshInstallation = machine => freshRecord(loadInstallations, entry => entry.machine === machine, "Kayıt bulunamadı.");
  // Beklenirken tıklanan satır ya da düğme soluk durur.
  async function waiting(element, task) {
    element.setAttribute("aria-busy", "true");
    try {
      return await task;
    } finally {
      element.removeAttribute("aria-busy");
    }
  }

  // İçerikteki düğmeler
  $("#content").addEventListener("click", async event => {
    const target = event.target.closest("[data-act], [data-go]");
    if (!target) return;
    if (target.dataset.go) {
      go(target.dataset.go, target.dataset.filter || null);
      return;
    }
    const { act, machine, id } = target.dataset;
    if (act === "new-license") licenseForm();
    else if (act === "new-license-code") licenseForm({ bindToCode: true });
    else if (act === "open-installation") await waiting(target, openInstallation(machine));
    else if (act === "give-license") {
      const item = await waiting(target, freshInstallation(machine));
      if (item) licenseForm({ installation: item });
    } else if (act === "open-license") await waiting(target, openLicense(id));
  });

  // ---------- Özet ----------
  function stat(view, filter, label, value, note, tone = "") {
    return `<button class="stat ${tone}" type="button" data-go="${view}" data-filter="${filter}"><small>${esc(label)}</small><strong>${esc(value)}</strong><span>${esc(note)}</span></button>`;
  }
  const ATTENTION = {
    trial_ending: item => `Denemesi ${fmtDate(item.date)} tarihinde bitiyor`,
    trial_expired: item => `Denemesi ${fmtDate(item.date)} tarihinde bitti`,
    license_ending: item => `Lisansı ${fmtDate(item.date)} tarihinde bitiyor`,
    license_expired: item => `Lisansı ${fmtDate(item.date)} tarihinde bitti`,
  };
  function contactLine(item) {
    const parts = [];
    if (item.contact) parts.push(esc(item.contact));
    if (item.phone) parts.push(`<a class="tel" href="tel:${esc(telHref(item.phone))}">${esc(item.phone)}</a>`);
    if (item.email) parts.push(mailHtml(item.email));
    return parts.join(" · ") || "İletişim bilgisi yazılmamış";
  }
  function attentionRow(item) {
    const tone = item.kind.endsWith("expired") ? "bad" : "warn";
    return `<div class="attn">
      <div><b>${esc(item.officeName || "Adı yazılmamış ofis")}</b><span class="sub">${contactLine(item)}</span><span class="when ${tone}">${esc(ATTENTION[item.kind]?.(item) || "")}</span></div>
      <div class="attn-actions">
        ${item.kind.startsWith("trial") ? `<button class="btn btn-primary btn-sm" type="button" data-act="give-license" data-machine="${esc(item.machine)}">Lisans ver</button>` : ""}
        <button class="btn btn-ghost btn-sm" type="button" data-act="open-installation" data-machine="${esc(item.machine)}">Ayrıntı</button>
      </div>
    </div>`;
  }
  // Satır alır (admin-kurallar.js groupEvents): cümle ve ofis en yeni kayıttan; tekrar eden uyarının günleri açılır satırdadır.
  // "link" kapalıysa ofis adı düz yazıdır: ofis ve lisans kartının Geçmiş'inde ad düğme değildir.
  function eventRow({ events, count, first, last, older }, { link = true } = {}) {
    const event = events[0];
    const grouped = count > 1 || older;
    let who = "";
    if (link && event.machine && event.officeName) who = `<button class="who" type="button" data-act="open-installation" data-machine="${esc(event.machine)}">${esc(event.officeName)}</button>`;
    else if (link && event.licenseId && event.officeName && event.type !== "license.deleted") who = `<button class="who" type="button" data-act="open-license" data-id="${esc(event.licenseId)}">${esc(event.officeName)}</button>`;
    else if (event.officeName) who = esc(event.officeName);
    else if (event.machine) who = `<span class="mono">${esc(installCode(event.machine))}</span>`;
    const detail = events.every(entry => eventDetail(entry) === eventDetail(event)) ? esc(eventDetail(event)) : "";
    const times = grouped ? `${fmtInt(count)} kez · ${older ? "2 aydan uzun süredir" : `ilk ${esc(fmtDate(first))}`} · son ${esc(fmtDate(last))}` : "";
    const sub = [who, times, detail].filter(Boolean).join(" · ");
    const dayRow = entry => `<div class="ev-day"><time datetime="${esc(entry.at)}">${esc(fmtDateTime(entry.at))}</time> ${esc(eventDetail(entry))}</div>`;
    const days = grouped ? `<details class="ev-days"><summary>Günleri Göster</summary>${events.map(dayRow).join("")}</details>` : "";
    return `<div class="ev${ALERTS.has(event.type) ? " alert" : ""}${grouped ? " ev-group" : ""}"><time datetime="${esc(first)}">${esc(fmtDateTime(first))}</time><div><b>${esc(eventText(event))}</b>${sub ? `<div class="sub">${sub}</div>` : ""}${days}</div></div>`;
  }
  // Bu oturumun dışındaki girişler, her adresin en yenisi: operatör yabancı bir girişi burada görür, kendi telefonunun girişi onu örtmez.
  // (Oturum ile giriş kaydının saati aynıdır.) Parola sonradan değiştirildiyse o girişin oturumu kapanmıştır, uyarı yerine önceki girişlere yazılır.
  function otherLoginHtml(logins, events) {
    const own = Date.parse(state.session?.createdAt);
    if (!own) return "";
    const seen = new Set();
    const others = (logins || []).filter(({ at, ip }) => Date.parse(at) !== own && !seen.has(ip) && seen.add(ip)).slice(0, 5);
    const changed = Date.parse((events || []).find(({ type }) => type === "operator.password_changed")?.at) || 0;
    const later = others.filter(({ at }) => Date.parse(at) > Math.max(own, changed));
    const earlier = others.filter(login => !later.includes(login));
    const list = rows => esc(rows.map(({ at, ip }) => `${fmtDateTime(at)}${ip ? ` (adres ${ip})` : ""}`).join(", "));
    const warning = later.length
      ? `<div class="note bad" id="laterLogins"><b>Siz girdikten sonra yeniden giriş yapıldı:</b> ${list(later)}. ${later.length > 1 ? "Bunlardan biri" : "Bu giriş"} sizin değilse parolayı hemen değiştirin.</div>`
      : "";
    const line = earlier.length
      ? `<p class="faint" id="earlierLogins">${earlier.length > 1 ? "Önceki girişler" : "Önceki giriş"}: ${list(earlier)}. Tanımadığınız bir giriş varsa parolayı değiştirin.</p>`
      : "";
    return warning + line;
  }
  async function renderOverview(content, current) {
    // Liste ya da hareketler okunamazsa yalnız kendi kutusu nedeniyle söyler, sayfanın kalanı durur.
    const failed = {};
    const itemsOf = (name, request) => request.catch(error => ((failed[name] = error.message), null));
    const [overview, installations, events] = await Promise.all([
      api("overview"),
      itemsOf("installations", loadInstallations()),
      itemsOf("events", api("events", { limit: EVENT_LIMIT }).then(({ items }) => items)),
    ]);
    if (!current()) return;
    const now = new Date();
    const counts = overviewCounts(installations || [], now);
    const listStat = installations ? stat : (view, filter, label) => stat(view, filter, label, "—", "okunamadı");
    const attention = splitAttention(overview.attention);
    const recent = overviewEvents(events || [], now);
    const noEvents = !events
      ? `Hareketler okunamadı: ${failed.events}`
      : limitReached(events, now)
        ? "Son 1.000 kayıtta burada gösterilecek hareket yok."
        : events.length
          ? "Son 2 ayda hareket yok."
          : "Henüz hareket yok. Bir ofis demoyu başlattığında burada görünür.";
    content.innerHTML = `
      <div class="page-head">
        <div><h1>Özet</h1><p>Programı kullanan ofislerin ve lisansların genel durumu. Kutulara tıklayınca ilgili liste açılır.</p>${otherLoginHtml(overview.logins, events)}</div>
        <div class="page-actions"><button class="btn btn-primary" type="button" data-act="new-license">+ Yeni lisans</button></div>
      </div>
      <div class="stats">
        ${listStat("kullananlar", "all", "Programı kullanan", counts.installations, `son 7 günde bağlanan: ${counts.seenLast7Days}`)}
        ${listStat("kullananlar", "trial", "Denemede", counts.trial, counts.trialEndingSoon ? `${counts.trialEndingSoon} tanesi 7 gün içinde bitiyor` : "yakında biten yok", counts.trialEndingSoon ? "warn" : "")}
        ${listStat("kullananlar", "trial_expired", "Denemesi biten", counts.trialExpired, "lisans için aranabilir", counts.trialExpired ? "warn" : "")}
        ${listStat("kullananlar", "licensed", "Lisanslı", counts.licensed, counts.licenseExpired ? `lisansı biten: ${counts.licenseExpired}` : "sorunsuz çalışıyor", "ok")}
        ${stat("lisanslar", "unused", "Kullanılmamış lisans", overview.unusedLicenses, "anahtarı verildi, henüz girilmedi")}
        ${listStat("kullananlar", "blocked", "Engelli", counts.blocked, "program salt okunur çalışıyor", counts.blocked ? "bad" : "")}
      </div>
      ${installations ? "" : `<p class="form-error">Ofis listesi okunamadı: ${esc(failed.installations)}</p>`}
      <section class="card" id="infraSection">
        <div class="card-head"><h2>Altyapı limitleri</h2><span class="count-note">Vercel, Supabase ve Cloudflare kotaları · canlı sayım · <button class="link-btn" type="button" data-act="infra-refresh">Yenile</button></span></div>
        <div data-infra-body></div>
      </section>
      <section class="card">
        <div class="card-head"><h2>Aranması gerekenler</h2><span class="count-note">Denemesi veya lisansı biten ve bitmek üzere olanlar</span></div>
        ${attention.rows.length ? `<div class="attention">${attention.rows.map(attentionRow).join("")}</div>` : `<div class="empty">${attention.missing ? "Telefonu ya da e-postası yazılı, aranması gereken kimse yok." : "Şu an aranması gereken kimse yok."}</div>`}
        ${attention.missing ? `<p class="count-note attention-missing">Telefonu ve e-postası yazılmamış ${fmtInt(attention.missing)} deneme daha var.</p>` : ""}
      </section>
      <section class="card">
        <div class="card-head"><h2>Son hareketler</h2><a class="link-btn" href="#hareketler">Tümünü gör</a></div>
        ${recent.length ? `<div class="timeline">${recent.map(row => eventRow(row)).join("")}</div>` : `<div class="empty">${esc(noEvents)}</div>`}
      </section>`;
    const infraSection = $("#infraSection", content);
    infraSection.addEventListener("click", event => {
      if (event.target.closest('[data-act="infra-refresh"]')) renderInfra(infraSection, true);
    });
    renderInfra(infraSection);
  }

  // ---------- Kullananlar ----------
  function chipsHtml(filters, active, items) {
    return filters.map(([key, label, test]) => `<button type="button" class="chip${key === active ? " on" : ""}" data-filter-key="${key}">${esc(label)}<b>${items.filter(test).length}</b></button>`).join("");
  }
  function installationRow(item) {
    const status = installationState(item);
    return `<button class="row" type="button" data-act="open-installation" data-machine="${esc(item.machine)}">
      <div><b>${esc(item.officeName || "Adı yazılmamış ofis")}</b><span class="sub">${esc(item.contact || "Yetkili yazılmamış")}</span></div>
      <div><span class="sub">${esc(item.phone || "—")}</span><span class="sub">${esc(item.email || "")}</span></div>
      <div><span class="pill ${status.tone}">${esc(status.text)}</span></div>
      <div><span class="sub">${esc(ago(item.lastSeen))}</span><span class="sub">${item.version ? `Sürüm ${esc(item.version)}` : ""}</span></div>
    </button>`;
  }
  const installationText = item => lower([item.officeName, item.contact, item.phone, String(item.phone || "").replace(/\D/g, ""), item.email, item.machine, installCode(item.machine), item.license?.key, item.license?.customer, item.note].join(" "));
  async function renderInstallations(content, current) {
    const items = await loadInstallations();
    if (!current()) return;
    // Eski, bilgisiz denemeler yalnız GÖSTERİMDE ayrılır; arama ve ofis kartı tam listeyi görür.
    const { visible, hidden } = splitInstallations(items, new Date());
    content.innerHTML = `
      <div class="page-head">
        <div><h1>Kullananlar</h1><p>Programı kurup demoyu başlatan veya lisans etkinleştiren ofisler. Her satır bir ofisin sunucu bilgisayarıdır.</p></div>
        <div class="page-actions"><button class="btn btn-ghost" type="button" data-act="new-license-code">Kurulum koduyla lisans ver</button></div>
      </div>
      <div class="toolbar">
        <input class="search" type="search" id="installSearch" placeholder="Ofis, kişi, telefon, e-posta veya kurulum kodu ile arayın" aria-label="Kullananlarda ara">
        <div class="chips" role="group" aria-label="Süzgeç">${chipsHtml(INSTALL_FILTERS, state.filters.kullananlar, visible)}</div>
      </div>
      <div id="installList"></div>`;
    const search = $("#installSearch", content);
    search.value = state.search.kullananlar;
    const draw = () => {
      const test = INSTALL_FILTERS.find(([key]) => key === state.filters.kullananlar)?.[2] || (() => true);
      const words = lower(state.search.kullananlar).split(/\s+/).filter(Boolean);
      const code = normalizeCode(state.search.kullananlar); // tam kurulum kodu yazıldıysa o kurulum her sekmede bulunur
      const shown = words.length
        ? items.filter(item => (code && item.machine === code) || (test(item) && words.every(word => installationText(item).includes(word))))
        : visible.filter(test);
      const old = !words.length && ["all", "trial_expired"].includes(state.filters.kullananlar) ? hidden : [];
      const list = shown.length
        ? `<div class="rows cols-inst"><div class="row-head"><div>Ofis</div><div>İletişim</div><div>Durum</div><div>Son bağlantı</div></div>${shown.map(installationRow).join("")}</div>`
        : `<div class="empty">${items.length ? (words.length ? "Aramaya uyan kayıt yok." : "Bu sekmede kayıt yok.") : "Henüz kimse demoyu başlatmadı. Bir ofis programı kurup denemeyi başlattığında burada görünür."}</div>`;
      $("#installList", content).innerHTML = list + (old.length
        ? `<details class="old-trials"><summary>Gizlenen ${fmtInt(old.length)} eski deneme · Göster</summary><div class="rows cols-inst">${old.map(installationRow).join("")}</div></details>`
        : "");
    };
    search.addEventListener("input", () => {
      state.search.kullananlar = search.value;
      draw();
    });
    $$(".chip", content).forEach(chip =>
      chip.addEventListener("click", () => {
        state.filters.kullananlar = chip.dataset.filterKey;
        $$(".chip", content).forEach(other => other.classList.toggle("on", other === chip));
        draw();
      }),
    );
    draw();
  }

  async function loadHistory(body, args) {
    const box = $("[data-history]", body);
    if (!box) return;
    try {
      const items = (await api("events", { ...args, limit: EVENT_LIMIT })).items;
      if (!box.isConnected) return;
      const rows = groupEvents(items, { now: new Date(), window: false });
      box.innerHTML = `${rows.length ? rows.map(row => eventRow(row, { link: false })).join("") : '<p class="faint">Kayıt yok.</p>'}${items.length >= EVENT_LIMIT ? '<p class="faint">Son 1.000 kayıt gösteriliyor.</p>' : ""}`;
    } catch (error) {
      if (box.isConnected) box.innerHTML = `<p class="faint">${esc(error.message)}</p>`;
    }
  }

  async function openInstallation(machine) {
    const item = await freshInstallation(machine);
    if (!item) return;
    const status = installationState(item);
    const { trial, license } = item;
    const body = modal.open({
      eyebrow: "Kullanan ofis",
      title: item.officeName || "Adı yazılmamış ofis",
      html: `
        <div><span class="pill ${status.tone}">${esc(status.text)}</span></div>
        <dl class="kv">
          <dt>Yetkili</dt><dd>${esc(item.contact || "—")}</dd>
          <dt>Telefon</dt><dd>${item.phone ? `<a class="tel" href="tel:${esc(telHref(item.phone))}">${esc(item.phone)}</a>` : "—"}</dd>
          <dt>E-posta</dt><dd>${item.email ? mailHtml(item.email) : "—"}</dd>
          <dt>Kurulum kodu</dt><dd><span class="mono">${esc(installCode(item.machine))}</span> <button class="link-btn" type="button" data-copy="${esc(installCode(item.machine))}" data-copy-label="Kurulum kodu kopyalandı">Kopyala</button></dd>
          <dt>Program sürümü</dt><dd>${esc(item.version || "—")}</dd>
          <dt>Son bağlantı</dt><dd>${item.lastSeen ? `${esc(fmtDateTime(item.lastSeen))} (${esc(ago(item.lastSeen))})` : "Henüz bağlanmadı"}</dd>
          ${trial ? `<dt>Deneme</dt><dd>${esc(fmtDate(trial.startedAt))} – ${esc(fmtDate(trial.expiresAt))}${trial.status === "blocked" ? " · <b>engelli</b>" : ""}</dd>` : ""}
          ${license ? `<dt>Lisans</dt><dd><span class="mono">${esc(license.key)}</span> · ${license.expiresAt ? `bitiş ${esc(fmtDate(license.expiresAt))}` : "süresiz"}</dd>` : ""}
          ${item.note ? `<dt>Not</dt><dd>${esc(item.note)}</dd>` : ""}
        </dl>
        <div class="action-grid">
          ${license ? '<button class="btn btn-primary" type="button" data-do="open-license">Lisansı aç</button>' : '<button class="btn btn-primary" type="button" data-do="give">Lisans ver</button>'}
          ${trial && !license ? '<button class="btn btn-ghost" type="button" data-do="extend-trial">Denemeyi uzat</button>' : ""}
          ${trial && !license ? (trial.status === "blocked" ? '<button class="btn btn-ghost" type="button" data-do="trial-unblock">Deneme engelini kaldır</button>' : '<button class="btn btn-danger-ghost" type="button" data-do="trial-block">Denemeyi engelle</button>') : ""}
          <button class="btn btn-ghost" type="button" data-do="edit">Bilgileri düzenle</button>
          <button class="btn btn-danger-ghost" type="button" data-do="forget">Kişisel bilgileri sil</button>
        </div>
        <div class="history"><h3>Geçmiş</h3><div class="timeline" data-history><p class="faint">Yükleniyor…</p></div></div>`,
    });
    body.querySelector(".action-grid").addEventListener("click", event => {
      const button = event.target.closest("[data-do]");
      const action = button?.dataset.do;
      if (action === "open-license") waiting(button, openLicense(license.id));
      else if (action === "give") licenseForm({ installation: item });
      else if (action === "extend-trial") extendTrial(item);
      else if (action === "trial-block") trialStatus(item, "blocked");
      else if (action === "trial-unblock") trialStatus(item, "active");
      else if (action === "edit") editInstallation(item);
      else if (action === "forget") forgetInstallation(item);
    });
    loadHistory(body, { machine: item.machine });
  }

  async function afterInstallationChange(machine, message) {
    toast(message);
    refreshView();
    await openInstallation(machine);
  }

  function extendTrial(item) {
    const current = new Date(item.trial.expiresAt);
    const base = current > new Date() ? current : new Date();
    const options = [["7", "+7 gün"], ["15", "+15 gün"], ["30", "+30 gün"], ["date", "Tarih seç"]];
    const body = modal.open({
      eyebrow: "Denemeyi uzat",
      title: item.officeName || "Adı yazılmamış ofis",
      html: `<form class="form-grid" novalidate data-form>
        <p class="wide muted">Şu anki bitiş: <b>${esc(fmtDate(item.trial.expiresAt))}</b>. Program yeni tarihi bir sonraki doğrulamada (en geç 12 saat) alır; hemen almak için ofisten programda <b>Yönetim → Lisans → “Şimdi doğrula”</b>ya basmasını isteyin.</p>
        <div class="field wide"><span>Ne kadar uzatılsın?</span><div class="choice">${options.map(([value, label], index) => `<label><input type="radio" name="term" value="${value}"${index === 0 ? " checked" : ""}><span>${label}</span></label>`).join("")}</div>
          <input type="date" name="date" hidden min="${ymdOf(addDays(new Date(), 1))}"><small class="preview" data-preview></small></div>
        <p class="form-error wide" data-error></p>
        <div class="modal-actions wide"><button type="button" class="btn btn-ghost" data-close>Vazgeç</button><button type="submit" class="btn btn-primary">Kaydet</button></div>
      </form>`,
    });
    const form = $("[data-form]", body);
    const field = name => form.elements.namedItem(name);
    const compute = () => {
      const term = field("term").value;
      if (term === "date") return field("date").value ? endOfDay(field("date").value) : null;
      return endOfDay(ymdOf(addDays(base, Number(term))));
    };
    const update = () => {
      field("date").hidden = field("term").value !== "date";
      const value = compute();
      $("[data-preview]", form).textContent = value ? `Yeni bitiş: ${fmtDate(value)}` : "Bir tarih seçin.";
    };
    form.addEventListener("change", update);
    update();
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const expiresAt = compute();
      if (!expiresAt) {
        $("[data-error]", form).textContent = "Bir tarih seçin.";
        return;
      }
      const done = await run($("button[type=submit]", form), () => api("set_trial", { machine: item.machine, expiresAt }), $("[data-error]", form));
      if (done) afterInstallationChange(item.machine, "Deneme süresi güncellendi.");
    });
  }

  function trialStatus(item, status) {
    if (status === "blocked") {
      confirmAction({
        eyebrow: "Denemeyi engelle",
        title: item.officeName || "Adı yazılmamış ofis",
        html: '<p>Program bir sonraki doğrulamada (en geç 12 saat) <b>salt okunur</b> olur: kayıtlar görünür, yeni işlem yapılamaz. Engeli istediğiniz zaman kaldırabilirsiniz.</p>',
        messageLabel: "Programda görünecek açıklama (isteğe bağlı)",
        confirmLabel: "Denemeyi engelle",
        danger: true,
        task: async message => {
          await api("set_trial", { machine: item.machine, status: "blocked", message });
          afterInstallationChange(item.machine, "Deneme engellendi.");
          return true;
        },
      });
    } else {
      confirmAction({
        eyebrow: "Deneme engelini kaldır",
        title: item.officeName || "Adı yazılmamış ofis",
        html: "<p>Program bir sonraki doğrulamada yeniden çalışır.</p>",
        confirmLabel: "Engeli kaldır",
        task: async () => {
          await api("set_trial", { machine: item.machine, status: "active" });
          afterInstallationChange(item.machine, "Deneme engeli kaldırıldı.");
          return true;
        },
      });
    }
  }

  function editInstallation(item) {
    const body = modal.open({
      eyebrow: "Bilgileri düzenle",
      title: item.officeName || "Adı yazılmamış ofis",
      html: `<form class="form-grid" novalidate data-form>
        <label class="field wide"><span>Ofis adı</span><input name="officeName" maxlength="120" value="${esc(item.officeName)}" autofocus></label>
        <label class="field"><span>Yetkili kişi</span><input name="contact" maxlength="120" value="${esc(item.contact)}"></label>
        <label class="field"><span>Telefon</span><input name="phone" type="tel" maxlength="40" value="${esc(item.phone)}"></label>
        <label class="field wide"><span>E-posta</span><input name="email" type="email" maxlength="160" value="${esc(item.email)}"></label>
        <label class="field wide"><span>Not (yalnızca siz görürsünüz)</span><textarea name="note" maxlength="500" rows="3">${esc(item.note)}</textarea></label>
        <p class="form-error wide" data-error></p>
        <div class="modal-actions wide"><button type="button" class="btn btn-ghost" data-close>Vazgeç</button><button type="submit" class="btn btn-primary">Kaydet</button></div>
      </form>`,
    });
    const form = $("[data-form]", body);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const value = name => form.elements.namedItem(name).value;
      const done = await run($("button[type=submit]", form), () => api("update_installation", { machine: item.machine, officeName: value("officeName"), contact: value("contact"), phone: value("phone"), email: value("email"), note: value("note") }), $("[data-error]", form));
      if (done) afterInstallationChange(item.machine, "Bilgiler kaydedildi.");
    });
  }

  function forgetInstallation(item) {
    confirmAction({
      eyebrow: "Kişisel bilgileri sil (KVKK)",
      title: item.officeName || "Adı yazılmamış ofis",
      html: `<div class="note bad">Bu ofisin <b>adı, yetkilisi, telefonu, e-postası ve IP adresleri</b> bu kayıttan ve geçmişten silinir. <b>Geri alınamaz.</b></div>
        <p class="muted">Kurulum kodu ve deneme tarihleri kalır; bu bilgisayara yeniden deneme verilmez. Kişi KVKK kapsamında silinmesini istediğinde kullanın. Lisans kaydındaki müşteri bilgileri ayrıca lisansın “Bilgileri düzenle” bölümünden silinir.</p>`,
      confirmLabel: "Kalıcı olarak sil",
      danger: true,
      task: async () => {
        await api("forget_installation", { machine: item.machine });
        afterInstallationChange(item.machine, "Kişisel bilgiler silindi.");
        return true;
      },
    });
  }

  // ---------- Lisanslar ----------
  function licenseRow(license) {
    const status = licenseState(license);
    const where = license.machine ? `${esc(license.installation?.officeName || "Bilgisayar")}<span class="sub mono">${esc(installCode(license.machine))}</span>` : '<span class="sub">Henüz bir bilgisayara bağlı değil</span>';
    return `<button class="row" type="button" data-act="open-license" data-id="${esc(license.id)}">
      <div><b>${esc(license.customer)}</b><span class="sub">${esc([license.contact, license.phone].filter(Boolean).join(" · ") || "—")}</span></div>
      <div><b class="mono">${esc(license.key)}</b><span class="sub">${license.offline ? "İnternetsiz lisans" : "İnternetli lisans"} · ${esc(mobileText(license))}</span></div>
      <div><span class="pill ${status.tone}">${esc(status.text)}</span><span class="sub">Bitiş: ${esc(expiryText(license))}</span></div>
      <div><b>${where}</b></div>
    </button>`;
  }
  const licenseText = license => lower([license.customer, license.contact, license.phone, String(license.phone || "").replace(/\D/g, ""), license.email, license.key, license.key?.replace(/-/g, ""), license.id, license.machine, installCode(license.machine), license.installation?.officeName, license.note].join(" "));
  async function renderLicenses(content, current) {
    const items = await loadLicenses();
    if (!current()) return;
    content.innerHTML = `
      <div class="page-head">
        <div><h1>Lisanslar</h1><p>Oluşturduğunuz lisans anahtarları. Bir anahtar, programa ilk girildiği bilgisayara bağlanır.</p></div>
        <div class="page-actions"><button class="btn btn-primary" type="button" data-act="new-license">+ Yeni lisans</button></div>
      </div>
      <div class="toolbar">
        <input class="search" type="search" id="licenseSearch" placeholder="Müşteri, anahtar, telefon veya kurulum kodu ile arayın" aria-label="Lisanslarda ara">
        <div class="chips" role="group" aria-label="Süzgeç">${chipsHtml(LICENSE_FILTERS, state.filters.lisanslar, items)}</div>
      </div>
      <div id="licenseList"></div>`;
    const search = $("#licenseSearch", content);
    search.value = state.search.lisanslar;
    const draw = () => {
      const test = LICENSE_FILTERS.find(([key]) => key === state.filters.lisanslar)?.[2] || (() => true);
      const words = lower(state.search.lisanslar).split(/\s+/).filter(Boolean);
      const shown = items.filter(item => test(item) && words.every(word => licenseText(item).includes(word)));
      $("#licenseList", content).innerHTML = shown.length
        ? `<div class="rows cols-lic"><div class="row-head"><div>Müşteri</div><div>Anahtar</div><div>Durum</div><div>Bilgisayar</div></div>${shown.map(licenseRow).join("")}</div>`
        : `<div class="empty">${items.length ? "Aramaya uyan lisans yok." : "Henüz lisans yok. “+ Yeni lisans” ile ilk lisansı oluşturun."}</div>`;
    };
    search.addEventListener("input", () => {
      state.search.lisanslar = search.value;
      draw();
    });
    $$(".chip", content).forEach(chip =>
      chip.addEventListener("click", () => {
        state.filters.lisanslar = chip.dataset.filterKey;
        $$(".chip", content).forEach(other => other.classList.toggle("on", other === chip));
        draw();
      }),
    );
    draw();
  }

  async function openLicense(id) {
    const license = await freshRecord(loadLicenses, entry => entry.id === id, "Lisans bulunamadı.");
    if (!license) return;
    const status = licenseState(license);
    const usable = license.status === "active" && license.state !== "expired";
    const body = modal.open({
      eyebrow: "Lisans",
      title: license.customer,
      html: `
        <div><span class="pill ${status.tone}">${esc(status.text)}</span></div>
        <div class="keybox"><span class="mono">${esc(license.key)}</span><button class="btn btn-primary btn-sm" type="button" data-copy="${esc(license.key)}" data-copy-label="Anahtar kopyalandı">Anahtarı kopyala</button></div>
        <dl class="kv">
          <dt>Bitiş</dt><dd>${esc(expiryText(license))}</dd>
          <dt>Tür</dt><dd>${license.offline ? "İnternetsiz (kodla açılır, uzaktan engellenemez)" : "İnternetli (program 12 saatte bir doğrular)"}</dd>
          <dt>Mobil Cihaz Sınırı</dt><dd>${esc(mobileText(license))}</dd>
          <dt>Bilgisayar</dt><dd>${license.machine ? `${esc(license.installation?.officeName || "—")} · <span class="mono">${esc(installCode(license.machine))}</span>` : "Henüz bir bilgisayara bağlı değil"}</dd>
          ${license.activatedAt ? `<dt>Bağlandığı tarih</dt><dd>${esc(fmtDateTime(license.activatedAt))}</dd>` : ""}
          ${license.installation?.lastSeen ? `<dt>Son bağlantı</dt><dd>${esc(ago(license.installation.lastSeen))}</dd>` : ""}
          <dt>Yetkili</dt><dd>${esc(license.contact || "—")}</dd>
          <dt>Telefon</dt><dd>${license.phone ? `<a class="tel" href="tel:${esc(telHref(license.phone))}">${esc(license.phone)}</a>` : "—"}</dd>
          <dt>E-posta</dt><dd>${license.email ? mailHtml(license.email) : "—"}</dd>
          <dt>Oluşturulma</dt><dd>${esc(fmtDateTime(license.createdAt))}</dd>
          <dt>Lisans no</dt><dd class="mono">${esc(license.id)}</dd>
          ${license.message ? `<dt>Engel açıklaması</dt><dd>${esc(license.message)}</dd>` : ""}
          ${license.note ? `<dt>Not</dt><dd>${esc(license.note)}</dd>` : ""}
        </dl>
        <div class="action-grid">
          <button class="btn btn-ghost" type="button" data-do="expiry">Süreyi değiştir</button>
          ${usable ? '<button class="btn btn-ghost" type="button" data-do="code">İnternetsiz kod üret</button>' : ""}
          ${license.status === "blocked" ? '<button class="btn btn-primary" type="button" data-do="unblock">Engeli kaldır</button>' : '<button class="btn btn-danger-ghost" type="button" data-do="block">Engelle</button>'}
          ${license.machine ? '<button class="btn btn-ghost" type="button" data-do="release">Bilgisayardan ayır</button>' : ""}
          <button class="btn btn-ghost" type="button" data-do="edit">Bilgileri düzenle</button>
          ${license.everBound ? "" : '<button class="btn btn-danger-ghost" type="button" data-do="delete">Sil</button>'}
        </div>
        <div class="history"><h3>Geçmiş</h3><div class="timeline" data-history><p class="faint">Yükleniyor…</p></div></div>`,
    });
    body.querySelector(".action-grid").addEventListener("click", event => {
      const action = event.target.closest("[data-do]")?.dataset.do;
      if (action === "expiry") changeExpiry(license);
      else if (action === "code") offlineCode(license);
      else if (action === "block") blockLicense(license);
      else if (action === "unblock") unblockLicense(license);
      else if (action === "release") releaseLicense(license);
      else if (action === "edit") editLicense(license);
      else if (action === "delete") deleteLicense(license);
    });
    loadHistory(body, { licenseId: license.id });
  }

  async function afterLicenseChange(id, message) {
    toast(message);
    refreshView();
    if (id) await openLicense(id);
    else modal.close(true);
  }

  function termField(options, { dateMin }) {
    return `<div class="choice" role="radiogroup">${options.map(([value, label], index) => `<label><input type="radio" name="term" value="${value}"${index === 0 ? " checked" : ""}><span>${esc(label)}</span></label>`).join("")}</div>
      <input type="date" name="date" hidden min="${dateMin}"><small class="preview" data-preview></small>`;
  }

  function changeExpiry(license) {
    const current = license.expiresAt ? new Date(license.expiresAt) : null;
    const base = current && current > new Date() ? current : new Date();
    const months = { "1m": 1, "3m": 3, "6m": 6, "1y": 12 };
    const body = modal.open({
      eyebrow: "Süreyi değiştir",
      title: license.customer,
      html: `<form class="form-grid" novalidate data-form>
        <p class="wide muted">${current ? `Şu anki bitiş: <b>${esc(fmtDate(license.expiresAt))}</b>.` : "Bu lisans şu an <b>süresiz</b>."} Uzatma, ${current && current > new Date() ? "mevcut bitiş tarihinin" : "bugünün"} üzerine eklenir. Program yeni süreyi bir sonraki doğrulamada (en geç 12 saat) alır.</p>
        <div class="field wide"><span>Yeni süre</span>${termField([["1y", "+1 yıl"], ["6m", "+6 ay"], ["3m", "+3 ay"], ["1m", "+1 ay"], ["forever", "Süresiz"], ["date", "Tarih seç"]], { dateMin: ymdOf(addDays(new Date(), 1)) })}</div>
        ${license.offline ? '<div class="note warn wide">Bu lisans <b>internetsiz</b>: yeni süre programa ancak yeni bir internetsiz kodla ulaşır. Kaydettikten sonra “İnternetsiz kod üret” ile yeni kodu müşteriye gönderin.</div>' : ""}
        <p class="form-error wide" data-error></p>
        <div class="modal-actions wide"><button type="button" class="btn btn-ghost" data-close>Vazgeç</button><button type="submit" class="btn btn-primary">Kaydet</button></div>
      </form>`,
    });
    const form = $("[data-form]", body);
    const field = name => form.elements.namedItem(name);
    const compute = () => {
      const term = field("term").value;
      if (term === "forever") return { ok: true, value: null };
      if (term === "date") return field("date").value ? { ok: true, value: endOfDay(field("date").value) } : { ok: false };
      return { ok: true, value: endOfDay(addMonthsYmd(ymdOf(base), months[term])) };
    };
    const update = () => {
      field("date").hidden = field("term").value !== "date";
      const result = compute();
      $("[data-preview]", form).textContent = !result.ok ? "Bir tarih seçin." : result.value ? `Yeni bitiş: ${fmtDate(result.value)}` : "Yeni durum: süresiz";
    };
    form.addEventListener("change", update);
    update();
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const result = compute();
      if (!result.ok) {
        $("[data-error]", form).textContent = "Bir tarih seçin.";
        return;
      }
      const done = await run($("button[type=submit]", form), () => api("update_license", { id: license.id, expiresAt: result.value }), $("[data-error]", form));
      if (done) afterLicenseChange(license.id, "Lisans süresi güncellendi.");
    });
  }

  function blockLicense(license) {
    confirmAction({
      eyebrow: "Lisansı engelle",
      title: license.customer,
      html: `<p>Program bir sonraki doğrulamada (en geç 12 saat) <b>salt okunur</b> olur: kayıtlar görünür, yedek alınır; yeni işlem yapılamaz. Engeli istediğiniz zaman kaldırabilirsiniz.</p>
        ${license.offline ? '<div class="note warn">Bu lisans <b>internetsiz</b>: program internete bağlanmıyorsa engel ona ulaşmaz.</div>' : ""}`,
      messageLabel: "Programda görünecek açıklama (isteğe bağlı), örn. “Ödeme bekleniyor.”",
      confirmLabel: "Lisansı engelle",
      danger: true,
      task: async message => {
        await api("set_license_status", { id: license.id, status: "blocked", message });
        afterLicenseChange(license.id, "Lisans engellendi.");
        return true;
      },
    });
  }
  function unblockLicense(license) {
    confirmAction({
      eyebrow: "Engeli kaldır",
      title: license.customer,
      html: "<p>Program bir sonraki doğrulamada yeniden çalışır. Hemen düzelmesi için ofisten <b>Yönetim → Lisans → “Şimdi doğrula”</b>ya basmasını isteyin.</p>",
      confirmLabel: "Engeli kaldır",
      task: async () => {
        await api("set_license_status", { id: license.id, status: "active" });
        afterLicenseChange(license.id, "Lisans engeli kaldırıldı.");
        return true;
      },
    });
  }
  function releaseLicense(license) {
    confirmAction({
      eyebrow: "Bilgisayardan ayır",
      title: license.customer,
      html: `<p>Ofis sunucu bilgisayarını değiştirdiyse kullanılır.</p>
        <div class="note tip"><ol><li>Lisans şu anki bilgisayardan (<span class="mono">${esc(installCode(license.machine))}</span>) ayrılır; o bilgisayar bir sonraki doğrulamada salt okunur olur.</li><li>Aynı anahtar (<span class="mono">${esc(license.key)}</span>) yeni bilgisayarda programa girilerek etkinleştirilir.</li></ol></div>`,
      confirmLabel: "Bilgisayardan ayır",
      task: async () => {
        await api("release_license", { id: license.id });
        afterLicenseChange(license.id, "Lisans bilgisayardan ayrıldı.");
        return true;
      },
    });
  }
  function deleteLicense(license) {
    confirmAction({
      eyebrow: "Lisansı sil",
      title: license.customer,
      html: `<p>Bu anahtar hiç kullanılmadığı için silinebilir: <span class="mono">${esc(license.key)}</span>. Silinen anahtar bir daha çalışmaz.</p>`,
      confirmLabel: "Lisansı sil",
      danger: true,
      task: async () => {
        await api("delete_license", { id: license.id });
        afterLicenseChange(null, "Lisans silindi.");
        return true;
      },
    });
  }
  function editLicense(license) {
    const body = modal.open({
      eyebrow: "Bilgileri düzenle",
      title: license.customer,
      html: `<form class="form-grid" novalidate data-form>
        <label class="field wide"><span>Müşteri / ofis adı <span class="req">*</span></span><input name="customer" maxlength="120" value="${esc(license.customer)}" autofocus></label>
        <label class="field"><span>Yetkili kişi</span><input name="contact" maxlength="120" value="${esc(license.contact)}"></label>
        <label class="field"><span>Telefon</span><input name="phone" type="tel" maxlength="40" value="${esc(license.phone)}"></label>
        <label class="field wide"><span>E-posta</span><input name="email" type="email" maxlength="160" value="${esc(license.email)}"></label>
        <label class="check wide"><input type="checkbox" name="offline"${license.offline ? " checked" : ""}><span><b>İnternetsiz lisans</b><small>Sunucu bilgisayar internete hiç bağlanmıyorsa işaretleyin. Değişiklik programa yeni bir internetsiz kodla ulaşır.</small></span></label>
        ${mobileField(license.mobileDevices ?? MOBILE_DEFAULT)}
        <label class="field wide"><span>Not (yalnızca siz görürsünüz)</span><textarea name="note" maxlength="500" rows="3">${esc(license.note)}</textarea></label>
        <p class="form-error wide" data-error></p>
        <div class="modal-actions wide"><button type="button" class="btn btn-ghost" data-close>Vazgeç</button><button type="submit" class="btn btn-primary">Kaydet</button></div>
      </form>`,
    });
    const form = $("[data-form]", body);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const value = name => form.elements.namedItem(name).value.trim();
      if (!value("customer")) {
        $("[data-error]", form).textContent = "Müşteri / ofis adını yazın.";
        return;
      }
      const mobileDevices = mobileValue(value("mobileDevices"));
      if (mobileDevices == null) {
        $("[data-error]", form).textContent = MOBILE_ERROR;
        form.elements.namedItem("mobileDevices").focus();
        return;
      }
      const done = await run($("button[type=submit]", form), () => api("update_license", { id: license.id, customer: value("customer"), contact: value("contact"), phone: value("phone"), email: value("email"), note: value("note"), offline: form.elements.namedItem("offline").checked, mobileDevices }), $("[data-error]", form));
      if (done) afterLicenseChange(license.id, "Bilgiler kaydedildi.");
    });
  }

  function offlineCode(license) {
    const needsMachine = !license.machine;
    const body = modal.open({
      eyebrow: "İnternetsiz etkinleştirme kodu",
      title: license.customer,
      html: `${license.offline ? "" : '<div class="note warn">Bu lisans <b>internetli</b>: kodla açılan program ilk 7 gün içinde internete bağlanıp doğrulanmalıdır. Sunucu internete hiç bağlanmayacaksa önce lisansın “Bilgileri düzenle” bölümünden <b>İnternetsiz lisans</b>’ı işaretleyin.</div>'}
        <form class="form-grid" novalidate data-form>
          ${needsMachine
            ? '<label class="field wide"><span>Müşterinin kurulum kodu <span class="req">*</span></span><input name="machine" class="mono" autocomplete="off" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX" autofocus><small>Müşterinin programında Yönetim → Lisans → “İnternetsiz etkinleştirme” bölümünde yazar. Lisans bu bilgisayara bağlanır.</small></label>'
            : `<div class="field wide"><span>Bilgisayar</span><input class="mono" readonly value="${esc(installCode(license.machine))}"></div>`}
          <p class="form-error wide" data-error></p>
          <div class="modal-actions wide"><button type="button" class="btn btn-ghost" data-close>Vazgeç</button><button type="submit" class="btn btn-primary">Kodu üret</button></div>
        </form>`,
    });
    const form = $("[data-form]", body);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      let machine = license.machine;
      if (needsMachine) {
        machine = normalizeCode(form.elements.namedItem("machine").value);
        if (!machine) {
          $("[data-error]", form).textContent = "Kurulum kodu 32 karakter olmalı (8 grup). Kodu eksiksiz yazın.";
          return;
        }
      }
      const result = await run($("button[type=submit]", form), () => api("license_code", { id: license.id, machine }), $("[data-error]", form));
      if (!result) return;
      refreshView();
      $("#modalBody").innerHTML = `
        <p>Kod, <span class="mono">${esc(installCode(machine))}</span> kurulum kodlu bilgisayar içindir; başka bilgisayarda çalışmaz.</p>
        <textarea class="codebox mono" readonly aria-label="Etkinleştirme kodu">${esc(result.code)}</textarea>
        <div class="modal-actions"><button class="btn btn-ghost" type="button" data-close>Kapat</button><button class="btn btn-primary" type="button" data-copy="${esc(result.code)}" data-copy-label="Kod kopyalandı">Kodu kopyala</button></div>
        <div class="note tip"><b>Müşteri ne yapacak?</b><ol><li>Kodu müşteriye e-posta veya WhatsApp ile gönderin.</li><li>Müşteri programda <b>Yönetim → Lisans → İnternetsiz etkinleştirme</b> bölümündeki <b>Etkinleştirme kodu</b> kutusuna yapıştırır.</li><li><b>Kodu uygula</b>’ya basar; program hemen lisanslı olur.</li></ol></div>`;
      $("#modalBody .codebox").addEventListener("focus", event => event.target.select());
    });
  }

  // Yeni lisans / Lisans ver
  function licenseForm({ installation = null, bindToCode = false } = {}) {
    const fixed = Boolean(installation);
    const body = modal.open({
      eyebrow: fixed ? "Lisans ver" : "Yeni lisans",
      title: fixed ? installation.officeName || "Adı yazılmamış ofis" : "Yeni lisans oluştur",
      html: `<form class="form-grid" novalidate data-form>
        <label class="field wide"><span>Müşteri / ofis adı <span class="req">*</span></span><input name="customer" maxlength="120" value="${esc(installation?.officeName || "")}" autofocus></label>
        <label class="field"><span>Yetkili kişi</span><input name="contact" maxlength="120" value="${esc(installation?.contact || "")}"></label>
        <label class="field"><span>Telefon</span><input name="phone" type="tel" maxlength="40" value="${esc(installation?.phone || "")}"></label>
        <label class="field wide"><span>E-posta</span><input name="email" type="email" maxlength="160" value="${esc(installation?.email || "")}"></label>
        <div class="field wide"><span>Süre</span>${termField([["1y", "1 yıl"], ["2y", "2 yıl"], ["forever", "Süresiz"], ["date", "Tarih seç"]], { dateMin: ymdOf(addDays(new Date(), 1)) })}</div>
        ${fixed
          ? `<div class="field wide"><span>Bilgisayar</span><input class="mono" readonly value="${esc(installCode(installation.machine))}"><small>Lisans bu bilgisayara hemen tanımlanır; müşterinin bir şey yazması gerekmez.</small></div>`
          : `<div class="field wide"><span>Lisans hangi bilgisayar için?</span>
              <div class="radio-list">
                <label><input type="radio" name="bind" value="key"${bindToCode ? "" : " checked"}><span><b>Anahtarı müşteriye vereceğim</b><small>Müşteri anahtarı programa kendisi yazar; lisans o bilgisayara bağlanır.</small></span></label>
                <label><input type="radio" name="bind" value="machine"${bindToCode ? " checked" : ""}><span><b>Kurulum kodunu biliyorum</b><small>Lisans hemen o bilgisayara tanımlanır. Kurulum kodu müşterinin programında Yönetim → Lisans ekranında yazar.</small></span></label>
              </div>
              <input name="machine" class="mono" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX" autocomplete="off" spellcheck="false" aria-label="Kurulum kodu"${bindToCode ? "" : " hidden"}>
            </div>`}
        <label class="check wide"><input type="checkbox" name="offline"><span><b>İnternetsiz lisans</b><small>Yalnızca sunucu bilgisayar internete hiç bağlanmıyorsa işaretleyin. Programa anahtarla değil, internetsiz kodla girilir ve uzaktan engellenemez.</small></span></label>
        ${mobileField(MOBILE_DEFAULT)}
        <label class="field wide"><span>Not (yalnızca siz görürsünüz)</span><textarea name="note" maxlength="500" rows="2"></textarea></label>
        <p class="form-error wide" data-error></p>
        <div class="modal-actions wide"><button type="button" class="btn btn-ghost" data-close>Vazgeç</button><button type="submit" class="btn btn-primary">${fixed ? "Lisansı ver" : "Lisansı oluştur"}</button></div>
      </form>`,
    });
    const form = $("[data-form]", body);
    const field = name => form.elements.namedItem(name);
    const compute = () => {
      const term = field("term").value;
      if (term === "forever") return { ok: true, value: null };
      if (term === "date") return field("date").value ? { ok: true, value: endOfDay(field("date").value) } : { ok: false };
      return { ok: true, value: endOfDay(addMonthsYmd(ymdOf(new Date()), term === "2y" ? 24 : 12)) };
    };
    const update = () => {
      field("date").hidden = field("term").value !== "date";
      if (!fixed) field("machine").hidden = field("bind").value !== "machine";
      const result = compute();
      $("[data-preview]", form).textContent = !result.ok ? "Bir tarih seçin." : result.value ? `Bitiş: ${fmtDate(result.value)}` : "Süresiz lisans";
    };
    form.addEventListener("change", update);
    update();
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const error = $("[data-error]", form);
      const customer = field("customer").value.trim();
      if (!customer) {
        error.textContent = "Müşteri / ofis adını yazın.";
        field("customer").focus();
        return;
      }
      const term = compute();
      if (!term.ok) {
        error.textContent = "Bitiş için bir tarih seçin.";
        return;
      }
      let machine = fixed ? installation.machine : null;
      if (!fixed && field("bind").value === "machine") {
        machine = normalizeCode(field("machine").value);
        if (!machine) {
          error.textContent = "Kurulum kodu 32 karakter olmalı (8 grup). Müşterinin programında Yönetim → Lisans ekranında yazar.";
          field("machine").focus();
          return;
        }
      }
      const mobileDevices = mobileValue(field("mobileDevices").value);
      if (mobileDevices == null) {
        error.textContent = MOBILE_ERROR;
        field("mobileDevices").focus();
        return;
      }
      const result = await run($("button[type=submit]", form), () => api("create_license", {
        customer,
        contact: field("contact").value.trim(),
        phone: field("phone").value.trim(),
        email: field("email").value.trim(),
        note: field("note").value.trim(),
        expiresAt: term.value,
        offline: field("offline").checked,
        mobileDevices,
        machine,
      }), error);
      if (!result) return;
      refreshView();
      showLicenseCreated(result.license);
    });
  }

  function showLicenseCreated(license) {
    const bound = Boolean(license.machine);
    const message = bound
      ? `Destek Ofis lisansınız tanımlandı. Programda Yönetim → Lisans bölümündeki "Şimdi doğrula" düğmesine basmanız yeterli (en geç 12 saat içinde kendiliğinden de geçer).\nLisans anahtarınız (program yeniden kurulursa gerekir): ${license.key}\nSorunuz olursa: ${SUPPORT_PHONE}`
      : `Destek Ofis lisans anahtarınız: ${license.key}\nProgramda Yönetim → Lisans bölümündeki "Lisans anahtarı" kutusuna yazıp "Lisansı etkinleştir" düğmesine basın.\nSorunuz olursa: ${SUPPORT_PHONE}`;
    const body = modal.open({
      eyebrow: "Lisans hazır",
      title: license.customer,
      html: `
        <div class="keybox"><span class="mono">${esc(license.key)}</span><button class="btn btn-primary btn-sm" type="button" data-copy="${esc(license.key)}" data-copy-label="Anahtar kopyalandı">Anahtarı kopyala</button></div>
        ${license.offline
          ? `<div class="note warn"><b>İnternetsiz lisans.</b> Programa anahtarla değil, internetsiz etkinleştirme koduyla girilir. ${bound ? "Kodu şimdi üretebilirsiniz." : "Kod üretmek için müşterinin kurulum kodu gerekir."}</div>`
          : bound
            ? `<div class="note tip"><b>Lisans bu bilgisayara tanımlandı (<span class="mono">${esc(installCode(license.machine))}</span>).</b> Program internete bağlıysa en geç 12 saat içinde kendiliğinden lisanslı olur. Hemen geçmesi için müşteriden programda <b>Yönetim → Lisans → “Şimdi doğrula”</b> düğmesine basmasını isteyin. Anahtarı da saklayın: program yeniden kurulursa bu anahtar girilir.</div>`
            : '<div class="note tip">Bu anahtarı müşteriye iletin. Müşteri programda <b>Yönetim → Lisans</b> bölümündeki <b>Lisans anahtarı</b> kutusuna yazıp <b>Lisansı etkinleştir</b>’e basar. Anahtar, ilk girildiği bilgisayara bağlanır.</div>'}
        <div class="modal-actions">
          ${license.offline ? "" : `<button class="btn btn-ghost" type="button" data-copy="${esc(message)}" data-copy-label="Mesaj kopyalandı">Müşteriye mesajı kopyala</button>`}
          <button class="btn btn-ghost" type="button" data-do="open">Lisansı aç</button>
          ${license.offline ? '<button class="btn btn-primary" type="button" data-do="code">İnternetsiz kod üret</button>' : '<button class="btn btn-primary" type="button" data-close>Tamam</button>'}
        </div>`,
    });
    $(".modal-actions", body).addEventListener("click", event => {
      const button = event.target.closest("[data-do]");
      const action = button?.dataset.do;
      if (action === "open") waiting(button, openLicense(license.id));
      else if (action === "code") offlineCode(license);
    });
  }

  // ---------- e-Belge Kullanımı (EDM iş ortaklığı) ----------
  // Program her lisans doğrulamasında son 3 ayın ay × ortam başına TOPLAM e-Belge sayılarını gönderir (belge içeriği gelmez).
  // Ay sonunda EDM'nin raporuyla karşılaştırmak için: ofis × ay, e-Fatura / e-Arşiv / e-SMM / Toplam ve alt TOPLAM satırı.
  const EDOC_ENVS = [["live", "Canlı"], ["test", "Test"]];
  const monthFormat = new Intl.DateTimeFormat("tr-TR", { timeZone: "UTC", month: "long", year: "numeric" });
  const fmtMonth = ym => {
    const [y, m] = String(ym || "").split("-").map(Number);
    if (!y || !m) return "—";
    const text = monthFormat.format(new Date(Date.UTC(y, m - 1, 1)));
    return text.charAt(0).toLocaleUpperCase("tr-TR") + text.slice(1);
  };
  function edocTableHtml(items) {
    const { all, unlicensed } = edocTotals(items);
    const num = value => `<td class="num">${esc(fmtInt(value))}</td>`;
    const body = items.map(item => `<tr>
        <td><b>${esc(item.officeName || "Adı Yazılmamış Ofis")}</b><span class="sub mono">${esc(installCode(item.machine))}</span>${hasLicense(item) ? "" : '<span class="sub">Bu Bilgisayarda Lisans Yok</span>'}</td>
        <td>${esc(fmtMonth(item.month))}</td>
        ${num(item.efatura)}${num(item.earsiv)}${num(item.esmm)}<td class="num"><b>${esc(fmtInt(item.total))}</b></td>
        <td><span class="sub">${esc(fmtDateTime(item.updatedAt))}</span><span class="sub">${item.version ? `Sürüm ${esc(item.version)}` : ""}</span></td>
      </tr>`).join("");
    const totalRow = (label, sum) => `<tr><td>${label}</td><td>${esc(fmtInt(sum.count))} satır</td>${num(sum.efatura)}${num(sum.earsiv)}${num(sum.esmm)}<td class="num"><b>${esc(fmtInt(sum.total))}</b></td><td></td></tr>`;
    return `<div class="table-wrap"><table class="usage-table">
      <thead><tr><th>Ofis</th><th>Ay</th><th class="num">e-Fatura</th><th class="num">e-Arşiv</th><th class="num">e-SMM</th><th class="num">Toplam</th><th>Son Bildirim</th></tr></thead>
      <tbody>${body}</tbody>
      <tfoot>${totalRow("TOPLAM", all)}${unlicensed.count ? totalRow("Bunun Lisansı Olmayan Bilgisayarları", unlicensed) : ""}</tfoot>
    </table></div>`;
  }
  async function renderEdocUsage(content, current) {
    const { env, month } = state.edoc;
    const data = await api("edoc_usage", { env, month: month || null });
    if (!current()) return;
    const months = Array.isArray(data.months) ? data.months : [];
    const items = Array.isArray(data.items) ? data.items : [];
    content.innerHTML = `
      <div class="page-head"><div><h1>e-Belge Kullanımı</h1><p>Ofislerin EDM'ye gönderdiği e-Fatura, e-Arşiv ve e-SMM adetleri (ay ve tür bazında sayı; belge içeriği gelmez). Program her lisans doğrulamasında son 3 ayın toplamını yeniden bildirir. Ay sonunda EDM'nin raporuyla karşılaştırın.</p></div></div>
      <div class="toolbar">
        <div class="chips" role="group" aria-label="Ortam">${EDOC_ENVS.map(([key, label]) => `<button type="button" class="chip${key === data.env ? " on" : ""}" data-edoc-env="${key}">${esc(label)}</button>`).join("")}</div>
        <label class="field field-inline"><span>Ay</span><select id="edocMonth" aria-label="Ay">
          <option value="">Tüm Aylar</option>
          ${months.map(ym => `<option value="${esc(ym)}"${ym === data.month ? " selected" : ""}>${esc(fmtMonth(ym))}</option>`).join("")}
        </select></label>
      </div>
      ${items.length ? edocTableHtml(items) : `<div class="empty">${months.length ? "Bu ay için bildirim yok." : `${data.env === "test" ? "Test" : "Canlı"} ortamında henüz e-Belge kullanımı bildirilmedi. Bildirim 2.4.7 ve sonraki sürümlerden, lisans doğrulamasıyla gelir.`}</div>`}
      <p class="muted infra-foot">Sayılar programın bildirdiği toplamlardır; EDM'nin kabul ettiği gönderimler sayılır (yeniden deneme, durum sorgusu ve iptal sayıyı artırmaz). EDM portalından doğrudan kesilen belgeler ve 2.4.7 öncesi sürümler bildirilmez.</p>`;
    $$("[data-edoc-env]", content).forEach(chip =>
      chip.addEventListener("click", () => {
        if (state.edoc.env === chip.dataset.edocEnv) return;
        state.edoc = { env: chip.dataset.edocEnv, month: "" };
        refreshView();
      }),
    );
    $("#edocMonth", content).addEventListener("change", event => {
      state.edoc.month = event.target.value;
      refreshView();
    });
  }

  // ---------- Hareketler ----------
  async function renderEvents(content, current) {
    const items = (await api("events", { limit: EVENT_LIMIT })).items;
    if (!current()) return;
    const now = new Date();
    const rows = groupEvents(items, { now, window: true });
    content.innerHTML = `
      <div class="page-head"><div><h1>Hareketler</h1><p>Son 2 ayın denemeleri, lisans işlemleri, uyarıları ve operatör girişleri. En yeni en üstte; tekrar eden uyarı ilk görüldüğü günün sırasında durur.</p></div></div>
      <div class="toolbar"><div class="chips" role="group" aria-label="Süzgeç">${chipsHtml(EVENT_FILTERS, state.filters.hareketler, rows.map(row => row.events[0]))}</div></div>
      <section class="card"><div class="timeline" id="eventList"></div>${limitReached(items, now) ? '<p class="faint" id="eventNote">Son 1.000 kayıt gösteriliyor; daha eski hareketler bu listede yok.</p>' : ""}</section>`;
    const draw = () => {
      const test = EVENT_FILTERS.find(([key]) => key === state.filters.hareketler)?.[2] || (() => true);
      const shown = rows.filter(row => test(row.events[0]));
      $("#eventList", content).innerHTML = shown.length ? shown.map(row => eventRow(row)).join("") : '<p class="faint">Bu süzgece uyan hareket yok.</p>';
    };
    $$(".chip", content).forEach(chip =>
      chip.addEventListener("click", () => {
        state.filters.hareketler = chip.dataset.filterKey;
        $$(".chip", content).forEach(other => other.classList.toggle("on", other === chip));
        draw();
      }),
    );
    draw();
  }

  // ---------- Ayarlar ----------
  async function renderSettings(content, current) {
    if (!state.session) state.session = (await api("me")).session;
    if (!current()) return;
    content.innerHTML = `
      <div class="page-head"><div><h1>Ayarlar</h1><p>Operatör parolası ve lisans servisinin durumu.</p></div></div>
      <div class="settings-grid">
        <section class="card">
          <h2>Parolayı değiştir</h2>
          <p class="muted">Yeni parola en az 8 karakter olmalı. Değiştirince diğer cihazlardaki oturumlar kapanır; bu oturum açık kalır.</p>
          <form id="passwordForm" novalidate>
            <label class="field"><span>Mevcut parola</span><input type="password" name="current" autocomplete="current-password"></label>
            <label class="field"><span>Yeni parola</span><input type="password" name="next" autocomplete="new-password" minlength="8"></label>
            <label class="field"><span>Yeni parola (tekrar)</span><input type="password" name="again" autocomplete="new-password" minlength="8"></label>
            <p class="form-error" data-error></p>
            <div><button class="btn btn-primary" type="submit">Parolayı değiştir</button></div>
          </form>
        </section>
        <section class="card">
          <h2>Altyapı kotaları</h2>
          <p class="muted">Özet'teki Altyapı limitleri kartları bu kotalara göre yüzde hesaplar. Planınız değişirse buradan güncelleyin. Varsayılanlar: Vercel Hobby (1.000.000 çağrı, 100 GB) ve Supabase Free (500 MB, 5 GB).</p>
          <form id="infraForm" novalidate>
            <div class="form-grid">
              <label class="field"><span>Vercel fonksiyon çağrısı (aylık)</span><input name="vercelRequests" inputmode="numeric"></label>
              <label class="field"><span>Vercel veri aktarımı (GB, aylık)</span><input name="vercelTransferGb" inputmode="decimal"></label>
              <label class="field"><span>Supabase veritabanı (MB)</span><input name="supabaseDbMb" inputmode="numeric"></label>
              <label class="field"><span>Supabase egress (GB, aylık)</span><input name="supabaseEgressGb" inputmode="decimal"></label>
              <label class="field"><span>Dönem başlangıç günü (1–28)</span><input name="cycleDay" inputmode="numeric"><small>Vercel ve Supabase faturalama döngüsünün başladığı gün.</small></label>
            </div>
            <p class="form-error" data-error></p>
            <div><button class="btn btn-primary" type="submit">Kotaları kaydet</button></div>
          </form>
        </section>
        <section class="card">
          <h2>Lisans servisi</h2>
          <div class="status-list" id="serviceStatus"><p class="faint">Denetleniyor…</p></div>
          <div class="note">Programlar lisans servisine şu adresten bağlanır:<br><span class="mono">${esc(location.origin)}/api/lisans</span></div>
          <p class="muted">Bu oturum ${esc(fmtDateTime(state.session?.expiresAt))} tarihinde kendiliğinden kapanır.</p>
        </section>
      </div>`;
    const form = $("#passwordForm", content);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const value = name => form.elements.namedItem(name).value;
      const error = $("[data-error]", form);
      if (!value("current")) {
        error.textContent = "Mevcut parolayı yazın."; // boş kutu yanlış deneme sayılmasın
        return;
      }
      if (value("next").length < 8) {
        error.textContent = "Yeni parola en az 8 karakter olmalı.";
        return;
      }
      if (value("next") !== value("again")) {
        error.textContent = "Yeni parolalar aynı değil.";
        return;
      }
      const done = await run($("button[type=submit]", form), () => api("change_password", { current: value("current"), next: value("next") }), error);
      form.reset(); // parola, sonuç ne olursa olsun kutularda kalmaz
      if (done) toast("Parola değiştirildi.");
    });
    const infraForm = $("#infraForm", content);
    const KEYS = ["vercelRequests", "vercelTransferGb", "supabaseDbMb", "supabaseEgressGb", "cycleDay"];
    loadInfra().then(data => {
      for (const key of KEYS) infraForm.elements.namedItem(key).value = String(data.limits?.[key] ?? "").replace(".", ",");
    }).catch(() => {});
    infraForm.addEventListener("submit", async event => {
      event.preventDefault();
      const error = $("[data-error]", infraForm);
      const args = {};
      for (const key of KEYS) {
        const raw = infraForm.elements.namedItem(key).value.trim().replace(/\./g, "").replace(",", ".");
        const value = Number(raw);
        if (!raw || !Number.isFinite(value) || value <= 0) {
          error.textContent = "Tüm kotalar sıfırdan büyük bir sayı olmalı.";
          return;
        }
        args[key] = value;
      }
      const done = await run($("button[type=submit]", infraForm), () => api("update_infra_limits", args), error);
      if (done) {
        state.infra = null;
        loadInfra().catch(() => {});
        toast("Kotalar kaydedildi.");
      }
    });
    const box = $("#serviceStatus", content);
    try {
      const status = await (await fetch("/api/lisans/v1/durum", { cache: "no-store" })).json();
      const line = (label, ok, text) => `<div><span>${esc(label)}</span><span class="pill ${ok ? "ok" : "bad"}">${esc(text)}</span></div>`;
      box.innerHTML = [
        line("Lisans servisi", status.ok, status.ok ? "Çalışıyor" : "Sorun var"),
        line("İmza anahtarı", status.signer, status.signer ? `Yüklü (${status.keyId})` : "Yüklenemedi"),
        line("Veritabanı", status.db, status.db ? "Bağlı" : "Ulaşılamıyor"),
      ].join("");
    } catch {
      box.innerHTML = '<p class="form-error">Servis durumu alınamadı.</p>';
    }
  }

  // ---------- Açılış ----------
  (async () => {
    const loggedOut = location.search === LOGGED_OUT;
    if (loggedOut) history.replaceState(null, "", location.pathname);
    try {
      state.session = (await api("me", {}, {}, { quiet: true })).session;
      showApp();
    } catch {
      showLogin(loggedOut ? "Çıkış yaptınız." : "");
    }
  })();
})();
