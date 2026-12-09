// Acceso a datos: lee de Supabase con RLS (solo tu empresa) y escribe con funciones del servidor.
import { supabase } from './lib/supabase';
import { setWarehouses, type DB, type Invoice, type Org, type WarehouseId } from './data';

const WEEKS = 52;
const n = (v: unknown) => Number(v ?? 0);

async function q<T>(p: PromiseLike<{ data: unknown; error: unknown }>): Promise<T> {
  const { data, error } = await p;
  if (error) throw error;
  return data as T;
}

export interface Membership { orgId: string; orgName: string; role: Org['role'] }

export async function myMemberships(userId: string): Promise<Membership[]> {
  const rows = await q<{ org_id: string; role: Org['role']; organizations: { name: string } | null }[]>(
    supabase.from('memberships').select('org_id, role, organizations(name)').eq('user_id', userId).order('created_at'),
  );
  return rows.map(r => ({ orgId: r.org_id, orgName: r.organizations?.name ?? '', role: r.role }));
}

export async function loadDb(orgId: string, role: Org['role']): Promise<DB> {
  const weekStart = (d: Date) => { const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); const day = (x.getUTCDay() + 6) % 7; x.setUTCDate(x.getUTCDate() - day); return x; };
  const thisWeek = weekStart(new Date());

  const [org, whs, prods, stock, sales, moves, pos, invs, sups] = await Promise.all([
    q<{ id: string; name: string; rnc: string | null; address: string | null; itbis_rate: number }>(supabase.from('organizations').select('id, name, rnc, address, itbis_rate').eq('id', orgId).single()),
    q<{ id: string; name: string }[]>(supabase.from('warehouses').select('id, name').eq('org_id', orgId).order('created_at')),
    q<{ id: string; sku: string; name: string; category: string; unit: string; cost: number; price: number; lead_time_weeks: number }[]>(
      supabase.from('products').select('id, sku, name, category, unit, cost, price, lead_time_weeks').eq('org_id', orgId).eq('active', true).order('sku')),
    q<{ product_id: string; warehouse_id: string; qty: number }[]>(supabase.from('stock').select('product_id, warehouse_id, qty').eq('org_id', orgId)),
    q<{ product_id: string; week_start: string; qty: number }[]>(supabase.rpc('weekly_sales', { p_org: orgId, p_weeks: WEEKS })),
    q<{ id: string; created_at: string; product_id: string; type: DB['movements'][number]['type']; qty: number; from_wh: string | null; to_wh: string | null; note: string }[]>(
      supabase.from('movements').select('id, created_at, product_id, type, qty, from_wh, to_wh, note').eq('org_id', orgId).order('created_at', { ascending: false }).limit(500)),
    q<{ id: string; folio: string; created_at: string; supplier: string; product_id: string; qty: number; warehouse_id: string; cost: number; status: DB['orders'][number]['status'] }[]>(
      supabase.from('purchase_orders').select('*').eq('org_id', orgId).order('created_at', { ascending: false }).limit(300)),
    q<{ id: string; encf: string; ecf_type: '31' | '32'; created_at: string; customer: string; rnc: string | null; payment: 'contado' | 'credito'; warehouse_id: string; subtotal: number; itbis: number; total: number; status: Invoice['status']; invoice_lines: { product_id: string; description: string; qty: number; price: number }[] }[]>(
      supabase.from('invoices').select('*, invoice_lines(product_id, description, qty, price)').eq('org_id', orgId).order('created_at', { ascending: false }).limit(300)),
    q<{ name: string }[]>(supabase.from('suppliers').select('name').eq('org_id', orgId).order('name')),
  ]);

  const warehouses = whs.map(w => ({ id: w.id, name: w.name }));
  setWarehouses(warehouses);

  // Ventas por semana: posición 0 = hace 52 semanas, 51 = la semana pasada. La semana en curso aún no cuenta.
  const hist = new Map<string, number[]>();
  for (const s of sales) {
    const idx = Math.round((weekStart(new Date(s.week_start + 'T12:00:00Z')).getTime() - thisWeek.getTime()) / (7 * 864e5)) + WEEKS;
    if (idx < 0 || idx >= WEEKS) continue;
    const arr = hist.get(s.product_id) ?? Array<number>(WEEKS).fill(0);
    arr[idx] += n(s.qty); hist.set(s.product_id, arr);
  }

  const stockBy = new Map<string, Record<WarehouseId, number>>();
  for (const s of stock) { const r = stockBy.get(s.product_id) ?? {}; r[s.warehouse_id] = n(s.qty); stockBy.set(s.product_id, r); }

  return {
    org: { id: org.id, name: org.name, rnc: org.rnc ?? '', address: org.address ?? '', itbisRate: n(org.itbis_rate), role },
    warehouses,
    products: prods.map(p => ({
      id: p.id, sku: p.sku, name: p.name, category: p.category, unit: p.unit, cost: n(p.cost), price: n(p.price), leadTimeWeeks: p.lead_time_weeks,
      stock: Object.fromEntries(warehouses.map(w => [w.id, stockBy.get(p.id)?.[w.id] ?? 0])),
      history: hist.get(p.id) ?? Array<number>(WEEKS).fill(0),
    })),
    movements: moves.map(m => ({ id: m.id, date: m.created_at, productId: m.product_id, type: m.type, qty: n(m.qty), from: m.from_wh ?? undefined, to: m.to_wh ?? undefined, note: m.note })),
    orders: pos.map(o => ({ id: o.id, folio: o.folio, date: o.created_at, supplier: o.supplier, productId: o.product_id, qty: n(o.qty), warehouse: o.warehouse_id, cost: n(o.cost), status: o.status })),
    invoices: invs.map(i => ({
      id: i.id, folio: i.encf, date: i.created_at, customer: i.customer, rnc: i.rnc ?? '', ecfType: i.ecf_type, payment: i.payment, warehouse: i.warehouse_id,
      status: i.status, subtotal: n(i.subtotal), itbis: n(i.itbis), total: n(i.total),
      lines: i.invoice_lines.map(l => ({ productId: l.product_id, description: l.description, qty: n(l.qty), price: n(l.price) })),
    })),
    suppliers: sups.map(s => s.name),
  };
}

// ── Escrituras (todas validadas en el servidor) ──
const rpc = async <T = void>(fn: string, args: Record<string, unknown>) => q<T>(supabase.rpc(fn, args));

export const api = {
  createOrganization: (name: string, rnc: string, address: string, warehouse: string) =>
    rpc<string>('create_organization', { p_name: name, p_rnc: rnc, p_address: address, p_warehouse: warehouse }),
  updateOrganization: (org: string, name: string, rnc: string, address: string) => rpc('update_organization', { p_org: org, p_name: name, p_rnc: rnc, p_address: address }),
  loadSampleData: (org: string) => rpc('load_sample_data', { p_org: org }),
  addWarehouse: (org: string, name: string) => rpc<string>('add_warehouse', { p_org: org, p_name: name }),
  listMembers: (org: string) => rpc<{ user_id: string; email: string; role: Org['role']; created_at: string }[]>('list_members', { p_org: org }),
  addMember: (org: string, email: string, role: Org['role']) => rpc('add_member', { p_org: org, p_email: email, p_role: role }),
  removeMember: (org: string, user: string) => rpc('remove_member', { p_org: org, p_user: user }),
  saveProduct: (org: string, p: { id?: string; sku: string; name: string; category: string; unit: string; cost: number; price: number; leadTimeWeeks: number }, initial: { warehouse_id: string; qty: number }[]) =>
    rpc<string>('save_product', { p_org: org, p_id: p.id ?? null, p_sku: p.sku, p_name: p.name, p_category: p.category, p_unit: p.unit, p_cost: p.cost, p_price: p.price, p_lead: p.leadTimeWeeks, p_initial: initial }),
  moveStock: (org: string, product: string, type: string, qty: number, from?: string, to?: string, note = '') =>
    rpc('move_stock', { p_org: org, p_product: product, p_type: type, p_qty: qty, p_from: from ?? null, p_to: to ?? null, p_note: note }),
  createPO: (org: string, product: string, qty: number, warehouse: string, supplier: string) => rpc<string>('create_po', { p_org: org, p_product: product, p_qty: qty, p_warehouse: warehouse, p_supplier: supplier }),
  receivePO: (org: string, id: string) => rpc('receive_po', { p_org: org, p_po: id }),
  cancelPO: (org: string, id: string) => rpc('cancel_po', { p_org: org, p_po: id }),
  createInvoice: (org: string, inv: { ecfType: '31' | '32'; customer: string; rnc: string; payment: 'contado' | 'credito'; warehouse: string; lines: { productId: string; qty: number }[] }) =>
    rpc<string>('create_invoice', { p_org: org, p_type: inv.ecfType, p_customer: inv.customer, p_rnc: inv.rnc, p_payment: inv.payment, p_warehouse: inv.warehouse, p_lines: inv.lines.map(l => ({ product_id: l.productId, qty: l.qty })) }),
  cancelInvoice: (org: string, id: string) => rpc('cancel_invoice', { p_org: org, p_invoice: id }),
  importSalesHistory: (org: string, rows: { sku: string; week_start: string; qty: number }[]) => rpc<number>('import_sales_history', { p_org: org, p_rows: rows }),
};
