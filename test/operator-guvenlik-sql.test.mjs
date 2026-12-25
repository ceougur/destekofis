// supabase/lisans.sql'in operatör girişi, parola değiştirme, hareket kaydı ve kişisel bilgi silme kuralları: yerel, geçici PostgreSQL'de (canlıya
// DOKUNMAZ). Gerekli: psql ve LISANS_TEST_PG (bkz. test/lisans-sql.test.mjs); yoksa ATLANIR (atlanan test kanıt sayılmaz).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

const conn = process.env.LISANS_TEST_PG || "";
const root = fileURLToPath(new URL("..", import.meta.url));
const db = `operator_guvenlik_${process.pid}`;
const args = (name, rest) => [`${conn} dbname=${name}`, "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", ...rest];
const psql = (name, rest) => spawnSync("psql", args(name, rest), { cwd: root, encoding: "utf8" });
const query = sql => {
  const r = psql(db, ["-c", sql]);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
// Aynı anda ayrı bağlantılardan gönderilen istekler.
const together = list => Promise.all(list.map(sql => new Promise((resolve, reject) => {
  const child = spawn("psql", args(db, ["-c", sql]), { cwd: root });
  let out = "";
  let err = "";
  child.stdout.on("data", chunk => (out += chunk));
  child.stderr.on("data", chunk => (err += chunk));
  child.on("error", reject);
  child.on("close", code => (code === 0 ? resolve(out.trim()) : reject(new Error(err))));
})));

describe("lisans.sql: operatör girişi ve kayıtlar (yerel PostgreSQL)", { skip: conn ? false : "LISANS_TEST_PG tanımlı değil" }, () => {
  before(() => {
    let r = psql("postgres", ["-c", `create database ${db}`]);
    assert.equal(r.status, 0, r.stderr);
    r = psql(db, ["-c", `do $$ begin
        -- Roller küme genelidir; paralel koşan test dosyaları aynı anda oluşturabilir (yarış: zaten var → geç).
        begin create role anon nologin; exception when duplicate_object or unique_violation then null; end;
        begin create role service_role nologin; exception when duplicate_object or unique_violation then null; end;
      end $$; create schema if not exists extensions; create extension if not exists pgcrypto schema extensions;`]);
    assert.equal(r.status, 0, r.stderr);
    for (const round of [1, 2]) {
      r = psql(db, ["-f", "supabase/lisans.sql"]);
      assert.equal(r.status, 0, `lisans.sql ${round}. koşu: ${r.stderr}`);
    }
  });
  after(() => psql("postgres", ["-c", `drop database if exists ${db}`]));

  test("sınırlar, tekrarlanan kayıtlar, kullanım sayacı, son girişler ve kişisel bilgi silme", () => {
    const r = psql(db, ["-f", "test/sql/operator-guvenlik.sql"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /OPERATOR_GUVENLIK_SQL_TAMAM/);
  });

  test("aynı anda gönderilen giriş denemeleri adres sınırını aşmaz; ayrı adresler birbirini bekletmez", async () => {
    query("delete from lisans.events; delete from lisans.sessions");
    const login = ip => `select public.lisans_operator(repeat('k', 40), null, 'login', '{"password": "yanlis"}', '${ip}') ->> 'code'`;
    const codes = await together(Array.from({ length: 24 }, () => login("10.20.0.1")));
    assert.deepEqual([codes.filter(code => code === "PASSWORD").length, codes.filter(code => code === "LOCKED").length], [5, 19]);
    const others = await together(Array.from({ length: 12 }, (_, i) => login(`10.20.1.${i + 1}`)));
    assert.ok(others.every(code => code === "PASSWORD"), others.join(" "));
    assert.equal(query("select count(*) from lisans.events where type = 'operator.login_failed'"), "17");
  });

  test("aynı anda gönderilen yanlış parola değiştirme denemeleri beşi geçmez", async () => {
    query("delete from lisans.events; delete from lisans.sessions");
    const token = query(`select public.lisans_operator(repeat('k', 40), null, 'login', '{"password": "operator-parola-1"}', '10.20.0.9') ->> 'token'`);
    const change = `select public.lisans_operator(repeat('k', 40), '${token}', 'change_password', '{"current": "yanlis", "next": "yeni-parola-1"}', '10.20.0.9') ->> 'code'`;
    const codes = await together(Array.from({ length: 16 }, () => change));
    assert.equal(query("select count(*) from lisans.events where type = 'operator.password_failed'"), "5", codes.join(" "));
    assert.equal(codes.filter(code => code === "INVALID").length, 4, codes.join(" "));
    assert.equal(query("select count(*) from lisans.sessions"), "0", "beşinci yanlışta oturum kapanır");
  });

  test("aynı adresten aynı anda gelen deneme isteklerinden günde tam beşi kabul edilir; ayrı adresler birbirini bekletmez", async () => {
    query("delete from lisans.events");
    const trial = (name, ip) => `select coalesce(r ->> 'code', r ->> 'ok') from public.lisans_activate(repeat('k', 40), jsonb_build_object('product', 'DestekOfis', 'version', '2.5.4', 'kind', 'trial', 'machine', md5('${name}')), '${ip}') r`;
    // Yarış zorla kurulur: kayıt tablosuna yazma dışarıdan tutulur, 8 bağlantının isteği aynı anda beklemeye girer (sayımı yapmış, kaydı yazamamış);
    // tutan bırakınca hepsi sürer. Ardından 8 bağlantıdan 32 istek daha: toplam 40.
    const holder = spawn("psql", args(db, []), { cwd: root });
    holder.stdin.write("begin; lock table lisans.events in share row exclusive mode;\n");
    const until = Date.now() + 15_000;
    const reach = async (sql, count, what) => {
      while (query(sql) !== String(count)) {
        assert.ok(Date.now() < until, what);
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    };
    await reach("select count(*) from pg_stat_activity where datname = current_database() and state = 'idle in transaction'", 1, "tablo tutulamadı");
    const first = together(Array.from({ length: 8 }, (_, i) => trial(`es-0-${i}`, "10.21.0.1")));
    await reach("select count(*) from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'", 8, "8 istek aynı anda beklemeye girmedi");
    holder.stdin.end("commit;\n");
    const answers = await first;
    for (let round = 1; round <= 4; round += 1) answers.push(...(await together(Array.from({ length: 8 }, (_, i) => trial(`es-${round}-${i}`, "10.21.0.1")))));
    assert.equal(answers.length, 40, answers.join(" "));
    const accepted = answers.filter(answer => answer === "true").length;
    const limited = answers.filter(answer => answer === "RATE_LIMITED").length;
    const started = query("select count(*) from lisans.events where type = 'trial.started' and ip = '10.21.0.1'");
    assert.deepEqual([accepted, limited, started], [5, 35, "5"], `kabul ${accepted}, ret ${limited}, kayıt ${started}`);
    const others = await together(Array.from({ length: 12 }, (_, i) => trial(`ayri-${i}`, `10.21.1.${i + 1}`)));
    assert.ok(others.every(answer => answer === "true"), others.join(" "));
  });

  test("günün son deneme hakkında aynı bilgisayarın aynı anda gelen iki isteği de denemeyi alır, bir kez sayılır; başka adres beklemez", async () => {
    query("delete from lisans.events");
    const trial = (name, ip = "10.21.0.2") => `select coalesce(r ->> 'code', r -> 'claims' ->> 'kind') from public.lisans_activate(repeat('k', 40), jsonb_build_object('product', 'DestekOfis', 'version', '2.5.4', 'kind', 'trial', 'machine', md5('${name}')), '${ip}') r`;
    for (let i = 0; i < 4; i += 1) assert.equal(query(trial(`son-${i}`)), "trial");
    // Yarış zorla kurulur: adresin kilidi dışarıdan tutulur; iki istek de kurulum satırını boş okuyup kilitte bekler.
    const holder = spawn("psql", args(db, []), { cwd: root });
    holder.stdin.write("begin; select pg_advisory_xact_lock(hashtextextended('lisans.trial 10.21.0.2', 0));\n");
    const until = Date.now() + 15_000;
    const reach = async (sql, count, what) => {
      while (query(sql) !== String(count)) {
        assert.ok(Date.now() < until, what);
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    };
    await reach("select count(*) from pg_stat_activity where datname = current_database() and state = 'idle in transaction'", 1, "adresin kilidi tutulamadı");
    const both = together([trial("son-4"), trial("son-4")]);
    try {
      await reach("select count(*) from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'", 2, "iki istek aynı anda beklemeye girmedi");
      assert.equal(query(`set statement_timeout = 5000; ${trial("baska-adres", "10.21.0.3")}`), "trial", "başka adresin isteği bu kilidi beklemez");
    } finally {
      holder.stdin.end("commit;\n"); // kırmızıda da bırakılır: bekleyen istekler test sürecini açık tutmasın
      await both.catch(() => {});
    }
    assert.deepEqual(await both, ["trial", "trial"]);
    assert.equal(query("select count(*) from lisans.events where type = 'trial.started' and ip = '10.21.0.2'"), "5", "iki istek bir deneme sayılır");
    assert.equal(query(trial("son-5")), "RATE_LIMITED", "altıncı bilgisayar");
  });

  test("parola değişirken başka oturumdan gelen istek karşılıklı beklemeye girmez", async () => {
    query("delete from lisans.events; delete from lisans.sessions");
    const login = ip => query(`select public.lisans_operator(repeat('k', 40), null, 'login', '{"password": "operator-parola-1"}', '${ip}') ->> 'token'`);
    const own = login("10.20.0.9");
    const other = login("10.20.0.8");
    const change = (token, current) => together([`select public.lisans_operator(repeat('k', 40), '${token}', 'change_password', '{"current": "${current}", "next": "yeni-parola-1"}', '10.20.0.9') - 'error'`]);
    const waiting = async count => {
      const until = Date.now() + 10_000;
      while (query("select count(*) from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'") !== String(count)) {
        assert.ok(Date.now() < until, `${count} istek beklemeye girmedi`);
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    };
    // Parola satırı dışarıdan tutulur: doğru parolalı istek kilidi almışken durur, öbür oturumun isteği tam o sırada gelir.
    const holder = spawn("psql", args(db, []), { cwd: root });
    holder.stdin.write("begin; select 1 from lisans.settings where key = 'operator_password' for update;\n");
    while (query("select count(*) from pg_stat_activity where datname = current_database() and state = 'idle in transaction'") !== "1") await new Promise(resolve => setTimeout(resolve, 50));
    const right = change(own, "operator-parola-1");
    await waiting(1);
    const wrong = change(other, "yanlis");
    await waiting(2);
    holder.stdin.end("commit;\n");
    assert.deepEqual([await right, await wrong].map(([answer]) => JSON.parse(answer)), [{ ok: true }, { ok: false, code: "SESSION", status: 401 }]);
    assert.equal(query("select count(*) from lisans.sessions"), "1", "yalnız değiştiren oturum kalır");
    assert.equal(query(`select public.lisans_operator(repeat('k', 40), null, 'login', '{"password": "yeni-parola-1"}', '10.20.0.7') ->> 'ok'`), "true");
  });
});
