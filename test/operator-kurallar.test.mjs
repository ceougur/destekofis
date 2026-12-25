// Operatör Merkezi'nin gösterim kuralları (web/assets/admin-kurallar.js): iki ay sınırı, eski denemelerin gizlenmesi,
// tekrar eden uyarıların tek satıra inmesi, özet kutuları. Beklenen sayılar iş emrinin kabul hücrelerinden yazılmıştır.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";

await import("../web/assets/admin-kurallar.js");
const K = globalThis.OperatorKurallari;

const NOW = new Date("2027-02-10T12:00:00+03:00");
const DAY = 86_400_000;
const M1 = "a".repeat(32);
const M2 = "b".repeat(32);
const iso = text => new Date(text).toISOString();
let serial = 0;
const event = (at, type = "license.stop_sent", extra = {}) => ({ id: ++serial, at: iso(at), type, actor: "program", machine: M1, licenseId: "L-1", ip: null, detail: {}, officeName: "Deneme Bürosu", ...extra });
// Sunucunun verdiği sıra: yeni → eski.
const feed = (...items) => items.flat().sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
const daily = (year, month, from, to, type, extra) => Array.from({ length: to - from + 1 }, (_, i) => event(`${year}-${month}-${String(from + i).padStart(2, "0")}T09:00:00+03:00`, type, extra));
const summary = row => [row.type, row.count, K.ymdIstanbul(row.first), K.ymdIstanbul(row.last), row.older];
const install = (extra = {}) => ({ machine: M1, officeName: "", contact: "", phone: "", email: "", note: "", version: "2.5.3", lastSeen: iso("2026-12-01T10:00:00+03:00"), trial: { expiresAt: iso("2026-12-05T10:00:00+03:00") }, license: null, state: "trial_expired", ...extra });
const freeze = value => {
  if (value && typeof value === "object") Object.values(value).forEach(freeze);
  return Object.freeze(value);
};

const systemTz = process.env.TZ;
afterEach(() => {
  if (systemTz === undefined) delete process.env.TZ;
  else process.env.TZ = systemTz;
});

test("çıktı tek, dondurulmuş nesne; adlar kesin", () => {
  assert.ok(Object.isFrozen(K));
  assert.deepEqual(Object.keys(K).sort(), ["EVENT_LIMIT", "addMonthsYmd", "edocTotals", "groupEvents", "hasLicense", "isHiddenTrial", "limitReached", "overviewCounts", "overviewEvents", "splitAttention", "splitInstallations", "twoMonthsPassed", "ymdIstanbul"]);
  assert.equal(K.EVENT_LIMIT, 1000);
});

test("İstanbul günü ve ay ekleme (ay sonu, artık yıl)", () => {
  assert.equal(K.ymdIstanbul("2026-12-10T20:59:59Z"), "2026-12-10");
  assert.equal(K.ymdIstanbul("2026-12-10T21:00:00Z"), "2026-12-11");
  assert.equal(K.ymdIstanbul(new Date("2026-12-31T21:30:00Z")), "2027-01-01");
  assert.equal(K.addMonthsYmd("2026-12-31", 2), "2027-02-28");
  assert.equal(K.addMonthsYmd("2027-12-31", 2), "2028-02-29");
  assert.equal(K.addMonthsYmd("2027-08-31", 1), "2027-09-30");
  assert.equal(K.addMonthsYmd("2026-10-15", 2), "2026-12-15");
  assert.equal(K.addMonthsYmd("2026-11-30", 2), "2027-01-30");
  assert.equal(K.addMonthsYmd("2027-01-31", 1), "2027-02-28");
  assert.equal(K.addMonthsYmd("2027-08-31", 6), "2028-02-29");
  assert.equal(K.addMonthsYmd("2028-02-29", 12), "2029-02-28");
});

test("lisans süresi aynı ay kuralıyla uzar: sayfada bilgisayarın saatiyle ay ekleyen hesap yok", () => {
  const code = readFileSync(new URL("../web/assets/admin.js", import.meta.url), "utf8").split(/\r?\n/).filter(line => !line.trim().startsWith("//")).join("\n");
  assert.equal(code.includes("setMonth("), false, "setMonth( taşan günü sonraki aya kaydırır");
  assert.equal(code.split("addMonthsYmd(").length - 1, 2, "Süreyi değiştir ve Yeni lisans");
});

test("iki ay doldu: gün sınırı, ay sonu, boş değer (hücre 8, 9, 10)", () => {
  assert.equal(K.twoMonthsPassed(iso("2026-12-11T00:30:00+03:00"), NOW), false);
  assert.equal(K.twoMonthsPassed(iso("2026-12-10T23:30:00+03:00"), NOW), true);
  assert.equal(K.twoMonthsPassed(iso("2026-12-09T12:00:00+03:00"), NOW), true);
  const end = iso("2026-12-31T23:59:59+03:00");
  assert.equal(K.twoMonthsPassed(end, new Date("2027-02-27T23:59:00+03:00")), false);
  assert.equal(K.twoMonthsPassed(end, new Date("2027-02-28T00:01:00+03:00")), true);
  // Bugünün günü de İstanbul günüdür: UTC'de hâlâ 9 Şubat.
  assert.equal(K.twoMonthsPassed(iso("2026-12-10T12:00:00+03:00"), new Date("2027-02-10T00:30:00+03:00")), true);
  for (const empty of [null, undefined, ""]) assert.equal(K.twoMonthsPassed(empty, NOW), false);
});

test("eski deneme gizlenir: dört alan boş, not yok, iki ay dolmuş (hücre 9, 10, 11)", () => {
  const until = at => install({ trial: { expiresAt: iso(at) } });
  assert.equal(K.isHiddenTrial(until("2026-12-11T00:30:00+03:00"), NOW), false);
  assert.equal(K.isHiddenTrial(until("2026-12-10T23:30:00+03:00"), NOW), true);
  assert.equal(K.isHiddenTrial(until("2026-12-09T12:00:00+03:00"), NOW), true);
  assert.equal(K.isHiddenTrial(until("2026-12-31T23:59:59+03:00"), new Date("2027-02-27T12:00:00+03:00")), false);
  assert.equal(K.isHiddenTrial(until("2026-12-31T23:59:59+03:00"), new Date("2027-02-28T12:00:00+03:00")), true);
  for (const field of ["officeName", "contact", "phone", "email", "note"]) {
    assert.equal(K.isHiddenTrial(install({ [field]: "x" }), NOW), false, field);
    assert.equal(K.isHiddenTrial(install({ [field]: "  " }), NOW), true, `${field} yalnız boşluk`);
    assert.equal(K.isHiddenTrial(install({ [field]: null }), NOW), true, `${field} yok`);
  }
  for (const state of ["trial", "licensed", "license_expired", "blocked", "none"]) assert.equal(K.isHiddenTrial(install({ state }), NOW), false, state);
  assert.equal(K.isHiddenTrial(install({ trial: null }), NOW), false);
  assert.equal(K.isHiddenTrial(install({ note: "Kişisel bilgiler silindi (KVKK) · 05.01.2027" }), NOW), true);
  assert.equal(K.isHiddenTrial(install({ note: " Kişisel bilgiler silindi (KVKK) · 05.01.2027 " }), NOW), true);
  assert.equal(K.isHiddenTrial(install({ note: "Kişisel bilgiler silindi (KVKK) · 05.01.2027 Mart'ta aranacak" }), NOW), false);
  assert.equal(K.isHiddenTrial(install({ note: "Arandı. Kişisel bilgiler silindi (KVKK) · 05.01.2027" }), NOW), false);
});

test("listeyi ayırma: sıra korunur, girdi değişmez", () => {
  const items = freeze([install({ machine: "1", officeName: "A" }), install({ machine: "2" }), install({ machine: "3", state: "licensed" }), install({ machine: "4" })]);
  const { visible, hidden } = K.splitInstallations(items, NOW);
  assert.deepEqual(visible.map(item => item.machine), ["1", "3"]);
  assert.deepEqual(hidden.map(item => item.machine), ["2", "4"]);
});

test("özet kutuları gizlenenler hariç sayılır (hücre 12)", () => {
  const at = ms => new Date(NOW.getTime() + ms).toISOString();
  const items = freeze([
    install(), // gizli
    install({ lastSeen: at(-DAY) }), // gizli: son bağlantısı da sayılmaz
    install({ officeName: "Eski Ama Adlı" }),
    install({ trial: { expiresAt: iso("2027-02-01T10:00:00+03:00") } }),
    install({ state: "trial", trial: { expiresAt: at(7 * DAY) }, lastSeen: at(-7 * DAY + 1000) }),
    install({ state: "trial", trial: { expiresAt: at(7 * DAY + 1000) }, lastSeen: at(-7 * DAY) }),
    install({ state: "licensed", lastSeen: at(-1000) }),
    install({ state: "license_expired", lastSeen: null }),
    install({ state: "blocked" }),
    install({ state: "none", trial: null }),
  ]);
  assert.deepEqual(K.overviewCounts(items, NOW), { installations: 8, seenLast7Days: 2, trial: 2, trialEndingSoon: 1, trialExpired: 2, licensed: 1, licenseExpired: 1, blocked: 1 });
  assert.equal(K.overviewCounts(items, NOW).trialExpired, K.splitInstallations(items, NOW).visible.filter(item => item.state === "trial_expired").length);
  assert.deepEqual(K.overviewCounts([], NOW), { installations: 0, seenLast7Days: 0, trial: 0, trialEndingSoon: 0, trialExpired: 0, licensed: 0, licenseExpired: 0, blocked: 0 });
});

test("aranması gerekenler: iletişimi olmayan DENEME sayıya iner, lisans satır kalır (hücre 15)", () => {
  const base = { machine: M1, officeName: "", contact: "", phone: "", email: "", date: NOW.toISOString() };
  const items = freeze([
    { ...base, kind: "trial_ending" },
    { ...base, kind: "trial_ending", phone: "0500 000 00 01" },
    { ...base, kind: "trial_expired", email: "ornek@example.com" },
    { ...base, kind: "trial_expired", phone: "  ", email: null, officeName: "Adı Var", contact: "Kişi Var" },
    { ...base, kind: "license_ending" },
    { ...base, kind: "license_expired" },
  ]);
  const { rows, missing } = K.splitAttention(items);
  assert.deepEqual(rows, [items[1], items[2], items[4], items[5]]);
  assert.equal(missing, 2);
});

test("on günlük uyarı tek satır, ilk günün sırasında (hücre 1)", () => {
  const items = freeze(feed(daily(2027, "02", 1, 10), event("2027-02-04T15:00:00+03:00", "license.created"), event("2027-02-08T15:00:00+03:00", "trial.started")));
  const rows = K.groupEvents(items, { now: NOW, window: true });
  assert.deepEqual(rows.map(summary), [
    ["trial.started", 1, "2027-02-08", "2027-02-08", false],
    ["license.created", 1, "2027-02-04", "2027-02-04", false],
    ["license.stop_sent", 10, "2027-02-01", "2027-02-10", false],
  ]);
  assert.deepEqual(Object.keys(rows[0]).sort(), ["count", "events", "first", "last", "older", "type"]);
  assert.deepEqual(rows[2].events, items.filter(item => item.type === "license.stop_sent"), "kayıtların kendisi, en yeni önce");
});

test("anahtar: bilgisayar, lisans, neden (hücre 2)", () => {
  const pair = (type, a, b) => K.groupEvents(feed(event("2027-02-01T09:00:00+03:00", type, a), event("2027-02-02T09:00:00+03:00", type, b), event("2027-02-03T09:00:00+03:00", type, a), event("2027-02-04T09:00:00+03:00", type, b)), { now: NOW, window: true }).map(row => row.count);
  assert.deepEqual(pair("license.stop_sent", { machine: M1 }, { machine: M2 }), [2, 2]);
  assert.deepEqual(pair("license.stop_sent", { licenseId: "L-1" }, { licenseId: "L-2" }), [2, 2]);
  assert.deepEqual(pair("license.rejected", { detail: { reason: "expired" } }, { detail: { reason: "in_use" } }), [2, 2]);
  assert.deepEqual(pair("license.not_found", { detail: { keyEnd: "AAAA" } }, { detail: { keyEnd: "BBBB" } }), [4], "anahtarın sonu gruplamayı bölmez");
});

test("yalnız kapalı listedeki türler, yalnız bilgisayarı dolu kayıtlar birleşir (hücre 3)", () => {
  const two = (type, extra) => K.groupEvents(feed(daily(2027, "02", 1, 2, type, extra)), { now: NOW, window: true }).length;
  for (const type of ["license.stop_sent", "check.unknown", "license.rejected", "license.not_found", "trial.repeated"]) {
    assert.equal(two(type), 1, type);
    assert.equal(two(type, { machine: null }), 2, `${type} bilgisayarsız`);
  }
  for (const type of ["license.extended", "license.created", "license.reactivated", "license.updated", "trial.started", "trial.extended", "trial.rate_limited", "operator.login", "operator.login_failed", "installation.updated", "infra.warning"]) assert.equal(two(type), 2, type);
});

test("ara 7 gün bir satır, 8 gün iki satır; takvim günüyle (hücre 4)", () => {
  const rows = (a, b) => K.groupEvents(feed(event(a), event(b)), { now: NOW, window: true }).length;
  assert.equal(rows("2027-01-20T09:00:00+03:00", "2027-01-27T09:00:00+03:00"), 1);
  assert.equal(rows("2027-01-20T09:00:00+03:00", "2027-01-28T09:00:00+03:00"), 2);
  assert.equal(rows("2027-01-20T00:30:00+03:00", "2027-01-27T23:30:00+03:00"), 1);
  assert.equal(rows("2027-01-20T23:30:00+03:00", "2027-01-28T00:30:00+03:00"), 2);
  // Ara ardışık kayıtlar arasındadır; ilk kayıttan ölçülmez.
  assert.equal(K.groupEvents(feed(event("2027-01-10T09:00:00+03:00"), event("2027-01-17T09:00:00+03:00"), event("2027-01-24T09:00:00+03:00")), { now: NOW, window: true }).length, 1);
});

test("kayıt sayılır, gün değil (hücre 5)", () => {
  const rows = K.groupEvents(feed(event("2027-02-01T09:00:00+03:00"), event("2027-02-01T10:00:00+03:00"), event("2027-02-01T11:00:00+03:00"), event("2027-02-03T09:00:00+03:00")), { now: NOW, window: true });
  assert.deepEqual(rows.map(row => row.count), [4]);
});

test("önce grup, sonra iki ay penceresi (hücre 6)", () => {
  const items = freeze(feed(daily(2026, "12", 1, 20)));
  assert.deepEqual(K.groupEvents(items, { now: NOW, window: true }).map(summary), [["license.stop_sent", 10, "2026-12-11", "2026-12-20", true]]);
  assert.deepEqual(K.groupEvents(items, { now: NOW, window: false }).map(summary), [["license.stop_sent", 20, "2026-12-01", "2026-12-20", false]]);
  const old = freeze(feed(daily(2026, "11", 1, 5), event("2026-11-20T09:00:00+03:00", "license.created")));
  assert.deepEqual(K.groupEvents(old, { now: NOW, window: true }), []);
  assert.equal(K.groupEvents(old, { now: NOW, window: false }).length, 2);
  // Pencerede tek kayıt kalsa da eskisi olduğu yazılır.
  assert.deepEqual(K.groupEvents(feed(daily(2026, "12", 9, 11)), { now: NOW, window: true }).map(summary), [["license.stop_sent", 1, "2026-12-11", "2026-12-11", true]]);
});

test("eşit anda girdi sırası korunur", () => {
  const at = "2027-02-01T09:00:00+03:00";
  const items = [event(at, "license.created"), event(at, "license.assigned"), event(at, "trial.started")];
  assert.deepEqual(K.groupEvents(items, { now: NOW, window: true }).map(row => row.type), ["license.created", "license.assigned", "trial.started"]);
});

test("Hareketler sınırı: 500 kaydın altındaki 11 Aralık durur, 10 Aralık gider (hücre 8)", () => {
  const many = Array.from({ length: 520 }, (_, i) => event(new Date(NOW.getTime() - i * 3_600_000).toISOString(), "trial.started", { machine: null }));
  const items = feed(many, event("2026-12-11T00:30:00+03:00", "license.created"), event("2026-12-10T23:30:00+03:00", "license.updated"), event("2026-12-09T09:00:00+03:00", "license.deleted"));
  const types = K.groupEvents(items, { now: NOW, window: true }).map(row => row.type);
  assert.equal(types.length, 521);
  assert.equal(types.at(-1), "license.created");
});

test("özetin son hareketleri: tekrar eden uyarı 12 satırı doldurmaz (hücre 16)", () => {
  const others = Array.from({ length: 14 }, (_, i) => event(`2027-01-${String(10 + i).padStart(2, "0")}T15:00:00+03:00`, "trial.started", { machine: String(i) }));
  const silent = ["operator.login", "operator.logout", "check.unknown", "trial.repeated", "license.reactivated"].map(type => event("2027-02-10T10:00:00+03:00", type));
  const rows = K.overviewEvents(feed(daily(2027, "01", 25, 31), daily(2027, "02", 1, 10), others, silent), NOW);
  assert.equal(rows.length, 12);
  assert.deepEqual(rows.slice(0, 2).map(summary), [["license.stop_sent", 17, "2027-01-25", "2027-02-10", false], ["trial.started", 1, "2027-01-23", "2027-01-23", false]]);
  assert.deepEqual(K.overviewEvents(feed(silent, daily(2026, "11", 1, 3)), NOW), []);
});

test("1.000 kayıt sınırı yalnız liste iki aya yetmediğinde söylenir (hücre 17)", () => {
  const many = (count, start) => Array.from({ length: count }, (_, i) => event(new Date(Date.parse(start) - i * 60_000).toISOString(), "trial.started"));
  assert.equal(K.limitReached(many(1000, "2027-02-10T09:00:00+03:00"), NOW), true);
  assert.equal(K.limitReached(many(999, "2027-02-10T09:00:00+03:00"), NOW), false);
  assert.equal(K.limitReached([...many(999, "2027-02-10T09:00:00+03:00"), event("2026-12-10T09:00:00+03:00")], NOW), false);
  assert.equal(K.limitReached([], NOW), false);
});

test("tarayıcının saat dilimi sonucu değiştirmez (hücre 19)", () => {
  const items = feed(daily(2026, "12", 1, 20), event("2026-12-11T00:30:00+03:00", "license.created"), event("2026-12-10T23:30:00+03:00", "license.updated"));
  const offsets = [];
  const results = ["UTC", "America/New_York", "Pacific/Auckland", "Europe/Istanbul"].map(zone => {
    process.env.TZ = zone;
    offsets.push(new Date(2027, 1, 10).getTimezoneOffset());
    return JSON.stringify([K.groupEvents(items, { now: NOW, window: true }).map(summary), K.addMonthsYmd("2026-12-31", 2), K.isHiddenTrial(install({ trial: { expiresAt: iso("2026-12-11T00:30:00+03:00") } }), NOW), K.isHiddenTrial(install({ trial: { expiresAt: iso("2026-12-10T23:30:00+03:00") } }), NOW)]);
  });
  assert.deepEqual(offsets, [0, 300, -780, -180], "saat dilimi gerçekten değişti");
  assert.equal(new Set(results).size, 1);
  assert.deepEqual(JSON.parse(results[0]), [[["license.stop_sent", 10, "2026-12-11", "2026-12-20", true], ["license.created", 1, "2026-12-11", "2026-12-11", false]], "2027-02-28", false, true]);
});

test("e-Belge kullanımı: toplam bütün ofisler, alt satır yalnız lisansı olmayanlar", () => {
  const row = (licenseKey, efatura, earsiv, esmm) => ({ licenseKey, efatura, earsiv, esmm, total: efatura + earsiv + esmm });
  const items = freeze([row("DO-AAAAA-AAAAA-AAAAA-AAAAA", 4, 2, 1), row("DO-BBBBB-BBBBB-BBBBB-BBBBB", 11, 6, 3), row(null, 200, 70, 30)]);
  assert.deepEqual(items.map(item => item.total), [7, 20, 300], "ön koşul: üç ofisin sayıları farklı");
  assert.deepEqual(K.edocTotals(items), { all: { count: 3, efatura: 215, earsiv: 78, esmm: 34, total: 327 }, unlicensed: { count: 1, efatura: 200, earsiv: 70, esmm: 30, total: 300 } });
  assert.deepEqual(K.edocTotals(items.slice(0, 2)).unlicensed, { count: 0, efatura: 0, earsiv: 0, esmm: 0, total: 0 });
  assert.deepEqual([null, undefined, "", " ", "DO-AAAAA-AAAAA-AAAAA-AAAAA"].map(licenseKey => K.hasLicense({ licenseKey })), [false, false, false, false, true]);
});
