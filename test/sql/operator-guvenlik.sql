-- Operatör girişi ve parola değiştirme sınırları, hareket kayıtlarının tekrarla dolmaması, kişisel bilginin geçmişten silinmesi — yerel, geçici
-- PostgreSQL'de; canlıya dokunmaz. test/operator-guvenlik-sql.test.mjs çalıştırır (lisans.sql koşulduktan sonra). Her ASSERT iletisi nedeni söyler.
\set ON_ERROR_STOP 1
insert into lisans.settings (key, value) values ('api_secret_sha256', encode(sha256(convert_to(repeat('k', 40), 'UTF8')), 'hex'))
on conflict (key) do update set value = excluded.value;
insert into lisans.settings (key, value) values ('operator_password', extensions.crypt('operator-parola-1', extensions.gen_salt('bf', 4)))
on conflict (key) do update set value = excluded.value;

create temp table t_ctx as select repeat('k', 40) as secret;
create temp table t_sess (name text primary key, token text);
create or replace function pg_temp.login(p_password text, p_ip text) returns jsonb language sql as $$
  select public.lisans_operator((select secret from t_ctx), null, 'login', jsonb_build_object('password', p_password), p_ip)
$$;
create or replace function pg_temp.op(p_session text, p_action text, p_args jsonb default '{}'::jsonb) returns jsonb language sql as $$
  select public.lisans_operator((select secret from t_ctx), (select token from t_sess where name = p_session), p_action, p_args, '10.0.0.9')
$$;
create or replace function pg_temp.act(p_body jsonb, p_ip text) returns jsonb language sql as $$
  select public.lisans_activate((select secret from t_ctx), jsonb_build_object('product', 'DestekOfis', 'version', '2.5.3') || p_body, p_ip)
$$;
create or replace function pg_temp.chk(p_body jsonb, p_ip text) returns jsonb language sql as $$
  select public.lisans_check((select secret from t_ctx), jsonb_build_object('product', 'DestekOfis', 'version', '2.5.3') || p_body, p_ip)
$$;
create or replace function pg_temp.m(p_digit text) returns text language sql immutable as $$ select repeat(p_digit, 32) $$;
create or replace function pg_temp.n(p_type text) returns int language sql stable as $$ select count(*)::int from lisans.events where type = p_type $$;

-- 1) Giriş: adres başına 15 dakikada 5 yanlış deneme; genel sınır (100) son 30 günde giriş yapılmış adrese uygulanmaz.
do $$
declare r jsonb;
begin
  r := pg_temp.login('operator-parola-1', '10.0.0.1');
  assert r ->> 'ok' = 'true', 'ilk giriş: ' || r::text;
  for i in 1..5 loop
    r := pg_temp.login('yanlis', '10.0.0.2');
    assert r ->> 'code' = 'PASSWORD', i || '. yanlış deneme: ' || r::text;
  end loop;
  r := pg_temp.login('operator-parola-1', '10.0.0.2');
  assert r ->> 'code' = 'LOCKED', 'aynı adresin altıncı denemesi (doğru parola) kilitli olmalı: ' || r::text;
  assert pg_temp.n('operator.login_failed') = 5, 'kilitliyken yeni yanlış deneme yazılmaz';
  -- 24 ayrı adresten 4'er deneme: hiçbiri kendi sınırına takılmaz, genel sayı 101 olur.
  for i in 1..24 loop
    for k in 1..4 loop perform pg_temp.login('yanlis', '10.1.0.' || i); end loop;
  end loop;
  assert pg_temp.n('operator.login_failed') = 100, 'genel sayı 100 olmalı, oldu ' || pg_temp.n('operator.login_failed');
  r := pg_temp.login('operator-parola-1', '10.0.0.77');
  assert r ->> 'code' = 'LOCKED', 'tanınmayan adres genel sınırda kilitli: ' || r::text;
  r := pg_temp.login('operator-parola-1', '10.0.0.1');
  assert r ->> 'ok' = 'true', 'daha önce giriş yapılmış adres genel sınırda da girer: ' || r::text;
  r := pg_temp.login('operator-parola-1', '');
  assert r ->> 'code' = 'LOCKED', 'adresi okunamayan istek tanınan adres sayılmaz: ' || r::text;
  -- Tanınan adres de kendi sınırına (5) tabidir.
  for i in 1..5 loop perform pg_temp.login('yanlis', '10.0.0.1'); end loop;
  r := pg_temp.login('operator-parola-1', '10.0.0.1');
  assert r ->> 'code' = 'LOCKED', 'tanınan adres kendi beş yanlışından sonra kilitlenir: ' || r::text;
  -- 30 günden eski giriş adresi tanıtmaz.
  update lisans.events set at = now() - interval '31 days' where type = 'operator.login';
  delete from lisans.events where type = 'operator.login_failed' and ip = '10.0.0.1';
  insert into lisans.events (type, actor, ip, detail) select 'operator.login_failed', 'operator', '10.2.0.' || i, '{}' from generate_series(1, 5) i;
  r := pg_temp.login('operator-parola-1', '10.0.0.1');
  assert r ->> 'code' = 'LOCKED', '31 gün önceki giriş adresi tanıtmamalı: ' || r::text;
  -- 15 dakika geçince herkes yeniden dener.
  update lisans.events set at = at - interval '16 minutes' where type = 'operator.login_failed';
  r := pg_temp.login('operator-parola-1', '10.0.0.77');
  assert r ->> 'ok' = 'true', '15 dakika sonra giriş: ' || r::text;
  delete from lisans.events;
end $$;

-- 2) Parola değiştirme: yanlış mevcut parola kaydedilir, beşincisinde o oturum kapanır, sonra 15 dakika denenemez; öbür oturum ve giriş sürer.
insert into t_sess select 'a', pg_temp.login('operator-parola-1', '10.0.0.9') ->> 'token';
insert into t_sess select 'b', pg_temp.login('operator-parola-1', '10.0.0.8') ->> 'token';
do $$
declare r jsonb;
begin
  for i in 1..4 loop
    r := pg_temp.op('a', 'change_password', '{"current": "yanlis", "next": "yeni-parola-1"}');
    assert r ->> 'code' = 'INVALID' and r ->> 'error' = 'Mevcut parola yanlış.', i || '. yanlış: ' || r::text;
    assert pg_temp.n('operator.password_failed') = i, 'yanlış deneme kaydedilmeli';
  end loop;
  assert pg_temp.op('a', 'me') ->> 'ok' = 'true', 'dört yanlıştan sonra oturum açık';
  r := pg_temp.op('a', 'change_password', '{"current": "yanlis", "next": "yeni-parola-1"}');
  assert r ->> 'code' = 'SESSION' and r ->> 'error' like '%beş kez yanlış%', 'beşinci yanlışta oturum kapanır: ' || r::text;
  assert pg_temp.op('a', 'me') ->> 'code' = 'SESSION', 'kapanan oturumla işlem yapılamaz';
  r := pg_temp.op('b', 'change_password', '{"current": "operator-parola-1", "next": "yeni-parola-1"}');
  assert r ->> 'code' = 'LOCKED', 'altıncı deneme (doğru parola, başka oturum) 15 dakika bekler: ' || r::text;
  assert pg_temp.op('b', 'me') ->> 'ok' = 'true', 'öbür oturum açık kalır';
  insert into t_sess select 'd', pg_temp.login('operator-parola-1', '10.0.0.8') ->> 'token';
  assert pg_temp.op('d', 'me') ->> 'ok' = 'true', 'giriş etkilenmez';
  assert pg_temp.n('operator.password_failed') = 5, 'beklerken yeni kayıt yazılmaz';
  update lisans.events set at = at - interval '16 minutes' where type = 'operator.password_failed';
  r := pg_temp.op('b', 'change_password', '{"current": "operator-parola-1", "next": "kisa"}');
  assert r ->> 'code' = 'INVALID' and r ->> 'error' like '%en az 8%', 'kısa parola: ' || r::text;
  r := pg_temp.op('b', 'change_password', jsonb_build_object('current', 'operator-parola-1', 'next', repeat('ş', 37)));
  assert r ->> 'code' = 'INVALID' and r ->> 'error' like '%çok uzun%', '37 iki baytlık harf (74 bayt) kabul edilmez: ' || r::text;
  r := pg_temp.op('b', 'change_password', jsonb_build_object('current', 'operator-parola-1', 'next', repeat('ş', 36)));
  assert r ->> 'ok' = 'true', '36 iki baytlık harf (72 bayt) kabul edilir: ' || r::text;
  assert pg_temp.login('operator-parola-1', '10.0.0.8') ->> 'code' = 'PASSWORD', 'eski parola geçmez';
  assert pg_temp.login(repeat('ş', 36), '10.0.0.8') ->> 'ok' = 'true', 'yeni parola geçer';
  assert pg_temp.op('b', 'me') ->> 'ok' = 'true', 'değiştiren oturum açık kalır';
  assert pg_temp.op('d', 'me') ->> 'code' = 'SESSION', 'parola değişince öbür oturumlar kapanır';
  update lisans.settings set value = extensions.crypt('operator-parola-1', extensions.gen_salt('bf', 4)) where key = 'operator_password';
end $$;

-- 3) Programın tekrarlanabilen kayıtları: aynı kayıt günde bir, aynı tür bir adresten günde en çok 5; yanıtlar değişmez.
do $$
declare
  r jsonb;
  ilk jsonb;
  lid text;
  anahtar text;
begin
  -- Aynı bilgisayarın denemeyi yeniden istemesi.
  r := pg_temp.act(jsonb_build_object('machine', pg_temp.m('1'), 'kind', 'trial', 'office', jsonb_build_object('name', 'Ofis Bir')), '10.5.0.1');
  assert r ->> 'ok' = 'true', 'deneme: ' || r::text;
  ilk := (r -> 'claims') - 'issuedAt';
  for i in 1..30 loop
    r := pg_temp.act(jsonb_build_object('machine', pg_temp.m('1'), 'kind', 'trial'), '10.5.0.' || (i % 3 + 1));
    assert r ->> 'ok' = 'true' and (r -> 'claims') - 'issuedAt' = ilk, 'yinelenen denemenin yanıtı aynı: ' || r::text;
  end loop;
  assert pg_temp.n('trial.started') = 1 and pg_temp.n('trial.repeated') = 1, 'yinelenen deneme günde bir kayıt, oldu ' || pg_temp.n('trial.repeated');
  -- Bir adresten çok sayıda bilinmeyen lisans sorusu.
  for i in 1..40 loop
    r := pg_temp.chk(jsonb_build_object('machine', md5('m' || i), 'licenseId', 'DO-YOK-' || i), '10.5.0.9');
    assert r ->> 'code' = 'LICENSE_NOT_FOUND', 'bilinmeyen lisans: ' || r::text;
  end loop;
  assert pg_temp.n('check.unknown') = 5, 'bir adresten günde en çok 5 kayıt, oldu ' || pg_temp.n('check.unknown');
  -- İletişim bilgisinin tekrar tekrar gönderilmesi: bilgi her seferinde yazılır, kayıt yalnız değişince ve sınırla.
  for i in 1..20 loop
    r := pg_temp.chk(jsonb_build_object('machine', pg_temp.m('1'), 'licenseId', ilk ->> 'licenseId', 'office', jsonb_build_object('name', 'Ofis ' || i)), '10.5.0.1');
    assert r ->> 'ok' = 'true', 'iletişim bilgisi: ' || r::text;
  end loop;
  assert (select office_name from lisans.installations where machine = pg_temp.m('1')) = 'Ofis 20', 'son yazılan ad durmalı';
  assert pg_temp.n('installation.contact') = 5, 'iletişim kaydı bir adresten günde en çok 5, oldu ' || pg_temp.n('installation.contact');
  -- Bilgi gün içinde eski hâline dönerse geçmişin son satırı da döner.
  perform pg_temp.act(jsonb_build_object('machine', pg_temp.m('5'), 'kind', 'trial'), '10.5.4.1');
  for i in 1..3 loop
    perform pg_temp.chk(jsonb_build_object('machine', pg_temp.m('5'), 'licenseId', (select trial_id from lisans.installations where machine = pg_temp.m('5')),
      'office', jsonb_build_object('name', case i when 2 then 'Ofis B' else 'Ofis A' end)), '10.5.4.1');
  end loop;
  assert (select string_agg(detail ->> 'office', ',' order by at, id) from lisans.events where type = 'installation.contact' and machine = pg_temp.m('5')) = 'Ofis A,Ofis B,Ofis A',
    'iletişim geçmişi son hâli göstermeli: ' || (select string_agg(detail::text, ' | ' order by at, id) from lisans.events where type = 'installation.contact' and machine = pg_temp.m('5'));
  -- Engelli, süresi dolmuş ve başka bilgisayara bağlı lisans: reddin nedeni ayrı ayrı bir kez yazılır.
  r := pg_temp.op('b', 'create_license', jsonb_build_object('customer', 'Lisanslı Ofis', 'machine', pg_temp.m('2')));
  assert r ->> 'ok' = 'true', 'lisans: ' || r::text;
  lid := r -> 'license' ->> 'id';
  select key into anahtar from lisans.licenses where id = lid;
  for i in 1..10 loop
    r := pg_temp.act(jsonb_build_object('machine', pg_temp.m('3'), 'kind', 'license', 'licenseKey', anahtar), '10.5.1.1');
    assert r ->> 'code' = 'LICENSE_IN_USE', 'başka bilgisayarda: ' || r::text;
  end loop;
  assert pg_temp.n('license.rejected') = 1, 'aynı ret günde bir kayıt, oldu ' || pg_temp.n('license.rejected');
  for i in 1..10 loop
    r := pg_temp.act(jsonb_build_object('machine', pg_temp.m('2'), 'kind', 'license', 'licenseKey', anahtar), '10.5.1.2');
    assert r ->> 'ok' = 'true', 'aynı bilgisayarda yeniden etkinleştirme: ' || r::text;
  end loop;
  assert pg_temp.n('license.reactivated') = 1, 'yeniden etkinleştirme günde bir kayıt, oldu ' || pg_temp.n('license.reactivated');
  perform pg_temp.op('b', 'set_license_status', jsonb_build_object('id', lid, 'status', 'blocked', 'message', 'Ödeme bekleniyor.'));
  for i in 1..10 loop
    r := pg_temp.act(jsonb_build_object('machine', pg_temp.m('2'), 'kind', 'license', 'licenseKey', anahtar), '10.5.1.2');
    assert r ->> 'code' = 'LICENSE_BLOCKED' and r ->> 'error' = 'Ödeme bekleniyor.', 'engelli lisansın yanıtı ve açıklaması aynı: ' || r::text;
  end loop;
  assert pg_temp.n('license.rejected') = 2, 'nedeni başka olan ret ayrı yazılır, oldu ' || pg_temp.n('license.rejected');
  -- Ertesi gün yeniden yazılır.
  update lisans.events set at = at - interval '25 hours' where type = 'license.rejected';
  perform pg_temp.act(jsonb_build_object('machine', pg_temp.m('2'), 'kind', 'license', 'licenseKey', anahtar), '10.5.1.2');
  assert pg_temp.n('license.rejected') = 3, 'ertesi gün yeniden yazılır';
  -- Yanlış anahtar denemesinin sınırı (saatte 10) kendi kayıtlarını sayar: her deneme yazılır, on birincisi durur.
  for i in 1..10 loop
    r := pg_temp.act(jsonb_build_object('machine', pg_temp.m('4'), 'kind', 'license', 'licenseKey', 'DO-AAAAA-BBBBB-CCCCC-DDD' || lpad(i::text, 2, '0')), '10.5.2.1');
    assert r ->> 'code' = 'LICENSE_NOT_FOUND', i || '. yanlış anahtar: ' || r::text;
  end loop;
  assert pg_temp.n('license.not_found') = 10, 'her yanlış anahtar yazılır, oldu ' || pg_temp.n('license.not_found');
  r := pg_temp.act(jsonb_build_object('machine', pg_temp.m('4'), 'kind', 'license', 'licenseKey', 'DO-AAAAA-BBBBB-CCCCC-DDD99'), '10.5.2.1');
  assert r ->> 'code' = 'RATE_LIMITED', 'on birinci yanlış anahtar durur: ' || r::text;
  -- Bir adresten günde beş yeni deneme; altıncısı durur, durdurma kaydı tekrarla dolmaz.
  for i in 1..5 loop
    r := pg_temp.act(jsonb_build_object('machine', md5('d' || i), 'kind', 'trial'), '10.5.3.1');
    assert r ->> 'ok' = 'true', i || '. deneme: ' || r::text;
  end loop;
  for i in 1..20 loop
    r := pg_temp.act(jsonb_build_object('machine', md5('e' || i), 'kind', 'trial'), '10.5.3.1');
    assert r ->> 'code' = 'RATE_LIMITED', 'altıncı ve sonrası: ' || r::text;
  end loop;
  assert pg_temp.n('trial.rate_limited') = 5, 'durdurma kaydı bir adresten günde en çok 5, oldu ' || pg_temp.n('trial.rate_limited');
end $$;

-- 4) API sırrını bilmeyen çağrı günlük kullanım sayacına girmez; bilen girer.
do $$
declare
  once int;
  r jsonb;
begin
  select coalesce(sum(requests), 0) into once from lisans.usage_daily;
  for i in 1..5 loop
    r := public.lisans_activate(repeat('x', 40), '{}'::jsonb, '10.9.0.1'); assert r ->> 'code' = 'UNAUTHORIZED', 'yetkisiz: ' || r::text;
    r := public.lisans_check(repeat('x', 40), '{}'::jsonb, '10.9.0.1'); assert r ->> 'code' = 'UNAUTHORIZED', 'yetkisiz: ' || r::text;
    r := public.lisans_operator(repeat('x', 40), null, 'me', '{}'::jsonb, '10.9.0.1'); assert r ->> 'code' = 'UNAUTHORIZED', 'yetkisiz: ' || r::text;
  end loop;
  assert (select sum(requests) from lisans.usage_daily) = once, 'yetkisiz çağrı sayılmamalı';
  perform pg_temp.op('b', 'me');
  assert (select sum(requests) from lisans.usage_daily) = once + 1, 'yetkili çağrı sayılmalı';
end $$;

-- 5) Özet: son on giriş, en yenisi önce, adresiyle; hareketler ne kadar dolarsa dolsun görünür. Oturumun saati giriş kaydıyla aynıdır.
do $$
declare
  r jsonb;
  t text;
begin
  delete from lisans.events where type = 'operator.login';
  for i in 1..12 loop
    insert into lisans.events (type, actor, ip, detail, at) values ('operator.login', 'operator', '10.7.0.' || i, '{}', now() - make_interval(hours => 20 - i));
  end loop;
  insert into lisans.events (type, actor, machine, ip, detail) select 'trial.repeated', 'servis', md5('g' || i), '10.8.0.1', '{}' from generate_series(1, 1200) i;
  r := pg_temp.op('b', 'overview');
  assert r ->> 'ok' = 'true', 'özet: ' || r::text;
  assert (select string_agg(x ->> 'ip', ',') from jsonb_array_elements(r -> 'logins') x) = '10.7.0.12,10.7.0.11,10.7.0.10,10.7.0.9,10.7.0.8,10.7.0.7,10.7.0.6,10.7.0.5,10.7.0.4,10.7.0.3', 'son girişler: ' || coalesce((r -> 'logins')::text, 'yok');
  t := pg_temp.login('operator-parola-1', '10.0.0.8') ->> 'token';
  insert into t_sess values ('c', t);
  assert pg_temp.op('c', 'me') -> 'session' ->> 'createdAt' = pg_temp.op('c', 'overview') -> 'logins' -> 0 ->> 'at', 'oturumun saati kendi giriş kaydıyla aynı olmalı';
end $$;

-- 6) Aranacaklar listesi sınıra takılırsa lisanslı ofis düşmez.
do $$
declare r jsonb;
begin
  insert into lisans.installations (machine, office_name, trial_id, trial_expires_at) select md5('t' || i), 'Deneme ' || i, 'DO-DENEME-T' || i, now() + interval '1 day' from generate_series(1, 400) i;
  r := pg_temp.op('b', 'create_license', jsonb_build_object('customer', 'Süresi Yaklaşan', 'machine', pg_temp.m('7'), 'expiresAt', now() + interval '20 days'));
  assert r ->> 'ok' = 'true', 'süreli lisans: ' || r::text;
  r := pg_temp.op('b', 'overview');
  assert jsonb_array_length(r -> 'attention') = 300, 'liste sınırı 300, oldu ' || jsonb_array_length(r -> 'attention');
  assert exists (select 1 from jsonb_array_elements(r -> 'attention') x where x ->> 'machine' = pg_temp.m('7') and x ->> 'kind' = 'license_ending'), 'lisanslı ofis listede olmalı';
end $$;

-- 7) Kişisel bilgiyi sil: bilgisayarın geçmişinde ve ona bağlanmış lisansların bilgisayarsız kayıtlarında ad, yetkili, telefon, e-posta ve müşteri adı
-- kalmaz. Başka ofisin ve lisansın sonradan geçtiği bilgisayarın geçmişi durur.
do $$
declare
  r jsonb;
  lid text;
  anahtar text;
  once text;
begin
  perform pg_temp.act(jsonb_build_object('machine', pg_temp.m('8'), 'kind', 'trial', 'office', jsonb_build_object('name', 'Silinecek Ofis', 'contact', 'Silinecek Kişi',
    'phone', '0500 111 22 33', 'email', 'silinecek@ornek.test')), '10.6.0.1');
  r := pg_temp.op('b', 'create_license', jsonb_build_object('customer', 'Silinecek Ofis', 'contact', 'Silinecek Kişi', 'phone', '0500 111 22 33', 'machine', pg_temp.m('8')));
  assert r ->> 'ok' = 'true', 'lisans: ' || r::text;
  lid := r -> 'license' ->> 'id';
  perform pg_temp.op('b', 'create_license', jsonb_build_object('customer', 'Kalacak Ofis', 'machine', pg_temp.m('9')));
  assert exists (select 1 from lisans.events where detail::text like '%Silinecek%'), 'ön koşul: geçmişte ad var';
  r := pg_temp.op('b', 'release_license', jsonb_build_object('id', lid));
  assert r ->> 'ok' = 'true', 'lisans ayrılır: ' || r::text;
  -- Lisans yeni ofise geçer; üçüncü bir bilgisayar da aynı anahtarı dener.
  r := pg_temp.op('b', 'update_license', jsonb_build_object('id', lid, 'customer', 'Yeni Ofis'));
  assert r ->> 'ok' = 'true', 'lisansın yeni adı: ' || r::text;
  select key into anahtar from lisans.licenses where id = lid;
  r := pg_temp.act(jsonb_build_object('machine', pg_temp.m('a'), 'kind', 'license', 'licenseKey', anahtar), '10.6.0.2');
  assert r ->> 'ok' = 'true', 'yeni bilgisayar: ' || r::text;
  r := pg_temp.chk(jsonb_build_object('machine', pg_temp.m('a'), 'licenseId', lid,
    'office', jsonb_build_object('name', 'Yeni Ofis', 'contact', 'Yeni Kişi', 'phone', '0500 444 55 66')), '10.6.0.2');
  assert r ->> 'ok' = 'true', 'yeni ofisin bilgisi: ' || r::text;
  r := pg_temp.act(jsonb_build_object('machine', pg_temp.m('b'), 'kind', 'license', 'licenseKey', anahtar), '10.6.0.3');
  assert r ->> 'code' = 'LICENSE_IN_USE', 'üçüncü bilgisayar: ' || r::text;
  select string_agg(concat_ws('·', id, ip, detail::text), ' | ' order by id) into once from lisans.events where machine in (pg_temp.m('a'), pg_temp.m('b'));
  assert once like '%Yeni Kişi%' and once like '%10.6.0.3%', 'ön koşul: yeni ofisin ve üçüncü bilgisayarın geçmişi var: ' || once;
  r := pg_temp.op('b', 'forget_installation', jsonb_build_object('machine', pg_temp.m('8')));
  assert r ->> 'ok' = 'true', 'silme: ' || r::text;
  assert not exists (select 1 from lisans.events where (machine = pg_temp.m('8') or (machine is null and license_id = lid)) and (detail ?| array['office', 'contact', 'email', 'phone', 'customer'])),
    'geçmişte kişisel bilgi kaldı: ' || (select string_agg(type || ' ' || detail::text, ' | ') from lisans.events where machine = pg_temp.m('8') or (machine is null and license_id = lid));
  assert not exists (select 1 from lisans.events where detail::text like '%Silinecek%'), 'silinen ofisin adı geçmişte kaldı';
  assert not exists (select 1 from lisans.events where (machine = pg_temp.m('8') or (machine is null and license_id = lid)) and actor <> 'operator' and ip <> ''), 'ofisin adresi geçmişte kaldı';
  assert once = (select string_agg(concat_ws('·', id, ip, detail::text), ' | ' order by id) from lisans.events where machine in (pg_temp.m('a'), pg_temp.m('b'))),
    'lisansın geçtiği bilgisayarın geçmişi değişmemeli: ' || (select string_agg(concat_ws('·', id, ip, detail::text), ' | ' order by id) from lisans.events where machine in (pg_temp.m('a'), pg_temp.m('b')));
  assert exists (select 1 from lisans.events where license_id = lid and actor = 'operator' and ip <> ''), 'operatör işleminin adresi iz olarak durmalı';
  assert exists (select 1 from lisans.events where machine = pg_temp.m('9') and detail ->> 'customer' = 'Kalacak Ofis'), 'başka ofisin kaydı durmalı';
end $$;
-- 8) İletişim bilgisi yalnız bu bilgisayarın numarasıyla (kendi denemesi ya da bağlandığı bir lisans) yazılır; yanıt numaraya göre değişmez.
do $$
declare
  r jsonb;
  r2 jsonb;
  deneme text;
  lid text;
  kurulum text;
  lisans_satiri text;
begin
  r := pg_temp.act(jsonb_build_object('machine', md5('iletisim'), 'kind', 'trial', 'office', jsonb_build_object('name', 'İlk Ofis', 'phone', '0500 100 00 01')), '10.11.0.1');
  assert r ->> 'ok' = 'true', 'ön koşul, deneme: ' || r::text;
  deneme := r -> 'claims' ->> 'licenseId';
  -- (b) denemenin kendi numarası
  r := pg_temp.chk(jsonb_build_object('machine', md5('iletisim'), 'licenseId', deneme, 'office', jsonb_build_object('name', 'Deneme Ofisi', 'phone', '0500 100 00 02')), '10.11.0.1');
  assert r ->> 'ok' = 'true', 'deneme numarasıyla doğrulama: ' || r::text;
  assert (select office_name || phone from lisans.installations where machine = md5('iletisim')) = 'Deneme Ofisi0500 100 00 02', 'deneme numarasıyla gelen bilgi yazılmalı';
  -- (c) lisans panelden verilince ilk istek eski deneme numarasıyla gelir
  r := pg_temp.op('b', 'create_license', jsonb_build_object('customer', 'Panel Müşterisi', 'machine', md5('iletisim')));
  assert r ->> 'ok' = 'true', 'ön koşul, lisans: ' || r::text;
  lid := r -> 'license' ->> 'id';
  r := pg_temp.chk(jsonb_build_object('machine', md5('iletisim'), 'licenseId', deneme, 'office', jsonb_build_object('name', 'Panelden Sonra', 'phone', '0500 100 00 03')), '10.11.0.2');
  assert r -> 'claims' ->> 'licenseId' = lid, 'lisans teslim edilmeli: ' || r::text;
  assert (select office_name || phone from lisans.installations where machine = md5('iletisim')) = 'Panelden Sonra0500 100 00 03', 'lisans verildikten sonra eski deneme numarasıyla gelen bilgi yazılmalı';
  -- (a) bu bilgisayara ait olmayan numara: yanıt aynı, kurulum ve lisans satırı aynı, iletişim kaydı yok
  select concat_ws('·', office_name, contact, email, phone) into kurulum from lisans.installations where machine = md5('iletisim');
  select concat_ws('·', customer, contact, email, phone, updated_at) into lisans_satiri from lisans.licenses where id = lid;
  r := pg_temp.chk(jsonb_build_object('machine', md5('iletisim'), 'licenseId', 'DO-BASKA-NUMARA'), '10.11.0.3');
  r2 := pg_temp.chk(jsonb_build_object('machine', md5('iletisim'), 'licenseId', 'DO-BASKA-NUMARA', 'office', jsonb_build_object('name', 'Başka Ad', 'contact', 'Başka Kişi', 'email', 'baska@ornek.test', 'phone', '0500 999 99 99')), '10.11.0.3');
  assert r2 ->> 'ok' = 'true' and r2 -> 'claims' ->> 'licenseId' = lid, 'eşleşmeyen numara da lisans belirtecini almalı: ' || r2::text;
  assert r #- '{claims,issuedAt}' = r2 #- '{claims,issuedAt}', 'yanıt yan bilgiye göre değişti: ' || r2::text;
  assert (select concat_ws('·', office_name, contact, email, phone) from lisans.installations where machine = md5('iletisim')) = kurulum, 'eşleşmeyen numara kurulum satırını değiştirdi';
  assert (select concat_ws('·', customer, contact, email, phone, updated_at) from lisans.licenses where id = lid) = lisans_satiri, 'eşleşmeyen numara lisans satırını değiştirdi';
  assert not exists (select 1 from lisans.events where type = 'installation.contact' and ip = '10.11.0.3'), 'eşleşmeyen numara iletişim kaydı yazdı';
  -- (d) bağı kalkmış lisansın numarası (bağ geçmişi durur)
  r := pg_temp.op('b', 'release_license', jsonb_build_object('id', lid));
  assert r ->> 'ok' = 'true', 'ön koşul, ayırma: ' || r::text;
  r := pg_temp.chk(jsonb_build_object('machine', md5('iletisim'), 'licenseId', lid, 'office', jsonb_build_object('name', 'Ayrılan Ofis', 'phone', '0500 100 00 04')), '10.11.0.4');
  assert (select office_name || phone from lisans.installations where machine = md5('iletisim')) = 'Ayrılan Ofis0500 100 00 04', 'bağı kalkmış lisans numarasıyla gelen bilgi yazılmalı';
  assert not has_function_privilege('anon', 'lisans.own_number(text, text)', 'execute'), 'anon own_number çalıştırabiliyor';
end $$;

-- 9) Bağlı lisansı engelli ya da süresi dolmuş bilgisayarın deneme isteği: hiç denemesi yoksa ya da denemesi sürüyorsa reddedilir; bitmiş deneme olduğu
-- gibi döner; geçerli lisans varsa hiçbir şey değişmez.
do $$
declare
  h record;
  r jsonb;
  k text;
  n int := 0;
begin
  for h in select * from (values
    ('yok', 'yok', null), ('gecerli', 'yok', null), ('engelli', 'yok', 'LICENSE_BLOCKED'), ('bitmis', 'yok', 'LICENSE_EXPIRED'),
    ('yok', 'bitmis', null), ('gecerli', 'bitmis', null), ('engelli', 'bitmis', null), ('bitmis', 'bitmis', null),
    ('engelli', 'suren', 'LICENSE_BLOCKED'), ('bitmis', 'suren', 'LICENSE_EXPIRED'), ('engelli+gecerli', 'yok', null)) v(lisans, deneme, kod)
  loop
    n := n + 1;
    k := md5('hucre ' || n);
    if h.deneme <> 'yok' then
      r := pg_temp.act(jsonb_build_object('machine', k, 'kind', 'trial'), '10.12.0.' || n);
      assert r ->> 'ok' = 'true', 'ön koşul, deneme: ' || r::text;
      if h.deneme = 'bitmis' then update lisans.installations set trial_expires_at = now() - interval '3 days' where machine = k; end if;
    end if;
    if h.lisans <> 'yok' then
      r := pg_temp.op('b', 'create_license', jsonb_build_object('customer', 'Hücre ' || n, 'machine', k));
      assert r ->> 'ok' = 'true', 'ön koşul, lisans: ' || r::text;
      if h.lisans like 'engelli%' then update lisans.licenses set status = 'blocked', message = 'Ödeme bekleniyor.' where machine = k; end if;
      if h.lisans = 'bitmis' then update lisans.licenses set expires_at = now() - interval '2 days' where machine = k; end if;
      if h.lisans = 'engelli+gecerli' then insert into lisans.licenses (id, key, customer, machine) values ('DO-IKINCI-' || n, lisans.new_key(), 'Hücre ' || n, k); end if;
    end if;
    r := pg_temp.act(jsonb_build_object('machine', k, 'kind', 'trial'), '10.12.1.' || n);
    if h.kod is null then
      assert r ->> 'ok' = 'true' and r -> 'claims' ->> 'kind' = 'trial', format('lisans %s, deneme %s: deneme yanıtı değişmemeli: %s', h.lisans, h.deneme, r);
      assert ((r -> 'claims' ->> 'expiresAt')::timestamptz > now()) = (h.deneme <> 'bitmis'), format('lisans %s, deneme %s: denemenin süresi yanlış: %s', h.lisans, h.deneme, r);
    else
      assert r ->> 'code' = h.kod, format('lisans %s, deneme %s: %s beklendi: %s', h.lisans, h.deneme, h.kod, r);
      assert r ->> 'error' = case h.kod when 'LICENSE_BLOCKED' then 'Ödeme bekleniyor.' else 'Bu lisansın süresi dolmuş.' end, 'ret iletisi: ' || r::text;
      assert not r ? 'claims', 'reddedilen isteğe belirteç verilmez: ' || r::text;
      assert (select count(*) from lisans.events where machine = k and type = 'license.rejected') = 1, 'ret kaydı bir kez yazılmalı';
      perform pg_temp.act(jsonb_build_object('machine', k, 'kind', 'trial'), '10.12.1.' || n);
      assert (select count(*) from lisans.events where machine = k and type = 'license.rejected') = 1, 'yinelenen ret yeniden yazılmaz';
      assert (select trial_id is null from lisans.installations where machine = k) = (h.deneme = 'yok'), 'reddedilen istek deneme başlattı';
    end if;
  end loop;
  -- Engel kalkınca deneme yolu yeniden açılır.
  update lisans.licenses set status = 'active' where machine = md5('hucre 3');
  r := pg_temp.act(jsonb_build_object('machine', md5('hucre 3'), 'kind', 'trial'), '10.12.2.1');
  assert r ->> 'ok' = 'true', 'engel kalktıktan sonra: ' || r::text;
end $$;
select 'OPERATOR_GUVENLIK_SQL_TAMAM';
