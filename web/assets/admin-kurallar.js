/* Destek Ofis — Operatör Merkezi'nin gösterim kuralları.
 * Yalnız EKRANDA neyin nasıl gösterileceğini hesaplar; hiçbir kaydı silmez, belgeye ve ağa dokunmaz, girdisini değiştirmez.
 * Gün hesabı İstanbul takvimiyledir (Türkiye yıl boyu UTC+3); tarayıcının saat dilimi sonucu etkilemez. */
(() => {
  "use strict";

  const EVENT_LIMIT = 1000; // sunucunun bir istekte verdiği en çok hareket
  const OVERVIEW_ROWS = 12;
  const KEEP_MONTHS = 2;
  const GROUP_GAP_DAYS = 7;
  const DAY = 86_400_000;
  // Her gün yinelenebilen uyarılar. Bu liste KAPALIDIR: başka hiçbir tür birleştirilmez.
  const GROUPED_TYPES = new Set(["license.stop_sent", "check.unknown", "license.rejected", "license.not_found", "trial.repeated"]);
  // Özet'in 'Son hareketler' kutusunda gösterilmeyen türler (veritabanındaki 'recent' listesiyle aynı).
  const OVERVIEW_SKIPPED = new Set(["operator.login", "operator.logout", "check.unknown", "trial.repeated", "license.reactivated"]);
  // Kişisel bilgiler silinince programın kendisinin yazdığı not; operatörün notu sayılmaz.
  const FORGOTTEN_NOTE = /^Kişisel bilgiler silindi \(KVKK\) · \d{2}\.\d{2}\.\d{4}$/;

  const text = value => String(value ?? "").trim();
  const timeOf = value => new Date(value).getTime();
  const ymdIstanbul = value => new Date(timeOf(value) + 3 * 3_600_000).toISOString().slice(0, 10);

  function addMonthsYmd(ymd, months) {
    const [year, month, day] = ymd.split("-").map(Number);
    const lastDay = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
    return new Date(Date.UTC(year, month - 1 + months, Math.min(day, lastDay))).toISOString().slice(0, 10);
  }
  const twoMonthsPassed = (value, now) => Boolean(value) && ymdIstanbul(now) >= addMonthsYmd(ymdIstanbul(value), KEEP_MONTHS);

  // ---------- Kurulumlar ----------
  function isHiddenTrial(item, now) {
    if (item.state !== "trial_expired") return false;
    if ([item.officeName, item.contact, item.phone, item.email].some(text)) return false;
    const note = text(item.note);
    if (note && !FORGOTTEN_NOTE.test(note)) return false;
    return twoMonthsPassed(item.trial?.expiresAt, now);
  }
  function splitInstallations(items, now) {
    const visible = [];
    const hidden = [];
    for (const item of items) (isHiddenTrial(item, now) ? hidden : visible).push(item);
    return { visible, hidden };
  }
  function overviewCounts(items, now) {
    const { visible } = splitInstallations(items, now);
    const count = test => visible.filter(test).length;
    const inState = state => count(item => item.state === state);
    return {
      installations: visible.length,
      seenLast7Days: count(item => item.lastSeen && timeOf(item.lastSeen) > now.getTime() - 7 * DAY),
      trial: inState("trial"),
      trialEndingSoon: count(item => item.state === "trial" && item.trial?.expiresAt && timeOf(item.trial.expiresAt) <= now.getTime() + 7 * DAY),
      trialExpired: inState("trial_expired"),
      licensed: inState("licensed"),
      licenseExpired: inState("license_expired"),
      blocked: inState("blocked"),
    };
  }
  // Telefonu da e-postası da olmayan DENEME aranamaz: satır olmaz, sayılır. Lisanslı müşteri her durumda satırdır.
  function splitAttention(items) {
    const rows = items.filter(item => !item.kind.startsWith("trial") || text(item.phone) || text(item.email));
    return { rows, missing: items.length - rows.length };
  }

  // ---------- Hareketler ----------
  const groupKey = event => JSON.stringify([event.type, event.machine, event.licenseId ?? null, event.detail?.reason ?? null]);
  const daysBetween = (older, newer) => (Date.parse(ymdIstanbul(newer)) - Date.parse(ymdIstanbul(older))) / DAY;

  // Satır: { type, events (en yeni önce), count, first, last, older }. Önce BÜTÜN kayıtlar gruplanır, sonra pencere uygulanır;
  // böylece iki aydan uzun süren uyarı "older" olarak bilinir. Satır, ilk kaydının gününün sırasında durur.
  function groupEvents(items, { now, window }) {
    const newestFirst = items.map((event, index) => ({ event, index })).sort((a, b) => timeOf(b.event.at) - timeOf(a.event.at) || a.index - b.index);
    const groups = [];
    const open = new Map();
    for (const entry of newestFirst) {
      const key = GROUPED_TYPES.has(entry.event.type) && entry.event.machine ? groupKey(entry.event) : null;
      const group = key && open.get(key);
      if (group && daysBetween(entry.event.at, group.at(-1).event.at) <= GROUP_GAP_DAYS) group.push(entry);
      else {
        const started = [entry];
        groups.push(started);
        if (key) open.set(key, started);
      }
    }
    const rows = [];
    for (const group of groups) {
      const kept = window ? group.filter(({ event }) => !twoMonthsPassed(event.at, now)) : group;
      if (!kept.length) continue;
      const oldest = kept.at(-1);
      rows.push({
        index: oldest.index,
        row: { type: oldest.event.type, events: kept.map(({ event }) => event), count: kept.length, first: oldest.event.at, last: kept[0].event.at, older: kept.length < group.length },
      });
    }
    return rows.sort((a, b) => timeOf(b.row.first) - timeOf(a.row.first) || a.index - b.index).map(({ row }) => row);
  }
  const overviewEvents = (items, now) => groupEvents(items.filter(event => !OVERVIEW_SKIPPED.has(event.type)), { now, window: true }).slice(0, OVERVIEW_ROWS);
  // Sunucu sınırı iki ayı doldurmadan kestiyse liste eksiktir; ekranda söylenir.
  function limitReached(items, now) {
    if (items.length < EVENT_LIMIT) return false;
    const oldest = items.reduce((min, event) => (timeOf(event.at) < timeOf(min.at) ? event : min));
    return !twoMonthsPassed(oldest.at, now);
  }

  // ---------- e-Belge Kullanımı ----------
  // Toplam satırı bütün ofisleri, alt satır bunların lisansı olmayanlarını sayar; hiçbir ofis listeden düşmez.
  const hasLicense = item => Boolean(text(item.licenseKey));
  function edocTotals(items) {
    const total = list => ({ count: list.length, ...Object.fromEntries(["efatura", "earsiv", "esmm", "total"].map(key => [key, list.reduce((sum, item) => sum + (Number(item[key]) || 0), 0)])) });
    return { all: total(items), unlicensed: total(items.filter(item => !hasLicense(item))) };
  }

  globalThis.OperatorKurallari = Object.freeze({ hasLicense, edocTotals, EVENT_LIMIT, ymdIstanbul, addMonthsYmd, twoMonthsPassed, isHiddenTrial, splitInstallations, overviewCounts, splitAttention, groupEvents, overviewEvents, limitReached });
})();
