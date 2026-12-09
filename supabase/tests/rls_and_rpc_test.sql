-- Pruebas de seguridad y lógica de negocio. Se ejecutan con: bash supabase/tests/run.sh
\set ON_ERROR_STOP on
set search_path = nexusstock, public;
reset role; set search_path = nexusstock, public;
insert into auth.users values
  ('00000000-0000-0000-0000-00000000000a', 'ana@ferreteria.do'),
  ('00000000-0000-0000-0000-00000000000b', 'beto@otraempresa.do'),
  ('00000000-0000-0000-0000-00000000000c', 'carla@ferreteria.do');

create temp table t_ctx (k text primary key, v text);
grant all on t_ctx to authenticated;

-- Utilidad: comprobar que una sentencia falla con un mensaje.
create or replace function pg_temp.expect_error(sql text, needle text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then
    if position(needle in sqlerrm) = 0 then raise exception 'Error inesperado: % (esperaba "%")', sqlerrm, needle; end if;
    return;
  end;
  raise exception 'Se esperaba un error "%" y no lo hubo: %', needle, sql;
end $$;

-- ── Ana crea su empresa y carga datos de ejemplo ──
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
insert into t_ctx select 'orgA', nexusstock.create_organization('Ferretería Ana SRL', '131-24567-8', 'Av. Duarte 10, Santo Domingo')::text;
select nexusstock.load_sample_data((select v::uuid from t_ctx where k = 'orgA'));

do $$
declare o uuid := (select v::uuid from t_ctx where k = 'orgA'); n int; wh uuid; p record; inv uuid; code text; before numeric; after numeric; tot record;
begin
  select count(*) into n from products; assert n = 14, 'Ana debe ver 14 productos, ve ' || n;
  select count(*) into n from warehouses; assert n = 3, 'Ana debe ver 3 almacenes';
  select count(*) into n from sales_history; assert n = 14 * 52, 'Historial de 52 semanas';
  select count(*) into n from nexusstock.weekly_sales(o); assert n = 14 * 52, 'weekly_sales devuelve el historial';
  select rnc into code from organizations where id = o; assert code = '131245678', 'RNC normalizado sin guiones';

  -- Factura de crédito fiscal: eNCF, ITBIS y descuento de existencias
  select id into wh from warehouses order by created_at limit 1;
  select pr.id, pr.price, s.qty into p from products pr join stock s on s.product_id = pr.id and s.warehouse_id = wh where s.qty >= 3 order by pr.sku limit 1;
  before := p.qty;
  inv := nexusstock.create_invoice(o, '31', 'Constructora Altavista SRL', '131245678', 'credito', wh,
    jsonb_build_array(jsonb_build_object('product_id', p.id, 'qty', 2), jsonb_build_object('product_id', p.id, 'qty', 1)));
  select encf, subtotal, itbis, total into tot from invoices where id = inv;
  assert tot.encf = 'E310000000001', 'Primer eNCF tipo 31: ' || tot.encf;
  assert tot.subtotal = p.price * 3, 'Subtotal = 3 x precio';
  assert tot.itbis = round(p.price * 3 * 0.18, 2), 'ITBIS 18 %';
  assert tot.total = tot.subtotal + tot.itbis, 'Total';
  select qty into after from stock where product_id = p.id and warehouse_id = wh;
  assert after = before - 3, 'Existencia descontada';
  select count(*) into n from invoice_lines where invoice_id = inv; assert n = 1, 'Líneas del mismo producto se agrupan';
  assert (select sum(qty) from nexusstock.weekly_sales(o) w where w.product_id = p.id and w.week_start = date_trunc('week', now())::date) >= 3, 'La venta cuenta en el pronóstico';

  -- Segunda factura de consumo: su propia secuencia
  inv := nexusstock.create_invoice(o, '32', '', '', 'contado', wh, jsonb_build_array(jsonb_build_object('product_id', p.id, 'qty', 1)));
  assert (select encf from invoices where id = inv) = 'E320000000001', 'Secuencia propia para tipo 32';

  -- Anular devuelve la mercancía
  perform nexusstock.cancel_invoice(o, inv);
  select qty into after from stock where product_id = p.id and warehouse_id = wh;
  assert after = before - 3, 'Anulación devuelve existencia';
  perform pg_temp.expect_error(format('select nexusstock.cancel_invoice(%L, %L)', o, inv), 'ya está anulada');

  -- No se puede vender más de lo que hay, y si falla no se gasta el número
  perform pg_temp.expect_error(format('select nexusstock.create_invoice(%L, ''32'', '''', '''', ''contado'', %L, %L)', o, wh, jsonb_build_array(jsonb_build_object('product_id', p.id, 'qty', 999999))), 'No hay existencia suficiente');
  assert (select seq_e32 from organizations where id = o) = 2, 'Una factura fallida no consume eNCF';
  perform pg_temp.expect_error(format('select nexusstock.create_invoice(%L, ''31'', ''X SRL'', ''123'', ''contado'', %L, %L)', o, wh, jsonb_build_array(jsonb_build_object('product_id', p.id, 'qty', 1))), 'RNC');

  -- Traspaso y existencia negativa
  perform nexusstock.move_stock(o, p.id, 'traspaso', 1, wh, (select id from warehouses order by created_at offset 1 limit 1), 'Balanceo');
  perform pg_temp.expect_error(format('select nexusstock.move_stock(%L, %L, ''salida'', 999999, %L, null, '''')', o, p.id, wh), 'existencia suficiente');

  -- Orden de compra: folio, recepción suma existencia
  code := nexusstock.create_po(o, p.id, 10, wh, 'Lumina Caribe');
  assert code = 'OC-0001', 'Folio OC';
  select qty into before from stock where product_id = p.id and warehouse_id = wh;
  perform nexusstock.receive_po(o, (select id from purchase_orders where folio = code));
  select qty into after from stock where product_id = p.id and warehouse_id = wh;
  assert after = before + 10, 'Recepción suma al almacén';
  perform pg_temp.expect_error(format('select nexusstock.receive_po(%L, %L)', o, (select id from purchase_orders where folio = code)), 'no está pendiente');

  -- Escritura directa bloqueada (solo por funciones)
  perform pg_temp.expect_error('update nexusstock.stock set qty = 1', 'permission denied');
  perform pg_temp.expect_error('insert into nexusstock.products (org_id, sku, name) values (gen_random_uuid(), ''X'', ''XX'')', 'permission denied');

  -- Ana agrega a Carla como vendedora
  perform nexusstock.add_member(o, 'CARLA@ferreteria.do', 'ventas');
  assert (select count(*) from nexusstock.list_members(o)) = 2, 'Dos miembros';
  perform pg_temp.expect_error(format('select nexusstock.add_member(%L, ''nadie@x.do'', ''ventas'')', o), 'No existe una cuenta');
end $$;

-- ── Beto, de otra empresa, no ve ni toca nada de Ana ──
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000b';
do $$
declare o uuid := (select v::uuid from t_ctx where k = 'orgA'); n int; mine uuid;
begin
  select count(*) into n from products; assert n = 0, 'Beto no ve productos de Ana';
  select count(*) into n from invoices; assert n = 0, 'Beto no ve facturas de Ana';
  select count(*) into n from organizations; assert n = 0, 'Beto no ve la empresa de Ana';
  perform pg_temp.expect_error(format('select nexusstock.load_sample_data(%L)', o), 'No tienes permiso');
  perform pg_temp.expect_error(format('select * from nexusstock.weekly_sales(%L)', o), 'No tienes permiso');
  perform pg_temp.expect_error(format('select * from nexusstock.list_members(%L)', o), 'No tienes permiso');
  mine := nexusstock.create_organization('Beto Importaciones', null, null);
  select count(*) into n from organizations; assert n = 1, 'Beto ve solo su empresa';
  -- Beto no puede usar un almacén de Ana en su factura
  perform pg_temp.expect_error(format('select nexusstock.create_invoice(%L, ''32'', '''', '''', ''contado'', %L, ''[{"product_id":"00000000-0000-0000-0000-000000000000","qty":1}]'')', mine, (select null::uuid)), 'Almacén no válido');
end $$;

-- ── Carla (ventas) puede facturar pero no mover inventario ni administrar ──
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000c';
do $$
declare o uuid := (select v::uuid from t_ctx where k = 'orgA'); wh uuid; p uuid;
begin
  select id into wh from warehouses order by created_at limit 1;
  select s.product_id into p from stock s where s.warehouse_id = wh and s.qty > 0 limit 1;
  perform nexusstock.create_invoice(o, '32', '', '', 'contado', wh, jsonb_build_array(jsonb_build_object('product_id', p, 'qty', 1)));
  perform pg_temp.expect_error(format('select nexusstock.move_stock(%L, %L, ''salida'', 1, %L, null, '''')', o, p, wh), 'No tienes permiso');
  perform pg_temp.expect_error(format('select nexusstock.add_member(%L, ''beto@otraempresa.do'', ''admin'')', o), 'No tienes permiso');
end $$;

-- ── Sin sesión no se puede nada ──
reset role; set search_path = nexusstock, public;
set role anon;
do $$ begin
  perform pg_temp.expect_error('select count(*) from nexusstock.products', 'permission denied');
  perform pg_temp.expect_error('select nexusstock.create_organization(''X SRL'')', 'permission denied');
end $$;
reset role; set search_path = nexusstock, public;
select 'OK: todas las pruebas pasaron' as resultado;
