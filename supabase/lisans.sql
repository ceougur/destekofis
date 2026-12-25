-- DestekOfis lisans servisi — veritabanı (Supabase, PostgreSQL 15+).
--
-- Tablolar "lisans" şemasındadır ve API'ye (PostgREST) açık değildir. Dışarıdan yalnızca public şemadaki dört fonksiyon
-- çağrılabilir: lisans_activate ve lisans_check (programın istekleri), lisans_kapi_durum (mobil kapıcı; salt okur, 2.4.7),
-- lisans_operator (operatör merkezi). Dördü de
-- SECURITY DEFINER çalışır ve ilk parametre olarak API sırrını ister. Sır yalnızca Vercel'deki lisans API'sinde
-- (DESTEKOFIS_API_SECRET) durur; burada SHA-256 özeti saklanır. Operatör parolası bcrypt özetidir; oturumlar sunucu
-- tarafında tutulur (tarayıcı çerezinde yalnızca rastgele belirteç vardır, burada onun özeti).
-- İmza (Ed25519) veritabanında değil Vercel'de atılır: fonksiyonlar imzalanacak iddiaları (claims) döndürür.
--
-- Kurulumdan sonra ayarlar (değerler depoya girmez):
--   insert into lisans.settings (key, value) values
--     ('api_secret_sha256', encode(sha256(convert_to('<API sırrı>', 'UTF8')), 'hex')),
--     ('operator_password', '<bcrypt özeti>');

create schema if not exists lisans;
revoke all on schema lisans from public;

-- ---------- Tablolar ----------
create table if not exists lisans.settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

-- Programı kullanan bilgisayarlar (kurulumlar). Deneme bilgisayar başına bir kez verilir.
create table if not exists lisans.installations (
  machine text primary key check (machine ~ '^[0-9a-f]{32}$'),
  instance_id text not null default '',
  version text not null default '',
  office_name text not null default '',
  contact text not null default '',
  email text not null default '',
  phone text not null default '',
  note text not null default '',
  first_seen timestamptz not null default now(),
  last_seen timestamptz,
  last_check_at timestamptz,
  last_ip text not null default '',
  trial_id text unique,
  trial_started_at timestamptz,
  trial_expires_at timestamptz,
  trial_status text not null default 'active' check (trial_status in ('active', 'blocked')),
  trial_message text not null default ''
);

create table if not exists lisans.licenses (
  id text primary key,
  key text not null unique check (key ~ '^DO(-[0-9A-HJKMNP-TV-Z]{5}){4}$'),
  customer text not null default '',
  contact text not null default '',
  email text not null default '',
  phone text not null default '',
  note text not null default '',
  status text not null default 'active' check (status in ('active', 'blocked')),
  message text not null default '',
  expires_at timestamptz,
  offline boolean not null default false,
  machine text check (machine ~ '^[0-9a-f]{32}$'),
  activated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists licenses_machine_idx on lisans.licenses (machine) where machine is not null;
-- 2.4.7 M2 (kullanıcı kararı 26.10.2026): program başına (iki şirket birlikte) en çok eşli uzaktan cihaz (telefon, tablet,
-- uzak tarayıcı). Lisans belirtecine "mobileDevices" olarak girer; program ve kapıcı bu sınırı uygular. Göç: eski
-- veritabanında sütun eklenir, mevcut lisanslar 3 alır; yeniden koşulabilir (sütun varsa dokunulmaz).
alter table lisans.licenses add column if not exists mobile_devices integer not null default 3
  constraint licenses_mobile_devices_check check (mobile_devices between 0 and 100);

-- Lisansın hangi bilgisayarlara bağlandığının geçmişi (taşınan lisansın eski bilgisayarına durdurma bildirmek için).
create table if not exists lisans.license_bindings (
  id bigint generated always as identity primary key,
  license_id text not null references lisans.licenses (id) on delete cascade,
  machine text not null,
  bound_at timestamptz not null default now(),
  released_at timestamptz
);
create index if not exists license_bindings_idx on lisans.license_bindings (license_id, machine);

create table if not exists lisans.events (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  type text not null,
  actor text not null default 'servis',
  machine text,
  license_id text,
  ip text not null default '',
  detail jsonb not null default '{}'::jsonb
);
create index if not exists events_at_idx on lisans.events (at desc);
create index if not exists events_machine_idx on lisans.events (machine, at desc);
create index if not exists events_license_idx on lisans.events (license_id, at desc);

-- Altyapı kullanımı (operatör merkezi › Altyapı limitleri): her API isteği ve yanıt boyutu gün gün sayılır.
-- Sayım isteğin kendi işleminde yapılır; Vercel'e ya da Supabase'e ek istek atılmaz.
create table if not exists lisans.usage_daily (
  day date not null,
  source text not null check (source in ('program', 'operator')),
  requests bigint not null default 0,
  bytes_out bigint not null default 0,
  primary key (day, source)
);
create index if not exists events_ip_idx on lisans.events (ip, type, at desc);

-- e-Belge kullanımı (2.4.7, EDM iş ortaklığı; operatör merkezi › e-Belge Kullanımı): program her doğrulamada (/v1/check)
-- son 3 ayın (bu ay + önceki 2) ay × ortam başına TOPLAM sayılarını gönderir (usage.edoc). Belge içeriği, alıcı, tutar,
-- VKN/TCKN, belge no ve ETTN GELMEZ. Satır (kurulum, ay, ortam) başınadır ve her doğrulamada baştan yazılır (geç kesinleşen
-- gönderim bir sonraki doğrulamada düzelir). Geçersiz satır yok sayılır; kayıt hatası lisans yanıtını ASLA bozmaz.
create table if not exists lisans.edoc_usage (
  machine text not null references lisans.installations (machine) on delete cascade,
  month text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  env text not null check (env in ('test', 'live')),
  efatura integer not null default 0 check (efatura between 0 and 1000000),
  earsiv integer not null default 0 check (earsiv between 0 and 1000000),
  esmm integer not null default 0 check (esmm between 0 and 1000000),
  license_id text not null default '',
  version text not null default '',
  first_reported_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (machine, month, env)
);
create index if not exists edoc_usage_month_idx on lisans.edoc_usage (env, month);

create table if not exists lisans.sessions (
  token_hash text primary key,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_seen timestamptz not null default now(),
  ip text not null default ''
);

alter table lisans.settings enable row level security;
alter table lisans.usage_daily enable row level security;
alter table lisans.installations enable row level security;
alter table lisans.licenses enable row level security;
alter table lisans.license_bindings enable row level security;
alter table lisans.events enable row level security;
alter table lisans.sessions enable row level security;
alter table lisans.edoc_usage enable row level security;
revoke all on all tables in schema lisans from public;
revoke all on all sequences in schema lisans from public;

-- ---------- Yardımcılar ----------
create or replace function lisans.iso(t timestamptz) returns text
language sql immutable set search_path = '' as $$
  select case when t is null then null else to_char(t at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end
$$;

create or replace function lisans.setting(p_key text, p_default text default null) returns text
language sql stable set search_path = '' as $$
  select coalesce((select s.value from lisans.settings s where s.key = p_key), p_default)
$$;

create or replace function lisans.sha256_hex(p text) returns text
language sql immutable set search_path = '' as $$
  select encode(pg_catalog.sha256(convert_to(coalesce(p, ''), 'UTF8')), 'hex')
$$;

create or replace function lisans.authorized(p_secret text) returns boolean
language sql stable set search_path = '' as $$
  select p_secret is not null and length(p_secret) >= 32
     and lisans.sha256_hex(p_secret) = lisans.setting('api_secret_sha256', '-')
$$;

create or replace function lisans.reject(p_code text, p_error text, p_status int default 409) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('ok', false, 'code', p_code, 'error', p_error, 'status', p_status)
$$;

create or replace function lisans.txt(p_args jsonb, p_key text, p_max int) returns text
language sql immutable set search_path = '' as $$
  select left(btrim(coalesce(p_args ->> p_key, '')), p_max)
$$;

create or replace function lisans.machine_of(p text) returns text
language sql immutable set search_path = '' as $$
  select case when x ~ '^[0-9a-f]{32}$' then x end
  from (select lower(regexp_replace(coalesce(p, ''), '[[:space:]-]', '', 'g')) as x) v
$$;

create or replace function lisans.time_of(p text) returns timestamptz
language plpgsql stable set search_path = '' as $$
begin
  if p is null or btrim(p) = '' then return null; end if;
  return p::timestamptz;
exception when others then
  raise exception 'Tarih okunamadı: %', p;
end $$;

-- Operatörün yazdığı mobil cihaz sınırı: 0–100 tam sayı (JSON sayı ya da rakam dizgesi). Alan yoksa / null ise p_default.
-- Sınır dışı, kesirli ya da sayı olmayan değer reddedilir (sessizce kırpılmaz).
create or replace function lisans.mobile_devices_of(p_args jsonb, p_default int) returns int
language plpgsql immutable set search_path = '' as $$
declare
  v jsonb := p_args -> 'mobileDevices';
  n numeric;
begin
  if v is null or jsonb_typeof(v) = 'null' then return p_default; end if;
  if jsonb_typeof(v) = 'number' then
    n := (v #>> '{}')::numeric;
  elsif jsonb_typeof(v) = 'string' and btrim(v #>> '{}') ~ '^[0-9]{1,3}$' then
    n := btrim(v #>> '{}')::numeric;
  end if;
  if n is null or n <> trunc(n) or n < 0 or n > 100 then
    raise exception 'Mobil cihaz sınırı 0 ile 100 arasında bir tam sayı olmalı.';
  end if;
  return n::int;
end $$;

create or replace function lisans.new_id(p_prefix text) returns text
language sql volatile set search_path = '' as $$
  select p_prefix || '-' || to_char(now() at time zone 'UTC', 'YYYYMMDD') || '-' || upper(encode(extensions.gen_random_bytes(4), 'hex'))
$$;

-- Lisans anahtarı: DO-XXXXX-XXXXX-XXXXX-XXXXX (Crockford base32; O/I/L/U yok, elle yazımda karışmaz).
create or replace function lisans.new_key() returns text
language plpgsql volatile set search_path = '' as $$
declare
  alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  b bytea := extensions.gen_random_bytes(20);
  s text := '';
begin
  for i in 0..19 loop
    s := s || substr(alphabet, (get_byte(b, i) % 32) + 1, 1);
  end loop;
  return 'DO-' || substr(s, 1, 5) || '-' || substr(s, 6, 5) || '-' || substr(s, 11, 5) || '-' || substr(s, 16, 5);
end $$;

create or replace function lisans.log(p_type text, p_actor text, p_machine text, p_license text, p_ip text, p_detail jsonb default '{}'::jsonb) returns void
language sql volatile set search_path = '' as $$
  insert into lisans.events (type, actor, machine, license_id, ip, detail)
  values (p_type, p_actor, p_machine, p_license, coalesce(p_ip, ''), coalesce(p_detail, '{}'::jsonb))
$$;

-- Programın isteğiyle, oturumsuz yazılan ve tekrarlanabilen kayıtlar için: aynı kayıt (tür + bilgisayar + lisans + ayrıntı) günde bir, aynı tür
-- bir adresten günde en çok 5 kez yazılır; hareket listesi tekrarla dolmaz. İsteğin yanıtını değiştirmez. Sınır sayacı olan türler
-- (trial.started, license.not_found) bununla YAZILMAZ: onların her kaydı sayılır.
create or replace function lisans.log_once(p_type text, p_machine text, p_license text, p_ip text, p_detail jsonb default '{}'::jsonb) returns void
language plpgsql volatile set search_path = '' as $$
declare
  d jsonb := coalesce(p_detail, '{}'::jsonb);
begin
  if d = (select e.detail from lisans.events e where e.machine = p_machine and e.type = p_type and e.license_id is not distinct from p_license
          and e.at > now() - interval '1 day' order by e.at desc, e.id desc limit 1) then
    return;
  end if;
  if (select count(*) from lisans.events e where e.ip = coalesce(p_ip, '') and e.type = p_type and e.at > now() - interval '1 day') >= 5 then
    return;
  end if;
  perform lisans.log(p_type, 'servis', p_machine, p_license, p_ip, d);
end $$;

-- Bir API isteğini ve yanıtının boyutunu günün sayacına ekler (program: lisans istekleri; operator: operatör merkezi).
create or replace function lisans.count_usage(p_source text, p_result jsonb) returns void
language sql volatile set search_path = '' as $$
  insert into lisans.usage_daily as t (day, source, requests, bytes_out)
  select current_date, p_source, 1, coalesce(octet_length(p_result::text), 0)
  where p_result ->> 'code' is distinct from 'UNAUTHORIZED' -- API sırrını bilmeyen çağrı sayılmaz
  on conflict (day, source) do update set requests = t.requests + 1, bytes_out = t.bytes_out + excluded.bytes_out
$$;

-- e-Belge kullanım sayısı: JSON tam sayı, 0 ile 1.000.000 arası; değilse null (satır yok sayılır).
create or replace function lisans.edoc_count(p jsonb) returns integer
language plpgsql immutable set search_path = '' as $$
declare
  n numeric;
begin
  if p is null or jsonb_typeof(p) <> 'number' then return null; end if;
  n := (p #>> '{}')::numeric;
  if n < 0 or n > 1000000 or n <> trunc(n) then return null; end if;
  return n::integer;
end $$;

-- Doğrulama isteğindeki usage.edoc satırlarını (kurulum, ay, ortam) başına üzerine yazar; yazılan satır sayısını döndürür.
-- Kabul: usage nesne, edoc dizi ve en çok 12 eleman (fazlası: hepsi yok sayılır); her satırda ay "YYYY-MM" ve
-- [bu ay − 3, bu ay + 1] aralığında (UTC; Türkiye saati ve küçük saat kaymaları için pay), ortam test/live, üç sayı geçerli.
-- Aynı (ay, ortam) iki kez gelirse ilki alınır. Kurulum kaydı yoksa hiçbir şey yazılmaz.
create or replace function lisans.record_edoc_usage(p_machine text, p_body jsonb) returns integer
language plpgsql volatile set search_path = '' as $$
declare
  items jsonb := p_body -> 'usage' -> 'edoc';
  cur date := date_trunc('month', now() at time zone 'UTC')::date;
  lo text := to_char(cur - interval '3 month', 'YYYY-MM');
  hi text := to_char(cur + interval '1 month', 'YYYY-MM');
  n integer := 0;
begin
  if p_machine is null or jsonb_typeof(p_body -> 'usage') is distinct from 'object' or jsonb_typeof(items) is distinct from 'array' then
    return 0;
  end if;
  if jsonb_array_length(items) > 12 then return 0; end if;
  if not exists (select 1 from lisans.installations i where i.machine = p_machine) then return 0; end if;
  insert into lisans.edoc_usage as t (machine, month, env, efatura, earsiv, esmm, license_id, version)
  select distinct on (x.month, x.env) p_machine, x.month, x.env, x.efatura, x.earsiv, x.esmm,
         lisans.txt(p_body, 'licenseId', 64), lisans.txt(p_body, 'version', 20)
  from (
    select e.ord,
           case when jsonb_typeof(e.v -> 'month') = 'string' then e.v ->> 'month' end as month,
           case when jsonb_typeof(e.v -> 'env') = 'string' then e.v ->> 'env' end as env,
           lisans.edoc_count(e.v -> 'efatura') as efatura,
           lisans.edoc_count(e.v -> 'earsiv') as earsiv,
           lisans.edoc_count(e.v -> 'esmm') as esmm
    from jsonb_array_elements(items) with ordinality as e(v, ord)
    where jsonb_typeof(e.v) = 'object'
  ) x
  where x.month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' and x.month between lo and hi and x.env in ('test', 'live')
    and x.efatura is not null and x.earsiv is not null and x.esmm is not null
  order by x.month, x.env, x.ord
  on conflict (machine, month, env) do update set
    efatura = excluded.efatura, earsiv = excluded.earsiv, esmm = excluded.esmm,
    license_id = excluded.license_id, version = excluded.version, updated_at = now();
  get diagnostics n = row_count;
  return n;
end $$;

-- Bir bilgisayara bağlı lisanslardan geçerli olanı (yoksa en son olanı) seçer; p_prefer istenen lisanstır.
create or replace function lisans.best_license(p_machine text, p_prefer text default null) returns setof lisans.licenses
language sql stable set search_path = '' as $$
  select l.* from lisans.licenses l
  where l.machine = p_machine
  order by (l.status = 'active' and (l.expires_at is null or l.expires_at > now())) desc,
           (l.id = p_prefer) desc nulls last,
           l.expires_at desc nulls first,
           l.created_at desc
  limit 1
$$;

-- Gönderilen numara bu bilgisayarın mı: kendi denemesi ya da (geçmişte de olsa) bağlandığı bir lisans.
create or replace function lisans.own_number(p_machine text, p_lid text) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from lisans.installations i where i.machine = p_machine and i.trial_id = p_lid)
      or exists (select 1 from lisans.license_bindings b where b.license_id = p_lid and b.machine = p_machine)
$$;
revoke all on function lisans.own_number(text, text) from public;

create or replace function lisans.trial_claims(i lisans.installations) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'schema', 1, 'product', 'DestekOfis', 'type', 'license-token', 'kind', 'trial',
    'status', i.trial_status, 'licenseId', i.trial_id, 'customer', left(i.office_name, 120), 'machine', i.machine,
    'issuedAt', lisans.iso(now()), 'startsAt', lisans.iso(i.trial_started_at), 'expiresAt', lisans.iso(i.trial_expires_at),
    'offline', false, 'message', left(i.trial_message, 300),
    -- Denemede sınır sabittir (lisanstaki varsayılanla aynı).
    'mobileDevices', 3)
$$;

create or replace function lisans.license_claims(l lisans.licenses, p_machine text default null, p_status text default null, p_message text default null) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'schema', 1, 'product', 'DestekOfis', 'type', 'license-token', 'kind', 'license',
    'status', coalesce(p_status, l.status), 'licenseId', l.id, 'customer', left(l.customer, 120),
    'machine', coalesce(p_machine, l.machine), 'issuedAt', lisans.iso(now()),
    'startsAt', lisans.iso(coalesce(l.activated_at, l.created_at)), 'expiresAt', lisans.iso(l.expires_at),
    'offline', l.offline, 'message', left(coalesce(p_message, l.message), 300),
    'mobileDevices', l.mobile_devices)
$$;

create or replace function lisans.days_left(p timestamptz) returns int
language sql stable set search_path = '' as $$
  select case when p is null then null else greatest(0, ceil(extract(epoch from (p - now())) / 86400))::int end
$$;

-- Kurulumun durumu: licensed · license_expired · trial · trial_expired · blocked · none
create or replace function lisans.state_of(i lisans.installations, l lisans.licenses) returns text
language sql stable set search_path = '' as $$
  select case
    when l.id is not null then
      case when l.status = 'blocked' then 'blocked'
           when l.expires_at is not null and l.expires_at <= now() then 'license_expired'
           else 'licensed' end
    when i.trial_id is not null then
      case when i.trial_status = 'blocked' then 'blocked'
           when i.trial_expires_at <= now() then 'trial_expired'
           else 'trial' end
    else 'none' end
$$;

create or replace function lisans.license_json(l lisans.licenses) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', l.id, 'key', l.key, 'customer', l.customer, 'contact', l.contact, 'email', l.email, 'phone', l.phone,
    'note', l.note, 'status', l.status, 'message', l.message, 'expiresAt', lisans.iso(l.expires_at), 'offline', l.offline,
    'mobileDevices', l.mobile_devices, 'machine', l.machine, 'activatedAt', lisans.iso(l.activated_at), 'createdAt', lisans.iso(l.created_at),
    'updatedAt', lisans.iso(l.updated_at), 'daysLeft', lisans.days_left(l.expires_at),
    'state', case when l.status = 'blocked' then 'blocked'
                  when l.expires_at is not null and l.expires_at <= now() then 'expired'
                  when l.machine is null then 'unused'
                  else 'active' end,
    'everBound', exists (select 1 from lisans.license_bindings b where b.license_id = l.id),
    'installation', (select jsonb_build_object('officeName', i.office_name, 'contact', i.contact, 'email', i.email, 'phone', i.phone,
                                               'lastSeen', lisans.iso(i.last_seen), 'version', i.version)
                     from lisans.installations i where i.machine = l.machine))
$$;

create or replace function lisans.installation_json(i lisans.installations, l lisans.licenses) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    -- Kurulum kaydında boş olan yetkili/e-posta/telefon bağlı lisanstan gösterilir (2.0.8: operatörün lisans verirken
    -- girdiği bilgi "Kurulumlar" ve "Aranması gerekenler"de boş görünüyordu).
    'machine', i.machine, 'officeName', case when i.office_name <> '' then i.office_name else coalesce(l.customer, '') end,
    'contact', case when i.contact <> '' then i.contact else coalesce(l.contact, '') end,
    'email', case when i.email <> '' then i.email else coalesce(l.email, '') end,
    'phone', case when i.phone <> '' then i.phone else coalesce(l.phone, '') end,
    'note', i.note, 'version', i.version, 'firstSeen', lisans.iso(i.first_seen), 'lastSeen', lisans.iso(i.last_seen),
    'lastCheckAt', lisans.iso(i.last_check_at),
    'trial', case when i.trial_id is null then null else jsonb_build_object(
      'id', i.trial_id, 'startedAt', lisans.iso(i.trial_started_at), 'expiresAt', lisans.iso(i.trial_expires_at),
      'status', i.trial_status, 'message', i.trial_message, 'daysLeft', lisans.days_left(i.trial_expires_at)) end,
    'license', case when l.id is null then null else jsonb_build_object(
      'id', l.id, 'key', l.key, 'customer', l.customer, 'status', l.status, 'expiresAt', lisans.iso(l.expires_at),
      'offline', l.offline, 'daysLeft', lisans.days_left(l.expires_at)) end,
    'state', lisans.state_of(i, l))
$$;

-- Müşteri bilgisi tek yerde (2.0.8): kurulum (bilgisayar) kaydı ile ona bağlı lisans birbirini besler. Kural: boş olan
-- alan diğerinden dolar, dolu alan ezilmez. Operatörün lisans verirken girdiği yetkili/telefon/e-posta kuruluma; programın
-- denemenin 3. gününde gönderdiği ya da operatörün kurulum kartına yazdığı bilgi lisansa geçer.
create or replace function lisans.fill_installation(p_machine text, p_office text, p_contact text, p_email text, p_phone text) returns void
language sql volatile set search_path = '' as $$
  update lisans.installations set
    office_name = case when office_name = '' then left(coalesce(p_office, ''), 120) else office_name end,
    contact = case when contact = '' then left(coalesce(p_contact, ''), 120) else contact end,
    email = case when email = '' then left(coalesce(p_email, ''), 160) else email end,
    phone = case when phone = '' then left(coalesce(p_phone, ''), 40) else phone end
  where machine = p_machine
$$;
create or replace function lisans.fill_license(p_license text, p_contact text, p_email text, p_phone text) returns void
language sql volatile set search_path = '' as $$
  update lisans.licenses set
    contact = case when contact = '' then left(coalesce(p_contact, ''), 120) else contact end,
    email = case when email = '' then left(coalesce(p_email, ''), 160) else email end,
    phone = case when phone = '' then left(coalesce(p_phone, ''), 40) else phone end,
    updated_at = case when (contact = '' and coalesce(p_contact, '') <> '') or (email = '' and coalesce(p_email, '') <> '') or (phone = '' and coalesce(p_phone, '') <> '') then now() else updated_at end
  where id = p_license
$$;
-- Kurulumdaki bilgiyi bağlı (etkin) lisansa taşır.
create or replace function lisans.sync_license_from_installation(p_machine text) returns void
language plpgsql volatile set search_path = '' as $$
declare
  inst lisans.installations;
  l lisans.licenses;
begin
  select * into inst from lisans.installations where machine = p_machine;
  if inst.machine is null then return; end if;
  for l in select * from lisans.licenses where machine = p_machine loop
    perform lisans.fill_license(l.id, inst.contact, inst.email, inst.phone);
  end loop;
end $$;

-- Eski imzalar (2.0.8 öncesi) kaldırılır; aksi hâlde varsayılan parametreli yeni imzayla çağrı belirsiz olur.
drop function if exists lisans.touch(text, jsonb, text, text);
drop function if exists lisans.ensure_installation(text, text);

-- Bir kurulum kaydını oluşturur ya da görüldü bilgisini tazeler; lisanstan gelen müşteri bilgisi boş alanları doldurur.
create or replace function lisans.touch(p_machine text, p_body jsonb, p_ip text, p_office text default '', p_contact text default '', p_email text default '', p_phone text default '') returns lisans.installations
language plpgsql volatile set search_path = '' as $$
declare
  inst lisans.installations;
begin
  insert into lisans.installations as t (machine, instance_id, version, last_ip, office_name, contact, email, phone, last_seen)
  values (p_machine, lisans.txt(p_body, 'instanceId', 80), lisans.txt(p_body, 'version', 20), coalesce(p_ip, ''), left(coalesce(p_office, ''), 120),
          left(coalesce(p_contact, ''), 120), left(coalesce(p_email, ''), 160), left(coalesce(p_phone, ''), 40), now())
  on conflict (machine) do update set
    last_seen = now(),
    last_ip = excluded.last_ip,
    instance_id = case when excluded.instance_id <> '' then excluded.instance_id else t.instance_id end,
    version = case when excluded.version <> '' then excluded.version else t.version end,
    office_name = case when t.office_name = '' then excluded.office_name else t.office_name end,
    contact = case when t.contact = '' then excluded.contact else t.contact end,
    email = case when t.email = '' then excluded.email else t.email end,
    phone = case when t.phone = '' then excluded.phone else t.phone end
  returning * into inst;
  return inst;
end $$;

-- Operatörün lisans verdiği bilgisayar henüz kayıtlı değilse ekler (görüldü bilgisine dokunmaz); lisanstaki müşteri
-- bilgisi kurulumun boş alanlarını doldurur.
create or replace function lisans.ensure_installation(p_machine text, p_office text, p_contact text default '', p_email text default '', p_phone text default '') returns void
language sql volatile set search_path = '' as $$
  insert into lisans.installations as t (machine, office_name, contact, email, phone)
  values (p_machine, left(coalesce(p_office, ''), 120), left(coalesce(p_contact, ''), 120), left(coalesce(p_email, ''), 160), left(coalesce(p_phone, ''), 40))
  on conflict (machine) do update set
    office_name = case when t.office_name = '' then excluded.office_name else t.office_name end,
    contact = case when t.contact = '' then excluded.contact else t.contact end,
    email = case when t.email = '' then excluded.email else t.email end,
    phone = case when t.phone = '' then excluded.phone else t.phone end
$$;

-- ---------- Program: etkinleştirme (deneme veya lisans anahtarı) ----------
create or replace function lisans.activate_impl(p_secret text, p_body jsonb, p_ip text) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  m text;
  k text;
  new_trial text;
  recent int;
  days int;
  office jsonb;
  inst lisans.installations;
  lic lisans.licenses;
begin
  if not lisans.authorized(p_secret) then
    return lisans.reject('UNAUTHORIZED', 'Yetkisiz istek.', 401);
  end if;
  if p_body is null or jsonb_typeof(p_body) <> 'object' or p_body ->> 'product' is distinct from 'DestekOfis' then
    return lisans.reject('BAD_REQUEST', 'Geçersiz istek.', 400);
  end if;
  m := lisans.machine_of(p_body ->> 'machine');
  if m is null then
    return lisans.reject('BAD_REQUEST', 'Geçersiz istek.', 400);
  end if;

  if p_body ->> 'kind' = 'trial' then
    select * into inst from lisans.installations where machine = m for update;
    -- Bağlı lisansı engelli ya da süresi dolmuş bilgisayarda yeni (ya da süren) deneme verilmez. Bitmiş deneme aşağıda bugünkü gibi döner.
    select * into lic from lisans.best_license(m);
    if lic.id is not null and (lic.status = 'blocked' or (lic.expires_at is not null and lic.expires_at <= now()))
       and (inst.trial_id is null or (inst.trial_status = 'active' and inst.trial_expires_at > now())) then
      perform lisans.log_once('license.rejected', m, lic.id, p_ip, jsonb_build_object('reason', case when lic.status = 'blocked' then 'blocked' else 'expired' end));
      return case when lic.status = 'blocked'
        then lisans.reject('LICENSE_BLOCKED', coalesce(nullif(lic.message, ''), 'Bu lisans engellenmiş.'))
        else lisans.reject('LICENSE_EXPIRED', 'Bu lisansın süresi dolmuş.') end;
    end if;
    if inst.trial_id is null and coalesce(p_ip, '') <> '' then
      -- Aynı adresin yeni denemeleri sırayla işlenir: aynı anda gelen istekler birbirinin kaydını görür. Beklerken bu bilgisayarın öbür isteği
      -- denemeyi açmış olabilir: satır kilitten sonra yeniden okunur (o istek sayılmaz, denemesi döner).
      perform pg_advisory_xact_lock(hashtextextended('lisans.trial ' || p_ip, 0));
      select * into inst from lisans.installations where machine = m for update;
    end if;
    if inst.trial_id is null then
      select count(*) into recent from lisans.events
      where ip = coalesce(p_ip, '') and type = 'trial.started' and at > now() - interval '1 day';
      if coalesce(p_ip, '') <> '' and recent >= lisans.setting('trial_per_ip_per_day', '5')::int then
        perform lisans.log_once('trial.rate_limited', m, null, p_ip);
        return lisans.reject('RATE_LIMITED', 'Çok sık deneme yapıldı.', 429);
      end if;
    end if;
    days := lisans.setting('trial_days', '30')::int;
    office := case when jsonb_typeof(p_body -> 'office') = 'object' then p_body -> 'office' else '{}'::jsonb end;
    new_trial := lisans.new_id('DEN');
    insert into lisans.installations as t (machine, instance_id, version, last_ip, office_name, contact, email, phone,
                                           trial_id, trial_started_at, trial_expires_at, last_seen)
    values (m, lisans.txt(p_body, 'instanceId', 80), lisans.txt(p_body, 'version', 20), coalesce(p_ip, ''),
            lisans.txt(office, 'name', 120), lisans.txt(office, 'contact', 120), lisans.txt(office, 'email', 160),
            lisans.txt(office, 'phone', 40), new_trial, now(), now() + make_interval(days => days), now())
    on conflict (machine) do update set
      last_seen = now(),
      last_ip = excluded.last_ip,
      instance_id = case when excluded.instance_id <> '' then excluded.instance_id else t.instance_id end,
      version = case when excluded.version <> '' then excluded.version else t.version end,
      office_name = case when t.trial_id is null and excluded.office_name <> '' then excluded.office_name else t.office_name end,
      contact = case when t.trial_id is null and excluded.contact <> '' then excluded.contact else t.contact end,
      email = case when t.trial_id is null and excluded.email <> '' then excluded.email else t.email end,
      phone = case when t.trial_id is null and excluded.phone <> '' then excluded.phone else t.phone end,
      trial_id = coalesce(t.trial_id, excluded.trial_id),
      trial_started_at = coalesce(t.trial_started_at, excluded.trial_started_at),
      trial_expires_at = coalesce(t.trial_expires_at, excluded.trial_expires_at)
    returning * into inst;
    if inst.trial_id = new_trial then
      perform lisans.log('trial.started', 'servis', m, inst.trial_id, p_ip, jsonb_build_object(
        'office', inst.office_name, 'contact', inst.contact, 'email', inst.email, 'phone', inst.phone,
        'version', inst.version, 'expiresAt', lisans.iso(inst.trial_expires_at)));
    else
      perform lisans.log_once('trial.repeated', m, inst.trial_id, p_ip);
    end if;
    return jsonb_build_object('ok', true, 'claims', lisans.trial_claims(inst));
  end if;

  if p_body ->> 'kind' = 'license' then
    k := p_body ->> 'licenseKey';
    select count(*) into recent from lisans.events
    where ip = coalesce(p_ip, '') and type = 'license.not_found' and at > now() - interval '1 hour';
    if coalesce(p_ip, '') <> '' and recent >= 10 then
      return lisans.reject('RATE_LIMITED', 'Çok sık deneme yapıldı.', 429);
    end if;
    select * into lic from lisans.licenses where key = k for update;
    if lic.id is null then
      perform lisans.log('license.not_found', 'servis', m, null, p_ip, jsonb_build_object('keyEnd', right(coalesce(k, ''), 5)));
      return lisans.reject('LICENSE_NOT_FOUND', 'Lisans anahtarı bulunamadı.');
    end if;
    if lic.status = 'blocked' then
      perform lisans.log_once('license.rejected', m, lic.id, p_ip, jsonb_build_object('reason', 'blocked'));
      return lisans.reject('LICENSE_BLOCKED', coalesce(nullif(lic.message, ''), 'Bu lisans engellenmiş.'));
    end if;
    if lic.expires_at is not null and lic.expires_at <= now() then
      perform lisans.log_once('license.rejected', m, lic.id, p_ip, jsonb_build_object('reason', 'expired'));
      return lisans.reject('LICENSE_EXPIRED', 'Bu lisansın süresi dolmuş.');
    end if;
    if lic.machine is not null and lic.machine <> m then
      perform lisans.log_once('license.rejected', m, lic.id, p_ip, jsonb_build_object('reason', 'in_use', 'boundTo', lic.machine));
      return lisans.reject('LICENSE_IN_USE', 'Bu lisans başka bir bilgisayarda etkin.');
    end if;
    perform lisans.touch(m, p_body, p_ip, lic.customer, lic.contact, lic.email, lic.phone);
    if lic.machine is null then
      update lisans.licenses set machine = m, activated_at = now(), updated_at = now() where id = lic.id returning * into lic;
      insert into lisans.license_bindings (license_id, machine) values (lic.id, m);
      perform lisans.log('license.activated', 'servis', m, lic.id, p_ip, jsonb_build_object('customer', lic.customer));
    else
      perform lisans.log_once('license.reactivated', m, lic.id, p_ip);
    end if;
    return jsonb_build_object('ok', true, 'claims', lisans.license_claims(lic));
  end if;

  return lisans.reject('BAD_REQUEST', 'Geçersiz lisans türü.', 400);
end $$;

-- ---------- Program: düzenli doğrulama ----------
-- Bilgisayara bağlı geçerli bir lisans varsa (operatörün panelden verdiği dahil) o döner; yoksa deneme. Lisans başka
-- bilgisayara taşındıysa eski bilgisayara "engellendi" durumlu belirteç döner (program salt okunur olur).
create or replace function lisans.check_impl(p_secret text, p_body jsonb, p_ip text) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  m text;
  lid text;
  inst lisans.installations;
  lic lisans.licenses;
begin
  if not lisans.authorized(p_secret) then
    return lisans.reject('UNAUTHORIZED', 'Yetkisiz istek.', 401);
  end if;
  m := lisans.machine_of(p_body ->> 'machine');
  lid := p_body ->> 'licenseId';
  if p_body ->> 'product' is distinct from 'DestekOfis' or m is null or lid is null or lid = '' then
    return lisans.reject('BAD_REQUEST', 'Geçersiz istek.', 400);
  end if;

  update lisans.installations set
    last_seen = now(), last_check_at = now(), last_ip = coalesce(p_ip, ''),
    version = coalesce(nullif(lisans.txt(p_body, 'version', 20), ''), version),
    instance_id = coalesce(nullif(lisans.txt(p_body, 'instanceId', 80), ''), instance_id)
  where machine = m
  returning * into inst;

  -- Denemenin 3. gününde program firma ve iletişim bilgisini doğrulama isteğiyle gönderir. Numara bu bilgisayarın değilse yalnız yan bilgi
  -- yazılmaz; yanıt değişmez.
  if inst.machine is not null and lisans.own_number(m, lid) and jsonb_typeof(p_body -> 'office') = 'object' and lisans.txt(p_body -> 'office', 'name', 120) <> '' then
    update lisans.installations set
      office_name = lisans.txt(p_body -> 'office', 'name', 120),
      contact = coalesce(nullif(lisans.txt(p_body -> 'office', 'contact', 120), ''), contact),
      email = coalesce(nullif(lisans.txt(p_body -> 'office', 'email', 160), ''), email),
      phone = coalesce(nullif(lisans.txt(p_body -> 'office', 'phone', 40), ''), phone)
    where machine = m
    returning * into inst;
    perform lisans.log_once('installation.contact', m, lid, p_ip, jsonb_build_object(
      'office', inst.office_name, 'contact', inst.contact, 'email', inst.email, 'phone', inst.phone));
    -- Programdan gelen bilgi bağlı lisansın boş alanlarını da doldurur (operatör lisans listesinde de görsün).
    perform lisans.sync_license_from_installation(m);
  end if;

  select * into lic from lisans.best_license(m, lid);
  if lic.id is not null then
    if inst.machine is null then
      inst := lisans.touch(m, p_body, p_ip, lic.customer, lic.contact, lic.email, lic.phone);
      update lisans.installations set last_check_at = now() where machine = m;
    end if;
    if lic.id <> lid and not exists (select 1 from lisans.events e where e.machine = m and e.license_id = lic.id
                                     and e.type = 'license.delivered' and e.at > now() - interval '1 day') then
      perform lisans.log('license.delivered', 'servis', m, lic.id, p_ip, jsonb_build_object('previous', lid));
    end if;
    return jsonb_build_object('ok', true, 'claims', lisans.license_claims(lic));
  end if;

  if inst.trial_id is not null and inst.trial_id = lid then
    return jsonb_build_object('ok', true, 'claims', lisans.trial_claims(inst));
  end if;

  select * into lic from lisans.licenses where id = lid;
  if lic.id is not null and exists (select 1 from lisans.license_bindings b where b.license_id = lid and b.machine = m) then
    if not exists (select 1 from lisans.events e where e.machine = m and e.license_id = lid and e.type = 'license.stop_sent' and e.at > now() - interval '1 day') then
      perform lisans.log('license.stop_sent', 'servis', m, lid, p_ip);
    end if;
    return jsonb_build_object('ok', true, 'claims', lisans.license_claims(lic, m, 'blocked',
      'Bu lisans bu bilgisayardan kaldırıldı (başka bir bilgisayara taşındı).'));
  end if;

  if not exists (select 1 from lisans.events e where e.machine = m and e.type = 'check.unknown' and e.at > now() - interval '1 day') then
    perform lisans.log_once('check.unknown', m, lid, p_ip);
  end if;
  return lisans.reject('LICENSE_NOT_FOUND', 'Lisans bulunamadı.');
end $$;

-- Dışa açık uçlar: gövdeyi çağırır, isteği ve yanıt boyutunu sayar (Altyapı limitleri).
create or replace function public.lisans_activate(p_secret text, p_body jsonb, p_ip text default '') returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  r jsonb;
begin
  r := lisans.activate_impl(p_secret, p_body, p_ip);
  perform lisans.count_usage('program', r);
  return r;
end $$;

create or replace function public.lisans_check(p_secret text, p_body jsonb, p_ip text default '') returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  r jsonb;
begin
  r := lisans.check_impl(p_secret, p_body, p_ip);
  -- e-Belge kullanımı yalnız kabul edilen doğrulamada yazılır; ayrı alt işlemdedir: hata olursa yalnız bu kayıt geri alınır,
  -- lisans yanıtı (r) değişmez.
  if r ->> 'ok' = 'true' and lisans.own_number(lisans.machine_of(p_body ->> 'machine'), p_body ->> 'licenseId') then
    begin
      perform lisans.record_edoc_usage(lisans.machine_of(p_body ->> 'machine'), p_body);
    exception when others then
      raise warning 'e-Belge kullanımı yazılamadı: %', sqlerrm;
    end;
  end if;
  perform lisans.count_usage('program', r);
  return r;
end $$;

-- ---------- Mobil kapıcı: lisans durumu (2.4.7 M3; program deposu docs/mobil/M3-TASARIM.md §8 madde 2) ----------
-- Kapıcı (Cloudflare Worker) ofis sunucusu kapalıyken de lisansın hâlâ geçerli olduğunu öğrenmek için sorar. Karar
-- lisans.check_impl ile AYNIDIR (bağlı geçerli lisans → o; yoksa deneme; taşınmış lisans → "blocked"; hiçbiri → LICENSE_NOT_FOUND),
-- ama hiçbir şey YAZMAZ: son görülme, son doğrulama, IP, sürüm, kurulum kaydı, hareket (license.delivered / stop_sent /
-- check.unknown), e-Belge kullanımı ve Altyapı sayacı (usage_daily) değişmez — ofis kapalıyken "çevrimiçi" görünmesin.
-- STABLE: PostgreSQL bu işlevde (ve çağırdıklarında) INSERT/UPDATE/DELETE'i reddeder; salt okurluk böylece motorca da güvencelidir.
-- check_impl'in karar kısmı değişirse bu da değişmeli (test: test/sql/kapi-durum.sql her dalı lisans_check ile karşılaştırır).
create or replace function lisans.kapi_durum_impl(p_secret text, p_body jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  m text;
  lid text;
  inst lisans.installations;
  lic lisans.licenses;
begin
  if not lisans.authorized(p_secret) then
    return lisans.reject('UNAUTHORIZED', 'Yetkisiz istek.', 401);
  end if;
  m := lisans.machine_of(p_body ->> 'machine');
  lid := p_body ->> 'licenseId';
  if p_body ->> 'product' is distinct from 'DestekOfis' or m is null or lid is null or lid = '' then
    return lisans.reject('BAD_REQUEST', 'Geçersiz istek.', 400);
  end if;

  select * into lic from lisans.best_license(m, lid);
  if lic.id is not null then
    return jsonb_build_object('ok', true, 'claims', lisans.license_claims(lic));
  end if;

  select * into inst from lisans.installations where machine = m;
  if inst.trial_id is not null and inst.trial_id = lid then
    return jsonb_build_object('ok', true, 'claims', lisans.trial_claims(inst));
  end if;

  select * into lic from lisans.licenses where id = lid;
  if lic.id is not null and exists (select 1 from lisans.license_bindings b where b.license_id = lid and b.machine = m) then
    return jsonb_build_object('ok', true, 'claims', lisans.license_claims(lic, m, 'blocked',
      'Bu lisans bu bilgisayardan kaldırıldı (başka bir bilgisayara taşındı).'));
  end if;

  return lisans.reject('LICENSE_NOT_FOUND', 'Lisans bulunamadı.');
end $$;

create or replace function public.lisans_kapi_durum(p_secret text, p_body jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
  select lisans.kapi_durum_impl(p_secret, p_body)
$$;

-- ---------- Operatör işlemleri ----------
create or replace function lisans.op_login(p_password text, p_ip text) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  h text;
  adr text := coalesce(p_ip, '');
  known boolean;
  fails_ip int;
  fails_all int;
  token text;
begin
  -- Aynı adresin girişleri sırayla işlenir: aynı anda gönderilen denemeler birbirinin kaydını görür, sınır aşılmaz.
  perform pg_advisory_xact_lock(hashtextextended('lisans.op_login ' || adr, 0));
  select count(*) filter (where ip = adr), count(*) into fails_ip, fails_all
  from lisans.events where type = 'operator.login_failed' and at > now() - interval '15 minutes';
  -- Genel sınır, son 30 günde giriş yapılmış adrese uygulanmaz: yabancı adreslerin denemeleri operatörü dışarıda bırakamaz.
  known := adr <> '' and exists (select 1 from lisans.events where ip = adr and type = 'operator.login' and at > now() - interval '30 days');
  if fails_ip >= 5 or (fails_all >= 100 and not known) then
    return lisans.reject('LOCKED', 'Çok fazla hatalı deneme yapıldı. 15 dakika sonra tekrar deneyin.', 429);
  end if;
  h := lisans.setting('operator_password');
  if h is null or p_password is null or p_password = '' or extensions.crypt(p_password, h) <> h then
    perform lisans.log('operator.login_failed', 'operator', null, null, p_ip);
    return lisans.reject('PASSWORD', 'Parola yanlış.', 401);
  end if;
  token := encode(extensions.gen_random_bytes(32), 'hex');
  delete from lisans.sessions where expires_at < now();
  insert into lisans.sessions (token_hash, expires_at, ip) values (lisans.sha256_hex(token), now() + interval '12 hours', coalesce(p_ip, ''));
  perform lisans.log('operator.login', 'operator', null, null, p_ip);
  return jsonb_build_object('ok', true, 'token', token, 'expiresAt', lisans.iso(now() + interval '12 hours'));
end $$;

create or replace function lisans.op_overview() returns jsonb
language sql stable set search_path = '' as $$
  with inst as (
    select i.*, lisans.state_of(i, l) as st, l.expires_at as lic_expires
    from lisans.installations i
    left join lateral lisans.best_license(i.machine) l on true
  )
  select jsonb_build_object(
    'ok', true,
    'counts', (select jsonb_build_object(
      'installations', count(*),
      'seenLast7Days', count(*) filter (where last_seen > now() - interval '7 days'),
      'trial', count(*) filter (where st = 'trial'),
      'trialEndingSoon', count(*) filter (where st = 'trial' and trial_expires_at <= now() + interval '7 days'),
      'trialExpired', count(*) filter (where st = 'trial_expired'),
      'licensed', count(*) filter (where st = 'licensed'),
      'licenseExpired', count(*) filter (where st = 'license_expired'),
      'blocked', count(*) filter (where st = 'blocked')) from inst),
    'unusedLicenses', (select count(*) from lisans.licenses l where l.machine is null and l.status = 'active'
                        and (l.expires_at is null or l.expires_at > now())),
    'attention', coalesce((select jsonb_agg(a order by a ->> 'date') from (
      select jsonb_build_object(
        'kind', case st when 'trial' then 'trial_ending' when 'trial_expired' then 'trial_expired'
                        when 'licensed' then 'license_ending' else 'license_expired' end,
        'machine', machine, 'officeName', office_name, 'contact', contact, 'phone', phone, 'email', email,
        'date', lisans.iso(case when st in ('trial', 'trial_expired') then trial_expires_at else lic_expires end)) as a
      from inst
      where (st = 'trial' and trial_expires_at <= now() + interval '7 days')
         or (st = 'trial_expired' and trial_expires_at > now() - interval '30 days')
         or (st = 'licensed' and lic_expires is not null and lic_expires <= now() + interval '30 days')
         or (st = 'license_expired' and lic_expires > now() - interval '30 days')
      order by st in ('licensed', 'license_expired') desc, case when st in ('trial', 'trial_expired') then trial_expires_at else lic_expires end
      limit 300) x), '[]'::jsonb),
    'recent', coalesce((select jsonb_agg(e) from (
      select jsonb_build_object('id', ev.id, 'at', lisans.iso(ev.at), 'type', ev.type, 'actor', ev.actor,
                                'machine', ev.machine, 'licenseId', ev.license_id, 'detail', ev.detail,
                                'officeName', coalesce(nullif(i.office_name, ''), lic.customer)) as e
      from lisans.events ev
      left join lisans.installations i on i.machine = ev.machine
      left join lisans.licenses lic on lic.id = ev.license_id
      where ev.type not in ('operator.login', 'operator.logout', 'check.unknown', 'trial.repeated', 'license.reactivated')
      order by ev.at desc limit 12) y), '[]'::jsonb),
    -- Son girişler hareket listesinden ayrı okunur: listenin 1.000 kayıt sınırı onları düşüremez.
    'logins', coalesce((select jsonb_agg(jsonb_build_object('at', lisans.iso(g.at), 'ip', g.ip) order by g.at desc) from (
      select ev.at, ev.ip from lisans.events ev where ev.type = 'operator.login' order by ev.at desc limit 10) g), '[]'::jsonb))
$$;

create or replace function lisans.op_installations() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('ok', true, 'items', coalesce(jsonb_agg(lisans.installation_json(i, l) order by i.last_seen desc nulls last, i.first_seen desc), '[]'::jsonb))
  from lisans.installations i
  left join lateral lisans.best_license(i.machine) l on true
$$;

create or replace function lisans.op_licenses() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('ok', true, 'items', coalesce(jsonb_agg(lisans.license_json(l) order by l.created_at desc), '[]'::jsonb))
  from lisans.licenses l
$$;

create or replace function lisans.op_events(p_args jsonb) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('ok', true, 'items', coalesce(jsonb_agg(e), '[]'::jsonb)) from (
    select jsonb_build_object('id', ev.id, 'at', lisans.iso(ev.at), 'type', ev.type, 'actor', ev.actor, 'machine', ev.machine,
                              'licenseId', ev.license_id, 'ip', ev.ip, 'detail', ev.detail,
                              'officeName', coalesce(nullif(i.office_name, ''), lic.customer)) as e
    from lisans.events ev
    left join lisans.installations i on i.machine = ev.machine
    left join lisans.licenses lic on lic.id = ev.license_id
    where (p_args ->> 'machine' is null or ev.machine = p_args ->> 'machine')
      and (p_args ->> 'licenseId' is null or ev.license_id = p_args ->> 'licenseId')
    order by ev.at desc
    limit least(greatest(coalesce((p_args ->> 'limit')::int, 300), 1), 1000)) x
$$;

-- Yeni lisans. "machine" verilirse (kurulum kodu) lisans hemen o bilgisayara bağlanır; program bir sonraki
-- doğrulamada lisansı kendiliğinden alır.
create or replace function lisans.op_create_license(p_args jsonb, p_ip text) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  m text;
  exp timestamptz;
  lic lisans.licenses;
  attempt int := 0;
  md int;
begin
  if lisans.txt(p_args, 'customer', 120) = '' then
    raise exception 'Müşteri (ofis) adı gerekli.';
  end if;
  md := lisans.mobile_devices_of(p_args, 3);
  exp := lisans.time_of(p_args ->> 'expiresAt');
  if exp is not null and exp <= now() then
    raise exception 'Bitiş tarihi bugünden sonra olmalı.';
  end if;
  if coalesce(p_args ->> 'machine', '') <> '' then
    m := lisans.machine_of(p_args ->> 'machine');
    if m is null then
      raise exception 'Kurulum kodu geçersiz. 32 karakterli kodu (8 grup) eksiksiz yazın.';
    end if;
  end if;
  loop
    attempt := attempt + 1;
    begin
      insert into lisans.licenses (id, key, customer, contact, email, phone, note, expires_at, offline, mobile_devices, machine, activated_at)
      values (lisans.new_id('LIS'), lisans.new_key(), lisans.txt(p_args, 'customer', 120), lisans.txt(p_args, 'contact', 120),
              lisans.txt(p_args, 'email', 160), lisans.txt(p_args, 'phone', 40), lisans.txt(p_args, 'note', 500), exp,
              coalesce((p_args ->> 'offline')::boolean, false), md, m, case when m is not null then now() end)
      returning * into lic;
      exit;
    exception when unique_violation then
      if attempt >= 5 then raise; end if;
    end;
  end loop;
  if m is not null then
    insert into lisans.license_bindings (license_id, machine) values (lic.id, m);
    perform lisans.ensure_installation(m, lic.customer, lic.contact, lic.email, lic.phone);
  end if;
  perform lisans.log(case when m is null then 'license.created' else 'license.assigned' end, 'operator', m, lic.id, p_ip,
    jsonb_build_object('customer', lic.customer, 'expiresAt', lisans.iso(lic.expires_at), 'offline', lic.offline, 'mobileDevices', lic.mobile_devices));
  return jsonb_build_object('ok', true, 'license', lisans.license_json(lic));
end $$;

create or replace function lisans.op_update_license(p_args jsonb, p_ip text) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  old lisans.licenses;
  lic lisans.licenses;
  exp timestamptz;
  md int;
begin
  select * into old from lisans.licenses where id = p_args ->> 'id' for update;
  if old.id is null then raise exception 'Lisans bulunamadı.'; end if;
  md := lisans.mobile_devices_of(p_args, old.mobile_devices);
  exp := case when p_args ? 'expiresAt' then lisans.time_of(p_args ->> 'expiresAt') else old.expires_at end;
  if p_args ? 'customer' and lisans.txt(p_args, 'customer', 120) = '' then
    raise exception 'Müşteri (ofis) adı boş olamaz.';
  end if;
  update lisans.licenses set
    customer = case when p_args ? 'customer' then lisans.txt(p_args, 'customer', 120) else customer end,
    contact = case when p_args ? 'contact' then lisans.txt(p_args, 'contact', 120) else contact end,
    email = case when p_args ? 'email' then lisans.txt(p_args, 'email', 160) else email end,
    phone = case when p_args ? 'phone' then lisans.txt(p_args, 'phone', 40) else phone end,
    note = case when p_args ? 'note' then lisans.txt(p_args, 'note', 500) else note end,
    message = case when p_args ? 'message' then lisans.txt(p_args, 'message', 300) else message end,
    offline = case when p_args ? 'offline' then coalesce((p_args ->> 'offline')::boolean, false) else offline end,
    mobile_devices = md,
    expires_at = exp,
    updated_at = now()
  where id = old.id
  returning * into lic;
  if old.expires_at is distinct from lic.expires_at then
    perform lisans.log('license.extended', 'operator', lic.machine, lic.id, p_ip,
      jsonb_build_object('from', lisans.iso(old.expires_at), 'to', lisans.iso(lic.expires_at)));
  end if;
  if (old.customer, old.contact, old.email, old.phone, old.note, old.message, old.offline)
     is distinct from (lic.customer, lic.contact, lic.email, lic.phone, lic.note, lic.message, lic.offline) then
    perform lisans.log('license.updated', 'operator', lic.machine, lic.id, p_ip, jsonb_build_object('customer', lic.customer));
  end if;
  if old.mobile_devices is distinct from lic.mobile_devices then
    perform lisans.log('license.mobile_devices', 'operator', lic.machine, lic.id, p_ip,
      jsonb_build_object('from', old.mobile_devices, 'to', lic.mobile_devices));
  end if;
  if lic.machine is not null then perform lisans.fill_installation(lic.machine, lic.customer, lic.contact, lic.email, lic.phone); end if;
  return jsonb_build_object('ok', true, 'license', lisans.license_json(lic));
end $$;

create or replace function lisans.op_set_license_status(p_args jsonb, p_ip text) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  lic lisans.licenses;
  st text := p_args ->> 'status';
begin
  if st not in ('active', 'blocked') then raise exception 'Geçersiz durum.'; end if;
  update lisans.licenses set status = st, updated_at = now(),
    message = case when st = 'blocked' then lisans.txt(p_args, 'message', 300) else '' end
  where id = p_args ->> 'id' returning * into lic;
  if lic.id is null then raise exception 'Lisans bulunamadı.'; end if;
  perform lisans.log(case when st = 'blocked' then 'license.blocked' else 'license.unblocked' end, 'operator', lic.machine, lic.id, p_ip,
    jsonb_build_object('message', lic.message));
  return jsonb_build_object('ok', true, 'license', lisans.license_json(lic));
end $$;

-- Lisansı bilgisayardan ayırır (taşıma): anahtar yeni bilgisayarda yeniden etkinleştirilebilir; eski bilgisayar bir
-- sonraki doğrulamada salt okunur olur.
create or replace function lisans.op_release_license(p_args jsonb, p_ip text) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  old lisans.licenses;
  lic lisans.licenses;
begin
  select * into old from lisans.licenses where id = p_args ->> 'id' for update;
  if old.id is null then raise exception 'Lisans bulunamadı.'; end if;
  if old.machine is null then raise exception 'Bu lisans zaten hiçbir bilgisayara bağlı değil.'; end if;
  update lisans.licenses set machine = null, activated_at = null, updated_at = now() where id = old.id returning * into lic;
  update lisans.license_bindings set released_at = now() where license_id = old.id and machine = old.machine and released_at is null;
  perform lisans.log('license.released', 'operator', old.machine, old.id, p_ip, '{}'::jsonb);
  return jsonb_build_object('ok', true, 'license', lisans.license_json(lic));
end $$;

create or replace function lisans.op_delete_license(p_args jsonb, p_ip text) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  lic lisans.licenses;
begin
  select * into lic from lisans.licenses where id = p_args ->> 'id' for update;
  if lic.id is null then raise exception 'Lisans bulunamadı.'; end if;
  if lic.machine is not null or exists (select 1 from lisans.license_bindings b where b.license_id = lic.id) then
    raise exception 'Kullanılmış bir lisans silinemez. Kullanımı durdurmak için lisansı engelleyin.';
  end if;
  delete from lisans.licenses where id = lic.id;
  perform lisans.log('license.deleted', 'operator', null, lic.id, p_ip, jsonb_build_object('customer', lic.customer));
  return jsonb_build_object('ok', true);
end $$;

-- İnternetsiz etkinleştirme kodu için imzalanacak iddialar. Lisans bir bilgisayara bağlı değilse "machine" (kurulum
-- kodu) ile önce bağlanır.
create or replace function lisans.op_license_code(p_args jsonb, p_ip text) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  lic lisans.licenses;
  m text;
begin
  select * into lic from lisans.licenses where id = p_args ->> 'id' for update;
  if lic.id is null then raise exception 'Lisans bulunamadı.'; end if;
  if lic.status <> 'active' then raise exception 'Engelli lisans için kod üretilemez.'; end if;
  if lic.expires_at is not null and lic.expires_at <= now() then raise exception 'Süresi dolmuş lisans için kod üretilemez; önce süreyi uzatın.'; end if;
  if coalesce(p_args ->> 'machine', '') <> '' then
    m := lisans.machine_of(p_args ->> 'machine');
    if m is null then raise exception 'Kurulum kodu geçersiz. 32 karakterli kodu (8 grup) eksiksiz yazın.'; end if;
  end if;
  if lic.machine is null then
    if m is null then raise exception 'Bu lisans henüz bir bilgisayara bağlı değil. Kurulum kodunu yazın.'; end if;
    update lisans.licenses set machine = m, activated_at = now(), updated_at = now() where id = lic.id returning * into lic;
    insert into lisans.license_bindings (license_id, machine) values (lic.id, m);
    perform lisans.ensure_installation(m, lic.customer, lic.contact, lic.email, lic.phone);
    perform lisans.log('license.assigned', 'operator', m, lic.id, p_ip, jsonb_build_object('customer', lic.customer, 'via', 'code'));
  elsif m is not null and m <> lic.machine then
    raise exception 'Bu lisans başka bir bilgisayara bağlı. Önce "Bilgisayardan ayır" ile ayırın.';
  end if;
  perform lisans.log('license.code_issued', 'operator', lic.machine, lic.id, p_ip, jsonb_build_object('offline', lic.offline));
  return jsonb_build_object('ok', true, 'claims', lisans.license_claims(lic), 'license', lisans.license_json(lic));
end $$;

create or replace function lisans.op_update_installation(p_args jsonb, p_ip text) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  inst lisans.installations;
  l lisans.licenses;
begin
  update lisans.installations set
    office_name = case when p_args ? 'officeName' then lisans.txt(p_args, 'officeName', 120) else office_name end,
    contact = case when p_args ? 'contact' then lisans.txt(p_args, 'contact', 120) else contact end,
    email = case when p_args ? 'email' then lisans.txt(p_args, 'email', 160) else email end,
    phone = case when p_args ? 'phone' then lisans.txt(p_args, 'phone', 40) else phone end,
    note = case when p_args ? 'note' then lisans.txt(p_args, 'note', 500) else note end
  where machine = lisans.machine_of(p_args ->> 'machine')
  returning * into inst;
  if inst.machine is null then raise exception 'Kayıt bulunamadı.'; end if;
  perform lisans.log('installation.updated', 'operator', inst.machine, null, p_ip, '{}'::jsonb);
  perform lisans.sync_license_from_installation(inst.machine);
  select * into l from lisans.best_license(inst.machine);
  return jsonb_build_object('ok', true, 'installation', lisans.installation_json(inst, l));
end $$;

-- Deneme süresini değiştirir (uzatma/kısaltma) veya denemeyi engeller / açar.
create or replace function lisans.op_set_trial(p_args jsonb, p_ip text) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  old lisans.installations;
  inst lisans.installations;
  l lisans.licenses;
  exp timestamptz;
  st text;
begin
  select * into old from lisans.installations where machine = lisans.machine_of(p_args ->> 'machine') for update;
  if old.machine is null then raise exception 'Kayıt bulunamadı.'; end if;
  if old.trial_id is null then raise exception 'Bu bilgisayarda deneme başlatılmamış.'; end if;
  exp := case when p_args ? 'expiresAt' then lisans.time_of(p_args ->> 'expiresAt') else old.trial_expires_at end;
  if exp is null then raise exception 'Deneme bitiş tarihi gerekli.'; end if;
  st := coalesce(p_args ->> 'status', old.trial_status);
  if st not in ('active', 'blocked') then raise exception 'Geçersiz durum.'; end if;
  update lisans.installations set trial_expires_at = exp, trial_status = st,
    trial_message = case when st = 'blocked' then lisans.txt(p_args, 'message', 300) else '' end
  where machine = old.machine returning * into inst;
  if old.trial_expires_at is distinct from inst.trial_expires_at then
    perform lisans.log('trial.extended', 'operator', inst.machine, inst.trial_id, p_ip,
      jsonb_build_object('from', lisans.iso(old.trial_expires_at), 'to', lisans.iso(inst.trial_expires_at)));
  end if;
  if old.trial_status is distinct from inst.trial_status then
    perform lisans.log(case when st = 'blocked' then 'trial.blocked' else 'trial.unblocked' end, 'operator', inst.machine, inst.trial_id, p_ip,
      jsonb_build_object('message', inst.trial_message));
  end if;
  select * into l from lisans.best_license(inst.machine);
  return jsonb_build_object('ok', true, 'installation', lisans.installation_json(inst, l));
end $$;

-- KVKK: kurulumun kişisel bilgilerini siler (kurulum kodu ve deneme tarihleri kalır; deneme tekrar verilmez).
create or replace function lisans.op_forget_installation(p_args jsonb, p_ip text) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  inst lisans.installations;
  l lisans.licenses;
begin
  update lisans.installations set office_name = '', contact = '', email = '', phone = '', last_ip = '',
    note = 'Kişisel bilgiler silindi (KVKK) · ' || to_char(now() at time zone 'Europe/Istanbul', 'DD.MM.YYYY')
  where machine = lisans.machine_of(p_args ->> 'machine')
  returning * into inst;
  if inst.machine is null then raise exception 'Kayıt bulunamadı.'; end if;
  -- Geçmiş: bilgisayarın kayıtları ve ona bağlanmış lisansların bilgisayarsız kayıtları (lisans açılırken yazılan ad). Lisans sonradan başka bir
  -- bilgisayara geçtiyse onun geçmişi durur. Operatörün kendi işlemlerinin adresi kişisel bilgi değildir, iz olarak kalır.
  update lisans.events set detail = detail - 'office' - 'contact' - 'email' - 'phone' - 'customer', ip = case when actor = 'operator' then ip else '' end
  where machine = inst.machine
     or (machine is null and license_id in (select b.license_id from lisans.license_bindings b where b.machine = inst.machine));
  perform lisans.log('installation.forgotten', 'operator', inst.machine, null, p_ip, '{}'::jsonb);
  select * into l from lisans.best_license(inst.machine);
  return jsonb_build_object('ok', true, 'installation', lisans.installation_json(inst, l));
end $$;

create or replace function lisans.op_change_password(p_args jsonb, p_session_hash text, p_ip text) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  h text := lisans.setting('operator_password');
  nxt text := coalesce(p_args ->> 'next', '');
  fails int;
begin
  -- Açık kalmış bir oturumla mevcut parola tahmin edilemesin: yanlış deneme kaydedilir, 15 dakikada beşincisinde o oturum kapanır. Kayıt kalsın
  -- diye hata yerine yanıt döner (raise yazılanı geri alır). İstekler sırayla işlenir: kilidi operator_impl alır.
  select count(*) into fails from lisans.events where type = 'operator.password_failed' and at > now() - interval '15 minutes';
  if fails >= 5 then
    return lisans.reject('LOCKED', 'Mevcut parola art arda yanlış yazıldı. 15 dakika sonra tekrar deneyin.', 429);
  end if;
  if h is null or extensions.crypt(coalesce(p_args ->> 'current', ''), h) <> h then
    perform lisans.log('operator.password_failed', 'operator', null, null, p_ip);
    if fails = 4 then
      delete from lisans.sessions where token_hash = p_session_hash;
      return lisans.reject('SESSION', 'Mevcut parola beş kez yanlış yazıldı; güvenlik için oturumunuz kapatıldı. Lütfen yeniden giriş yapın.', 401);
    end if;
    return lisans.reject('INVALID', 'Mevcut parola yanlış.', 400);
  end if;
  if length(nxt) < 8 then raise exception 'Yeni parola en az 8 karakter olmalı.'; end if;
  -- Parola özeti (bcrypt) 72 baytı okur; Türkçe harfler iki bayttır.
  if octet_length(nxt) > 72 then raise exception 'Yeni parola çok uzun: en fazla 72 karakter olabilir (ş, ğ, ı gibi harfler iki sayılır).'; end if;
  update lisans.settings set value = extensions.crypt(nxt, extensions.gen_salt('bf', 10)), updated_at = now() where key = 'operator_password';
  delete from lisans.sessions where token_hash <> p_session_hash;
  perform lisans.log('operator.password_changed', 'operator', null, null, p_ip);
  return jsonb_build_object('ok', true);
end $$;

-- ---------- Altyapı limitleri (operatör merkezi › Özet) ----------
-- Varsayılan kotalar: Vercel Hobby (aylık 1 milyon fonksiyon çağrısı, 100 GB veri aktarımı) ve Supabase Free
-- (500 MB veritabanı, aylık 5 GB egress). Operatör Ayarlar'dan değiştirebilir ('infra_limits' ayarı).
create or replace function lisans.infra_limits() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('vercelRequests', 1000000, 'vercelTransferGb', 100, 'supabaseDbMb', 500, 'supabaseEgressGb', 5, 'cycleDay', 1)
         || coalesce(nullif(lisans.setting('infra_limits'), '')::jsonb, '{}'::jsonb)
$$;

create or replace function lisans.infra_level(p_pct numeric) returns text
language sql immutable as $$
  select case when p_pct >= 90 then 'bad' when p_pct >= 70 then 'warn' else 'ok' end
$$;

-- Bu dönemin (kota döngüsü) kullanımı, veritabanı boyutu ve kotaya oranı; %70'i aşan ölçü günde bir kez hareketlere yazılır.
create or replace function lisans.op_infra(p_args jsonb) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  lim jsonb := lisans.infra_limits();
  cycle_day int := greatest(1, least(28, coalesce((lim ->> 'cycleDay')::int, 1)));
  overhead int := 420; -- HTTP başlıkları ve zarf: yanıt başına yaklaşık ek bayt (yaklaşık ölçüm)
  period_start date;
  period_end date;
  db_bytes bigint;
  req_month bigint;
  bytes_month bigint;
  req_prog bigint;
  req_today bigint;
  bytes_today bigint;
  last_at timestamptz;
  first_day date;
  vercel_requests_pct numeric;
  vercel_transfer_pct numeric;
  db_pct numeric;
  egress_pct numeric;
  worst text := 'ok';
  metric record;
begin
  period_start := case when extract(day from current_date)::int >= cycle_day
    then make_date(extract(year from current_date)::int, extract(month from current_date)::int, cycle_day)
    else (make_date(extract(year from current_date)::int, extract(month from current_date)::int, cycle_day) - interval '1 month')::date end;
  period_end := (period_start + interval '1 month')::date;
  db_bytes := pg_database_size(current_database());
  select coalesce(sum(requests), 0), coalesce(sum(bytes_out), 0), coalesce(sum(requests) filter (where source = 'program'), 0)
    into req_month, bytes_month, req_prog
  from lisans.usage_daily where day >= period_start and day < period_end;
  select coalesce(sum(requests), 0), coalesce(sum(bytes_out), 0) into req_today, bytes_today from lisans.usage_daily where day = current_date;
  select min(day) into first_day from lisans.usage_daily;
  select max(last_seen) into last_at from lisans.installations;

  vercel_requests_pct := round(100.0 * req_month / greatest(1, (lim ->> 'vercelRequests')::numeric), 1);
  vercel_transfer_pct := round(100.0 * (bytes_month + req_month * overhead) / greatest(1, (lim ->> 'vercelTransferGb')::numeric * 1073741824), 2);
  db_pct := round(100.0 * db_bytes / greatest(1, (lim ->> 'supabaseDbMb')::numeric * 1048576), 1);
  egress_pct := round(100.0 * (bytes_month + req_month * overhead) / greatest(1, (lim ->> 'supabaseEgressGb')::numeric * 1073741824), 2);

  -- %70 ve %90 eşikleri: günde bir kez hareket kaydı (Özet › Son hareketler ve Hareketler'de görünür).
  for metric in select * from (values
      ('vercel.requests', vercel_requests_pct), ('vercel.transfer', vercel_transfer_pct),
      ('supabase.db', db_pct), ('supabase.egress', egress_pct)) as m(name, pct) loop
    if lisans.infra_level(metric.pct) = 'bad' then worst := 'bad'; elsif lisans.infra_level(metric.pct) = 'warn' and worst <> 'bad' then worst := 'warn'; end if;
    if metric.pct >= 70 and not exists (select 1 from lisans.events e where e.type = 'infra.warning' and e.at >= current_date
                                        and e.detail ->> 'metric' = metric.name) then
      perform lisans.log('infra.warning', 'servis', null, null, '', jsonb_build_object('metric', metric.name, 'pct', metric.pct,
        'level', lisans.infra_level(metric.pct)));
    end if;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'level', worst,
    'period', jsonb_build_object('start', period_start, 'end', period_end, 'daysLeft', greatest(0, period_end - current_date), 'cycleDay', cycle_day),
    'limits', lim,
    'measuredSince', first_day,
    'lastRequestAt', lisans.iso(last_at),
    'vercel', jsonb_build_object(
      'requests', req_month, 'requestsLimit', (lim ->> 'vercelRequests')::bigint, 'requestsPct', vercel_requests_pct,
      'transferBytes', bytes_month + req_month * overhead, 'transferLimitBytes', ((lim ->> 'vercelTransferGb')::numeric * 1073741824)::bigint, 'transferPct', vercel_transfer_pct,
      'todayRequests', req_today, 'programRequests', req_prog,
      'level', lisans.infra_level(greatest(vercel_requests_pct, vercel_transfer_pct))),
    'supabase', jsonb_build_object(
      'dbBytes', db_bytes, 'dbLimitBytes', ((lim ->> 'supabaseDbMb')::numeric * 1048576)::bigint, 'dbPct', db_pct,
      'egressBytes', bytes_month + req_month * overhead, 'egressLimitBytes', ((lim ->> 'supabaseEgressGb')::numeric * 1073741824)::bigint, 'egressPct', egress_pct,
      'rows', jsonb_build_object('installations', (select count(*) from lisans.installations), 'licenses', (select count(*) from lisans.licenses),
                                 'events', (select count(*) from lisans.events)),
      'level', lisans.infra_level(greatest(db_pct, egress_pct))),
    'daily', coalesce((select jsonb_agg(d order by d ->> 'day') from (
      select jsonb_build_object('day', day, 'requests', sum(requests), 'bytes', sum(bytes_out)) as d
      from lisans.usage_daily where day > current_date - 14 group by day) x), '[]'::jsonb));
end $$;

-- e-Belge kullanımı (operatör merkezi): ofis × ay; ortam süzgeci (varsayılan canlı), isteğe bağlı ay. Ay sonunda EDM'nin
-- raporuyla karşılaştırmak içindir. months: bu ortamda veri olan aylar (yeniden eskiye).
create or replace function lisans.op_edoc_usage(p_args jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  e text := case when p_args ->> 'env' = 'test' then 'test' else 'live' end;
  mo text := case when coalesce(p_args ->> 'month', '') ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then p_args ->> 'month' end;
begin
  return jsonb_build_object(
    'ok', true,
    'env', e,
    'month', mo,
    'months', coalesce((select jsonb_agg(m order by m desc) from (select distinct u.month as m from lisans.edoc_usage u where u.env = e) x), '[]'::jsonb),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'machine', u.machine, 'month', u.month, 'env', u.env,
        'officeName', coalesce(nullif(i.office_name, ''), l.customer, ''), 'licenseKey', l.key,
        'efatura', u.efatura, 'earsiv', u.earsiv, 'esmm', u.esmm, 'total', u.efatura + u.earsiv + u.esmm,
        'version', u.version, 'updatedAt', lisans.iso(u.updated_at))
        order by u.month desc, lower(coalesce(nullif(i.office_name, ''), l.customer, '')), u.machine)
      from lisans.edoc_usage u
      join lisans.installations i on i.machine = u.machine
      left join lateral lisans.best_license(u.machine) l on true
      where u.env = e and (mo is null or u.month = mo)), '[]'::jsonb));
end $$;

-- Kotaları değiştirir (plan değişince). Sayılar pozitif; döngü günü 1–28.
create or replace function lisans.op_update_infra_limits(p_args jsonb, p_ip text) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  v jsonb := '{}'::jsonb;
  k text;
  n numeric;
begin
  foreach k in array array['vercelRequests', 'vercelTransferGb', 'supabaseDbMb', 'supabaseEgressGb', 'cycleDay'] loop
    if p_args ? k then
      begin
        n := (p_args ->> k)::numeric;
      exception when others then
        raise exception 'Geçersiz sayı: %', k;
      end;
      if k = 'cycleDay' then
        if n < 1 or n > 28 or n <> trunc(n) then raise exception 'Dönem başlangıç günü 1 ile 28 arasında olmalı.'; end if;
      elsif n <= 0 then
        raise exception 'Kota sıfırdan büyük olmalı: %', k;
      end if;
      v := v || jsonb_build_object(k, n);
    end if;
  end loop;
  insert into lisans.settings (key, value) values ('infra_limits', (lisans.infra_limits() || v)::text)
  on conflict (key) do update set value = excluded.value, updated_at = now();
  perform lisans.log('infra.limits_updated', 'operator', null, null, p_ip, v);
  return jsonb_build_object('ok', true, 'limits', lisans.infra_limits());
end $$;

-- Operatör merkezinin tek giriş noktası. "login" ve "ping" dışındaki işlemler geçerli bir oturum ister.
create or replace function lisans.operator_impl(p_secret text, p_session text, p_action text, p_args jsonb, p_ip text) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  sess lisans.sessions;
  args jsonb := case when jsonb_typeof(p_args) = 'object' then p_args else '{}'::jsonb end;
begin
  if not lisans.authorized(p_secret) then
    return lisans.reject('UNAUTHORIZED', 'Yetkisiz istek.', 401);
  end if;
  if p_action = 'ping' then
    return jsonb_build_object('ok', true, 'time', lisans.iso(now()));
  end if;
  if p_action = 'login' then
    return lisans.op_login(args ->> 'password', p_ip);
  end if;
  select * into sess from lisans.sessions
  where token_hash = lisans.sha256_hex(p_session) and p_session is not null and expires_at > now();
  if sess.token_hash is null then
    return lisans.reject('SESSION', 'Oturumunuz kapandı. Lütfen yeniden giriş yapın.', 401);
  end if;
  -- Parola değiştirme sırayla işlenir. Kilit oturum satırından ÖNCE alınır: değişiklik öbür oturumları siler, karşılıklı bekleme olmasın.
  if p_action = 'change_password' then
    perform pg_advisory_xact_lock(hashtextextended('lisans.op_change_password', 0));
  end if;
  update lisans.sessions set last_seen = now() where token_hash = sess.token_hash;
  if not found then -- beklerken kapatılmış oturum
    return lisans.reject('SESSION', 'Oturumunuz kapandı. Lütfen yeniden giriş yapın.', 401);
  end if;
  begin
    case p_action
      when 'me' then
        return jsonb_build_object('ok', true, 'session', jsonb_build_object('createdAt', lisans.iso(sess.created_at), 'expiresAt', lisans.iso(sess.expires_at)));
      when 'logout' then
        delete from lisans.sessions where token_hash = sess.token_hash;
        return jsonb_build_object('ok', true);
      when 'overview' then return lisans.op_overview();
      when 'installations' then return lisans.op_installations();
      when 'licenses' then return lisans.op_licenses();
      when 'events' then return lisans.op_events(args);
      when 'create_license' then return lisans.op_create_license(args, p_ip);
      when 'update_license' then return lisans.op_update_license(args, p_ip);
      when 'set_license_status' then return lisans.op_set_license_status(args, p_ip);
      when 'release_license' then return lisans.op_release_license(args, p_ip);
      when 'delete_license' then return lisans.op_delete_license(args, p_ip);
      when 'license_code' then return lisans.op_license_code(args, p_ip);
      when 'update_installation' then return lisans.op_update_installation(args, p_ip);
      when 'set_trial' then return lisans.op_set_trial(args, p_ip);
      when 'forget_installation' then return lisans.op_forget_installation(args, p_ip);
      when 'change_password' then return lisans.op_change_password(args, sess.token_hash, p_ip);
      when 'infra' then return lisans.op_infra(args);
      when 'update_infra_limits' then return lisans.op_update_infra_limits(args, p_ip);
      when 'edoc_usage' then return lisans.op_edoc_usage(args);
      else return lisans.reject('BAD_ACTION', 'Bilinmeyen işlem.', 400);
    end case;
  exception
    when raise_exception then return lisans.reject('INVALID', sqlerrm, 400);
    when others then return lisans.reject('DB_ERROR', 'Veritabanı hatası: ' || sqlerrm, 500);
  end;
end $$;

-- Dışa açık operatör ucu: gövdeyi çağırır, isteği ve yanıt boyutunu sayar ("ping" servis sağlık denetimidir; program tarafında sayılır).
create or replace function public.lisans_operator(p_secret text, p_session text, p_action text, p_args jsonb default '{}'::jsonb, p_ip text default '') returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  r jsonb;
begin
  r := lisans.operator_impl(p_secret, p_session, p_action, p_args, p_ip);
  perform lisans.count_usage(case when p_action = 'ping' then 'program' else 'operator' end, r);
  return r;
end $$;

-- ---------- Yetkiler ----------
revoke all on all functions in schema lisans from public;
revoke all on function public.lisans_activate(text, jsonb, text) from public;
revoke all on function public.lisans_check(text, jsonb, text) from public;
revoke all on function public.lisans_operator(text, text, text, jsonb, text) from public;
revoke all on function public.lisans_kapi_durum(text, jsonb) from public;
grant execute on function public.lisans_activate(text, jsonb, text) to anon, service_role;
grant execute on function public.lisans_check(text, jsonb, text) to anon, service_role;
grant execute on function public.lisans_operator(text, text, text, jsonb, text) to anon, service_role;
grant execute on function public.lisans_kapi_durum(text, jsonb) to anon, service_role;
