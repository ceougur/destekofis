// web/api/operator.mjs: işlem adı yalnız yazı olabilir; çıkış, veritabanına ulaşılamasa da tarayıcının oturum çerezini siler. Yerel sahte veritabanı ucu.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { after, before, describe, test } from "node:test";

describe("Operatör ucu", () => {
  let server;
  let POST;
  let answer; // sahte veritabanının yanıtı: { status, body }
  const calls = [];
  before(async () => {
    server = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", chunk => chunks.push(chunk));
      req.on("end", () => {
        calls.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        res.writeHead(answer.status, { "content-type": "application/json" });
        res.end(JSON.stringify(answer.body));
      });
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    Object.assign(process.env, {
      SUPABASE_URL: `http://127.0.0.1:${server.address().port}`,
      SUPABASE_PUBLISHABLE_KEY: "yerel",
      DESTEKOFIS_API_SECRET: "yerel-deneme-".repeat(4),
      DESTEKOFIS_LICENSE_KEY: crypto.generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }),
    });
    ({ POST } = await import("../web/api/operator.mjs"));
  });
  after(() => server.close());

  const send = (body, cookie = `do_op=${"a".repeat(64)}`) => POST(new Request("http://127.0.0.1/api/operator", {
    method: "POST",
    headers: { "content-type": "application/json", "x-destekofis": "operator", cookie, "x-real-ip": "192.0.2.1" },
    body: JSON.stringify(body),
  }));

  test("çıkış: veritabanı yanıt verse de vermese de çerez silinir ve sonuç başarılıdır; başka işlemde arıza 503'tür", async () => {
    for (const reply of [{ status: 200, body: { ok: true } }, { status: 500, body: { message: "arıza" } }]) {
      answer = reply;
      const response = await send({ action: "logout" });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).ok, true);
      assert.match(response.headers.get("set-cookie") || "", /^do_op=;.*Max-Age=0/);
    }
    answer = { status: 500, body: { message: "arıza" } };
    const response = await send({ action: "overview" });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("set-cookie"), null);
  });

  test("işlem adı yazı değilse istek veritabanına gitmez", async () => {
    answer = { status: 200, body: { ok: true, token: "b".repeat(64) } };
    for (const action of [["login"], ["overview"], { toString: "login" }, 1, null, true]) {
      calls.length = 0;
      const response = await send({ action, password: "x" });
      assert.equal(response.status, 400, JSON.stringify(action));
      assert.equal((await response.json()).code, "BAD_ACTION");
      assert.equal(calls.length, 0);
    }
  });
});
