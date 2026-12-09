-- Datos de ejemplo opcionales: una ferretería dominicana con 14 artículos y 52 semanas de ventas.
-- Sirve para probar NexusStock antes de cargar el catálogo real. Solo funciona en una empresa sin productos.
create or replace function nexusstock.load_sample_data(p_org uuid)
returns void language plpgsql security definer set search_path = nexusstock, public as $$
declare
  whs uuid[]; pid uuid; i integer := 0; r record; base numeric; trend numeric; season numeric; weekly numeric; total numeric; w integer;
  this_week date := date_trunc('week', now())::date;
begin
  perform require_role(p_org, array['admin']);
  if exists (select 1 from products where org_id = p_org) then raise exception 'La empresa ya tiene productos' using errcode = '22023'; end if;

  insert into warehouses (org_id, name) values (p_org, 'Santiago · Cibao'), (p_org, 'La Romana · Este') on conflict do nothing;
  select array_agg(id order by created_at) into whs from warehouses where org_id = p_org;

  for r in select * from (values
    ('ELE-1001', 'Cable THHN #12 (rollo 500 pies)', 'Eléctrico', 'rollo', 3150, 4590, 2),
    ('ELE-1002', 'Tomacorriente doble polarizado', 'Eléctrico', 'ud.', 95, 165, 1),
    ('ELE-1003', 'Breaker 2 polos 30A', 'Eléctrico', 'ud.', 690, 1150, 2),
    ('ILU-2001', 'Panel LED 2x2 40W', 'Iluminación', 'ud.', 1050, 1750, 3),
    ('ILU-2002', 'Bombillo LED 9W luz cálida', 'Iluminación', 'ud.', 60, 115, 2),
    ('PLO-3001', 'Tubo PVC presión 1/2" (19 pies)', 'Plomería', 'ud.', 210, 360, 1),
    ('PLO-3002', 'Mezcladora para lavamanos', 'Plomería', 'ud.', 1350, 2250, 3),
    ('PLO-3003', 'Codo cobre 90° 1/2"', 'Plomería', 'ud.', 30, 60, 1),
    ('HER-4001', 'Taladro percutor 1/2" 650W', 'Herramienta', 'ud.', 2950, 4590, 4),
    ('HER-4002', 'Juego de destornilladores 12 pzas', 'Herramienta', 'jgo.', 530, 920, 2),
    ('PIN-5001', 'Pintura acrílica blanca (cubeta 5 gal)', 'Pintura', 'cubeta', 3450, 5250, 2),
    ('PIN-5002', 'Brocha de cerda 4"', 'Pintura', 'ud.', 125, 230, 1),
    ('SEG-6001', 'Casco de seguridad clase E', 'Seguridad', 'ud.', 310, 560, 2),
    ('SEG-6002', 'Guantes de nitrilo (caja 100)', 'Seguridad', 'caja', 460, 790, 2)
  ) as t(sku, name, category, unit, cost, price, lead) loop
    i := i + 1;
    insert into products (org_id, sku, name, category, unit, cost, price, lead_time_weeks)
    values (p_org, r.sku, r.name, r.category, r.unit, r.cost, r.price, r.lead) returning id into pid;

    -- Serie semanal determinista: base + tendencia + estacionalidad + ruido (mismo resultado siempre).
    base := 20 + (abs(hashtext(r.sku)) % 140);
    trend := ((abs(hashtext(r.sku || 't')) % 100) / 100.0 - 0.35) * 0.9;
    season := 0.15 + (abs(hashtext(r.sku || 's')) % 25) / 100.0;
    for w in 0..51 loop
      insert into sales_history (org_id, product_id, week_start, qty)
      values (p_org, pid, this_week - (52 - w) * 7, greatest(0, round(
        base + trend * w + base * season * sin(2 * pi() * (w + i * 3) / 26.0)
        + ((abs(hashtext(r.sku || w::text)) % 100) / 100.0 - 0.5) * base * 0.35)));
    end loop;

    select avg(qty) into weekly from (select qty from sales_history where product_id = pid order by week_start desc limit 8) x;
    total := round(weekly * (r.lead + 1) * case when i % 5 = 0 then 0.35 when i % 4 = 0 then 0.8 else 1.5 end);
    insert into stock (org_id, product_id, warehouse_id, qty)
    select p_org, pid, wid, case
      when array_length(whs, 1) = 1 then total
      when ord = 1 then round(total * 0.5)
      when ord = 2 then round(total * 0.3)
      when ord = 3 then total - round(total * 0.5) - round(total * 0.3)
      else 0 end
    from unnest(whs) with ordinality as u(wid, ord);
    insert into movements (org_id, product_id, type, qty, to_wh, note, user_id)
    values (p_org, pid, 'entrada', total, whs[1], 'Existencia inicial (datos de ejemplo)', auth.uid());
  end loop;
end $$;

revoke execute on function nexusstock.load_sample_data(uuid) from public, anon;
grant execute on function nexusstock.load_sample_data(uuid) to authenticated;
