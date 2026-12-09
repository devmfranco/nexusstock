-- NexusStock · esquema inicial
-- Inventario multi-almacén, órdenes de compra y facturación e-CF (DGII, República Dominicana).
-- Cada empresa (organización) ve solo sus datos: Row Level Security en todas las tablas.
-- Las escrituras pasan por funciones (RPC) que validan permisos y mantienen el inventario consistente.

create extension if not exists pgcrypto;

-- Todo vive en el schema "nexusstock" para poder compartir un mismo proyecto de Supabase con otras apps.
-- En Supabase: Settings › Data API › Exposed schemas → agrega "nexusstock".
create schema if not exists nexusstock;
grant usage on schema nexusstock to anon, authenticated;


-- ───────────────────────── Empresas y usuarios ─────────────────────────
create table nexusstock.organizations (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(btrim(name)) between 2 and 120),
  rnc         text check (rnc ~ '^(\d{9}|\d{11})$'),
  address     text check (length(address) <= 200),
  itbis_rate  numeric(5,4) not null default 0.18 check (itbis_rate between 0 and 1),
  seq_po      integer not null default 1,
  seq_e31     bigint  not null default 1,
  seq_e32     bigint  not null default 1,
  created_at  timestamptz not null default now()
);

create table nexusstock.memberships (
  org_id     uuid not null references nexusstock.organizations on delete cascade,
  user_id    uuid not null references auth.users on delete cascade,
  role       text not null default 'admin' check (role in ('admin', 'ventas', 'almacen')),
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index on nexusstock.memberships (user_id);

-- ¿El usuario actual pertenece a la empresa? (con roles opcionales)
create or replace function nexusstock.has_role(o uuid, roles text[] default null)
returns boolean language sql stable security definer set search_path = nexusstock, public as $$
  select exists (
    select 1 from nexusstock.memberships m
    where m.org_id = o and m.user_id = auth.uid() and (roles is null or m.role = any (roles))
  );
$$;

create or replace function nexusstock.require_role(o uuid, roles text[] default null)
returns void language plpgsql stable security definer set search_path = nexusstock, public as $$
begin
  if auth.uid() is null then raise exception 'No has iniciado sesión' using errcode = '28000'; end if;
  if not nexusstock.has_role(o, roles) then raise exception 'No tienes permiso para esta acción' using errcode = '42501'; end if;
end $$;

-- ───────────────────────── Catálogo e inventario ─────────────────────────
create table nexusstock.warehouses (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references nexusstock.organizations on delete cascade,
  name       text not null check (length(btrim(name)) between 2 and 80),
  created_at timestamptz not null default now(),
  unique (org_id, name)
);

create table nexusstock.products (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references nexusstock.organizations on delete cascade,
  sku              text not null check (length(btrim(sku)) between 1 and 40),
  name             text not null check (length(btrim(name)) between 2 and 160),
  category         text not null default 'General',
  unit             text not null default 'ud.',
  cost             numeric(14,2) not null default 0 check (cost >= 0),
  price            numeric(14,2) not null default 0 check (price >= 0),
  lead_time_weeks  integer not null default 2 check (lead_time_weeks between 1 and 52),
  active           boolean not null default true,
  created_at       timestamptz not null default now(),
  unique (org_id, sku)
);

create table nexusstock.stock (
  org_id       uuid not null references nexusstock.organizations on delete cascade,
  product_id   uuid not null references nexusstock.products on delete cascade,
  warehouse_id uuid not null references nexusstock.warehouses on delete cascade,
  qty          numeric(14,3) not null default 0 check (qty >= 0),
  primary key (product_id, warehouse_id)
);
create index on nexusstock.stock (org_id);

create table nexusstock.movements (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references nexusstock.organizations on delete cascade,
  created_at   timestamptz not null default now(),
  product_id   uuid not null references nexusstock.products on delete cascade,
  type         text not null check (type in ('entrada', 'salida', 'traspaso', 'venta', 'ajuste', 'anulacion')),
  qty          numeric(14,3) not null,
  from_wh      uuid references nexusstock.warehouses on delete set null,
  to_wh        uuid references nexusstock.warehouses on delete set null,
  note         text not null default '',
  user_id      uuid references auth.users on delete set null
);
create index on nexusstock.movements (org_id, created_at desc);
create index on nexusstock.movements (product_id, type, created_at);

-- Ventas semanales históricas importadas (para que el pronóstico tenga datos desde el día uno).
create table nexusstock.sales_history (
  org_id     uuid not null references nexusstock.organizations on delete cascade,
  product_id uuid not null references nexusstock.products on delete cascade,
  week_start date not null,
  qty        numeric(14,3) not null check (qty >= 0),
  primary key (product_id, week_start)
);

-- ───────────────────────── Compras ─────────────────────────
create table nexusstock.suppliers (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references nexusstock.organizations on delete cascade,
  name       text not null check (length(btrim(name)) between 2 and 120),
  rnc        text check (rnc ~ '^(\d{9}|\d{11})$'),
  unique (org_id, name)
);

create table nexusstock.purchase_orders (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references nexusstock.organizations on delete cascade,
  folio        text not null,
  created_at   timestamptz not null default now(),
  supplier     text not null,
  product_id   uuid not null references nexusstock.products on delete restrict,
  qty          numeric(14,3) not null check (qty > 0),
  warehouse_id uuid not null references nexusstock.warehouses on delete restrict,
  cost         numeric(14,2) not null check (cost >= 0),
  status       text not null default 'pendiente' check (status in ('pendiente', 'recibida', 'cancelada')),
  unique (org_id, folio)
);

-- ───────────────────────── Facturación e-CF ─────────────────────────
create table nexusstock.invoices (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references nexusstock.organizations on delete cascade,
  encf         text not null check (encf ~ '^E3[12]\d{10}$'),
  ecf_type     text not null check (ecf_type in ('31', '32')),
  created_at   timestamptz not null default now(),
  customer     text not null,
  rnc          text check (rnc = '' or rnc ~ '^(\d{9}|\d{11})$'),
  payment      text not null check (payment in ('contado', 'credito')),
  warehouse_id uuid not null references nexusstock.warehouses on delete restrict,
  subtotal     numeric(14,2) not null,
  itbis        numeric(14,2) not null,
  total        numeric(14,2) not null,
  status       text not null default 'emitida' check (status in ('emitida', 'anulada')),
  user_id      uuid references auth.users on delete set null,
  unique (org_id, encf),
  check (ecf_type = '32' or (rnc is not null and rnc <> ''))
);
create index on nexusstock.invoices (org_id, created_at desc);

create table nexusstock.invoice_lines (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references nexusstock.organizations on delete cascade,
  invoice_id  uuid not null references nexusstock.invoices on delete cascade,
  product_id  uuid not null references nexusstock.products on delete restrict,
  description text not null,
  qty         numeric(14,3) not null check (qty > 0),
  price       numeric(14,2) not null check (price >= 0)
);
create index on nexusstock.invoice_lines (invoice_id);

-- ───────────────────────── Seguridad: lectura solo de tu empresa ─────────────────────────
do $$
declare t text;
begin
  foreach t in array array['organizations','memberships','warehouses','products','stock','movements','sales_history','suppliers','purchase_orders','invoices','invoice_lines'] loop
    execute format('alter table nexusstock.%I enable row level security', t);
    execute format('revoke all on nexusstock.%I from anon, authenticated', t);
    execute format('grant select on nexusstock.%I to authenticated', t);
  end loop;
end $$;

create policy org_read on nexusstock.organizations for select to authenticated using (nexusstock.has_role(id));
create policy member_read on nexusstock.memberships for select to authenticated using (nexusstock.has_role(org_id));
do $$
declare t text;
begin
  foreach t in array array['warehouses','products','stock','movements','sales_history','suppliers','purchase_orders','invoices','invoice_lines'] loop
    execute format('create policy org_read on nexusstock.%I for select to authenticated using (nexusstock.has_role(org_id))', t);
  end loop;
end $$;

-- ───────────────────────── Funciones (todas las escrituras) ─────────────────────────

-- Crea la empresa del usuario que se acaba de registrar y lo hace administrador.
create or replace function nexusstock.create_organization(p_name text, p_rnc text default null, p_address text default null, p_warehouse text default 'Almacén principal')
returns uuid language plpgsql security definer set search_path = nexusstock, public as $$
declare o uuid;
begin
  if auth.uid() is null then raise exception 'No has iniciado sesión' using errcode = '28000'; end if;
  insert into organizations (name, rnc, address) values (btrim(p_name), nullif(regexp_replace(coalesce(p_rnc, ''), '\D', '', 'g'), ''), nullif(btrim(p_address), ''))
    returning id into o;
  insert into memberships (org_id, user_id, role) values (o, auth.uid(), 'admin');
  insert into warehouses (org_id, name) values (o, coalesce(nullif(btrim(p_warehouse), ''), 'Almacén principal'));
  return o;
end $$;

create or replace function nexusstock.update_organization(p_org uuid, p_name text, p_rnc text, p_address text)
returns void language plpgsql security definer set search_path = nexusstock, public as $$
begin
  perform require_role(p_org, array['admin']);
  update organizations set name = btrim(p_name), rnc = nullif(regexp_replace(coalesce(p_rnc, ''), '\D', '', 'g'), ''), address = nullif(btrim(p_address), '')
  where id = p_org;
end $$;

-- Agrega a un compañero que ya tenga cuenta en NexusStock.
create or replace function nexusstock.add_member(p_org uuid, p_email text, p_role text)
returns void language plpgsql security definer set search_path = nexusstock, public as $$
declare u uuid;
begin
  perform require_role(p_org, array['admin']);
  select id into u from auth.users where lower(email) = lower(btrim(p_email));
  if u is null then raise exception 'No existe una cuenta con ese correo. Pídele que se registre primero.' using errcode = 'P0002'; end if;
  insert into memberships (org_id, user_id, role) values (p_org, u, p_role)
    on conflict (org_id, user_id) do update set role = excluded.role;
end $$;

create or replace function nexusstock.remove_member(p_org uuid, p_user uuid)
returns void language plpgsql security definer set search_path = nexusstock, public as $$
begin
  perform require_role(p_org, array['admin']);
  if p_user = auth.uid() then raise exception 'No puedes quitarte a ti mismo' using errcode = '22023'; end if;
  delete from memberships where org_id = p_org and user_id = p_user;
end $$;

-- Lista de miembros con su correo (auth.users no es legible desde el cliente).
create or replace function nexusstock.list_members(p_org uuid)
returns table (user_id uuid, email text, role text, created_at timestamptz)
language plpgsql stable security definer set search_path = nexusstock, public as $$
begin
  perform require_role(p_org);
  return query select m.user_id, u.email::text, m.role, m.created_at from memberships m join auth.users u on u.id = m.user_id where m.org_id = p_org order by m.created_at;
end $$;

create or replace function nexusstock.add_warehouse(p_org uuid, p_name text)
returns uuid language plpgsql security definer set search_path = nexusstock, public as $$
declare w uuid;
begin
  perform require_role(p_org, array['admin']);
  insert into warehouses (org_id, name) values (p_org, btrim(p_name)) returning id into w;
  insert into stock (org_id, product_id, warehouse_id, qty) select p_org, p.id, w, 0 from products p where p.org_id = p_org;
  return w;
end $$;

-- Crea o edita un producto. p_initial: [{"warehouse_id": "...", "qty": 10}] solo al crear.
create or replace function nexusstock.save_product(p_org uuid, p_id uuid, p_sku text, p_name text, p_category text, p_unit text, p_cost numeric, p_price numeric, p_lead integer, p_initial jsonb default '[]')
returns uuid language plpgsql security definer set search_path = nexusstock, public as $$
declare pid uuid; r record;
begin
  perform require_role(p_org, array['admin', 'almacen']);
  if p_price < p_cost then raise exception 'El precio de venta es menor que el costo' using errcode = '22023'; end if;
  if p_id is null then
    insert into products (org_id, sku, name, category, unit, cost, price, lead_time_weeks)
    values (p_org, upper(btrim(p_sku)), btrim(p_name), coalesce(nullif(btrim(p_category), ''), 'General'), coalesce(nullif(btrim(p_unit), ''), 'ud.'), p_cost, p_price, p_lead)
    returning id into pid;
    insert into stock (org_id, product_id, warehouse_id, qty) select p_org, pid, w.id, 0 from warehouses w where w.org_id = p_org;
    for r in select (e->>'warehouse_id')::uuid as wh, (e->>'qty')::numeric as qty from jsonb_array_elements(coalesce(p_initial, '[]')) e loop
      if r.qty > 0 then
        update stock set qty = r.qty where product_id = pid and warehouse_id = r.wh and org_id = p_org;
        if not found then raise exception 'Almacén no válido' using errcode = '22023'; end if;
        insert into movements (org_id, product_id, type, qty, to_wh, note, user_id) values (p_org, pid, 'entrada', r.qty, r.wh, 'Existencia inicial', auth.uid());
      end if;
    end loop;
  else
    update products set sku = upper(btrim(p_sku)), name = btrim(p_name), category = coalesce(nullif(btrim(p_category), ''), 'General'),
      unit = coalesce(nullif(btrim(p_unit), ''), 'ud.'), cost = p_cost, price = p_price, lead_time_weeks = p_lead
    where id = p_id and org_id = p_org returning id into pid;
    if pid is null then raise exception 'Producto no encontrado' using errcode = 'P0002'; end if;
  end if;
  return pid;
end $$;

-- Entrada, salida, traspaso o ajuste de inventario.
create or replace function nexusstock.move_stock(p_org uuid, p_product uuid, p_type text, p_qty numeric, p_from uuid, p_to uuid, p_note text)
returns void language plpgsql security definer set search_path = nexusstock, public as $$
begin
  perform require_role(p_org, array['admin', 'almacen']);
  if p_qty is null or p_qty <= 0 then raise exception 'La cantidad debe ser mayor que cero' using errcode = '22023'; end if;
  if p_type not in ('entrada', 'salida', 'traspaso', 'ajuste') then raise exception 'Tipo de movimiento no válido' using errcode = '22023'; end if;
  if p_type in ('salida', 'traspaso', 'ajuste') and p_from is null then raise exception 'Falta el almacén de origen' using errcode = '22023'; end if;
  if p_type in ('entrada', 'traspaso') and p_to is null then raise exception 'Falta el almacén de destino' using errcode = '22023'; end if;
  if p_type = 'traspaso' and p_from = p_to then raise exception 'Elige almacenes distintos' using errcode = '22023'; end if;
  if p_type in ('salida', 'traspaso', 'ajuste') then
    update stock set qty = qty - p_qty where product_id = p_product and warehouse_id = p_from and org_id = p_org and qty >= p_qty;
    if not found then raise exception 'No hay existencia suficiente en el almacén de origen' using errcode = '23514'; end if;
  end if;
  if p_type in ('entrada', 'traspaso') then
    update stock set qty = qty + p_qty where product_id = p_product and warehouse_id = p_to and org_id = p_org;
    if not found then raise exception 'Almacén o producto no válido' using errcode = '22023'; end if;
  end if;
  insert into movements (org_id, product_id, type, qty, from_wh, to_wh, note, user_id)
  values (p_org, p_product, p_type, case when p_type = 'ajuste' then -p_qty else p_qty end,
          case when p_type <> 'entrada' then p_from end, case when p_type in ('entrada', 'traspaso') then p_to end,
          coalesce(nullif(btrim(p_note), ''), p_type), auth.uid());
end $$;

create or replace function nexusstock.create_po(p_org uuid, p_product uuid, p_qty numeric, p_warehouse uuid, p_supplier text)
returns text language plpgsql security definer set search_path = nexusstock, public as $$
declare n integer; f text; c numeric;
begin
  perform require_role(p_org, array['admin', 'almacen']);
  select cost into c from products where id = p_product and org_id = p_org;
  if c is null then raise exception 'Producto no encontrado' using errcode = 'P0002'; end if;
  if not exists (select 1 from warehouses where id = p_warehouse and org_id = p_org) then raise exception 'Almacén no válido' using errcode = '22023'; end if;
  update organizations set seq_po = seq_po + 1 where id = p_org returning seq_po - 1 into n;
  f := 'OC-' || lpad(n::text, 4, '0');
  insert into purchase_orders (org_id, folio, supplier, product_id, qty, warehouse_id, cost) values (p_org, f, btrim(p_supplier), p_product, p_qty, p_warehouse, c);
  insert into suppliers (org_id, name) values (p_org, btrim(p_supplier)) on conflict do nothing;
  return f;
end $$;

create or replace function nexusstock.receive_po(p_org uuid, p_po uuid)
returns void language plpgsql security definer set search_path = nexusstock, public as $$
declare o record;
begin
  perform require_role(p_org, array['admin', 'almacen']);
  update purchase_orders set status = 'recibida' where id = p_po and org_id = p_org and status = 'pendiente' returning * into o;
  if o.id is null then raise exception 'La orden no está pendiente' using errcode = '22023'; end if;
  update stock set qty = qty + o.qty where product_id = o.product_id and warehouse_id = o.warehouse_id;
  insert into movements (org_id, product_id, type, qty, to_wh, note, user_id) values (p_org, o.product_id, 'entrada', o.qty, o.warehouse_id, o.folio || ' recibida', auth.uid());
end $$;

create or replace function nexusstock.cancel_po(p_org uuid, p_po uuid)
returns void language plpgsql security definer set search_path = nexusstock, public as $$
begin
  perform require_role(p_org, array['admin', 'almacen']);
  update purchase_orders set status = 'cancelada' where id = p_po and org_id = p_org and status = 'pendiente';
  if not found then raise exception 'La orden no está pendiente' using errcode = '22023'; end if;
end $$;

-- Emite un e-CF: asigna el eNCF de la secuencia, calcula ITBIS y descuenta existencias. Todo o nada.
-- p_lines: [{"product_id": "...", "qty": 2}] · el precio se toma del catálogo.
create or replace function nexusstock.create_invoice(p_org uuid, p_type text, p_customer text, p_rnc text, p_payment text, p_warehouse uuid, p_lines jsonb)
returns uuid language plpgsql security definer set search_path = nexusstock, public as $$
declare
  inv uuid; n bigint; code text; rate numeric; sub numeric := 0; r record; rnc_d text;
begin
  perform require_role(p_org, array['admin', 'ventas']);
  if p_type not in ('31', '32') then raise exception 'Tipo de e-CF no válido' using errcode = '22023'; end if;
  if jsonb_array_length(coalesce(p_lines, '[]')) = 0 then raise exception 'Agrega al menos un artículo' using errcode = '22023'; end if;
  rnc_d := regexp_replace(coalesce(p_rnc, ''), '\D', '', 'g');
  if p_type = '31' and (rnc_d !~ '^(\d{9}|\d{11})$' or btrim(coalesce(p_customer, '')) = '') then
    raise exception 'La factura de crédito fiscal necesita razón social y RNC (9 dígitos) o cédula (11)' using errcode = '22023';
  end if;
  if rnc_d <> '' and rnc_d !~ '^(\d{9}|\d{11})$' then raise exception 'El RNC o cédula debe tener 9 u 11 dígitos' using errcode = '22023'; end if;
  if not exists (select 1 from warehouses where id = p_warehouse and org_id = p_org) then raise exception 'Almacén no válido' using errcode = '22023'; end if;

  if p_type = '31' then
    update organizations set seq_e31 = seq_e31 + 1 where id = p_org returning seq_e31 - 1, itbis_rate into n, rate;
  else
    update organizations set seq_e32 = seq_e32 + 1 where id = p_org returning seq_e32 - 1, itbis_rate into n, rate;
  end if;
  code := 'E' || p_type || lpad(n::text, 10, '0');

  insert into invoices (org_id, encf, ecf_type, customer, rnc, payment, warehouse_id, subtotal, itbis, total, user_id)
  values (p_org, code, p_type, coalesce(nullif(btrim(p_customer), ''), 'Consumidor final'), rnc_d, p_payment, p_warehouse, 0, 0, 0, auth.uid())
  returning id into inv;

  for r in
    select p.id, p.name, p.price, sum((e->>'qty')::numeric) as qty
    from jsonb_array_elements(p_lines) e
    join products p on p.id = (e->>'product_id')::uuid and p.org_id = p_org
    group by p.id, p.name, p.price
  loop
    if r.qty <= 0 then raise exception 'Cantidad no válida' using errcode = '22023'; end if;
    update stock set qty = qty - r.qty where product_id = r.id and warehouse_id = p_warehouse and qty >= r.qty;
    if not found then raise exception 'No hay existencia suficiente de %', r.name using errcode = '23514'; end if;
    insert into invoice_lines (org_id, invoice_id, product_id, description, qty, price) values (p_org, inv, r.id, r.name, r.qty, r.price);
    insert into movements (org_id, product_id, type, qty, from_wh, note, user_id) values (p_org, r.id, 'venta', r.qty, p_warehouse, 'Factura ' || code, auth.uid());
    sub := sub + r.qty * r.price;
  end loop;
  if (select count(*) from invoice_lines where invoice_id = inv) <> (select count(distinct e->>'product_id') from jsonb_array_elements(p_lines) e) then
    raise exception 'Hay artículos que no pertenecen a tu catálogo' using errcode = '22023';
  end if;

  update invoices set subtotal = round(sub, 2), itbis = round(sub * rate, 2), total = round(sub, 2) + round(sub * rate, 2) where id = inv;
  return inv;
end $$;

create or replace function nexusstock.cancel_invoice(p_org uuid, p_invoice uuid)
returns void language plpgsql security definer set search_path = nexusstock, public as $$
declare i record; l record;
begin
  perform require_role(p_org, array['admin', 'ventas']);
  update invoices set status = 'anulada' where id = p_invoice and org_id = p_org and status = 'emitida' returning * into i;
  if i.id is null then raise exception 'La factura ya está anulada' using errcode = '22023'; end if;
  for l in select product_id, qty from invoice_lines where invoice_id = p_invoice loop
    update stock set qty = qty + l.qty where product_id = l.product_id and warehouse_id = i.warehouse_id;
    insert into movements (org_id, product_id, type, qty, to_wh, note, user_id) values (p_org, l.product_id, 'anulacion', l.qty, i.warehouse_id, 'Anulación ' || i.encf, auth.uid());
  end loop;
end $$;

-- Ventas por semana de las últimas N semanas: historial importado + facturas emitidas.
create or replace function nexusstock.weekly_sales(p_org uuid, p_weeks integer default 52)
returns table (product_id uuid, week_start date, qty numeric)
language plpgsql stable security definer set search_path = nexusstock, public as $$
declare start date := date_trunc('week', now())::date - p_weeks * 7; -- semanas completas + la semana en curso
begin
  perform require_role(p_org);
  return query
    select s.product_id, s.week_start, sum(s.qty)::numeric from (
      select h.product_id, h.week_start, h.qty from sales_history h where h.org_id = p_org and h.week_start >= start
      union all
      select m.product_id, date_trunc('week', m.created_at)::date, m.qty from movements m where m.org_id = p_org and m.type = 'venta' and m.created_at >= start
      union all
      select m.product_id, date_trunc('week', m.created_at)::date, -m.qty from movements m where m.org_id = p_org and m.type = 'anulacion' and m.created_at >= start
    ) s group by s.product_id, s.week_start;
end $$;

-- Importa ventas semanales históricas: [{"sku": "ELE-1001", "week_start": "2026-01-05", "qty": 40}]
create or replace function nexusstock.import_sales_history(p_org uuid, p_rows jsonb)
returns integer language plpgsql security definer set search_path = nexusstock, public as $$
declare n integer;
begin
  perform require_role(p_org, array['admin']);
  insert into sales_history (org_id, product_id, week_start, qty)
  select p_org, p.id, date_trunc('week', (e->>'week_start')::date)::date, (e->>'qty')::numeric
  from jsonb_array_elements(p_rows) e join products p on p.org_id = p_org and p.sku = upper(btrim(e->>'sku'))
  on conflict (product_id, week_start) do update set qty = excluded.qty;
  get diagnostics n = row_count;
  return n;
end $$;

-- Permisos: solo usuarios con sesión pueden llamar a las funciones.
revoke execute on all functions in schema nexusstock from public, anon;
grant execute on all functions in schema nexusstock to authenticated;
