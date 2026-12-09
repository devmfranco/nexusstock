import { useCallback, useEffect, useMemo, useState } from 'react';
import { LayoutDashboard, Boxes, TrendingUp, Truck, FileText, History, Plus, Search, AlertTriangle, ArrowLeftRight, Download, Printer, Check, X, Settings, LogOut, Upload } from 'lucide-react';
import { Shell, Modal, useToast, fmtMoney, fmtNum, fmtDate, downloadFile } from './ui/Shell';
import { LineChart, BarChart, Donut, Sparkline } from './ui/charts';
import { WAREHOUSES, totalStock, invoiceTotals, type DB, type Org, type Product, type WarehouseId, type Invoice, type InvoiceLine } from './data';
import { forecast, reorderPlan } from './forecast';
import { buildEcfXml } from './ecf';
import { api, loadDb, type Membership } from './remote';
import { friendlyError } from './lib/supabase';

type Page = 'resumen' | 'inventario' | 'pronostico' | 'ordenes' | 'facturas' | 'movimientos' | 'ajustes';
const NAV = [
  { key: 'resumen' as const, label: 'Resumen', icon: <LayoutDashboard size={17} /> },
  { key: 'inventario' as const, label: 'Inventario', icon: <Boxes size={17} /> },
  { key: 'pronostico' as const, label: 'Pronóstico y reposición', icon: <TrendingUp size={17} /> },
  { key: 'ordenes' as const, label: 'Órdenes de compra', icon: <Truck size={17} /> },
  { key: 'facturas' as const, label: 'Facturación', icon: <FileText size={17} /> },
  { key: 'movimientos' as const, label: 'Movimientos', icon: <History size={17} /> },
  { key: 'ajustes' as const, label: 'Empresa y equipo', icon: <Settings size={17} /> },
];
const TITLES: Record<Page, string> = { resumen: 'Resumen', inventario: 'Inventario', pronostico: 'Pronóstico y reposición', ordenes: 'Órdenes de compra', facturas: 'Facturación', movimientos: 'Movimientos', ajustes: 'Empresa y equipo' };
const whName = (id?: WarehouseId) => WAREHOUSES.find(w => w.id === id)?.name.split(' · ')[0] ?? '—';
const weekLabels = (n: number, offset = 0) => Array.from({ length: n }, (_, i) => { const d = new Date(Date.now() + (i - n + offset) * 7 * 864e5); return d.toLocaleDateString('es-DO', { day: '2-digit', month: 'short' }); });
const can = (role: Org['role'], what: 'stock' | 'sell' | 'admin') => role === 'admin' || (what === 'stock' && role === 'almacen') || (what === 'sell' && role === 'ventas');
const ROLE_LABEL: Record<Org['role'], string> = { admin: 'Administrador', ventas: 'Ventas', almacen: 'Almacén' };

export default function App({ membership, orgs, userEmail, onSwitchOrg, onOrgsChanged, onSignOut }: {
  membership: Membership; orgs: Membership[]; userEmail: string;
  onSwitchOrg: (id: string) => void; onOrgsChanged: () => Promise<void>; onSignOut: () => void;
}) {
  const [db, setDb] = useState<DB | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [page, setPage] = useState<Page>('resumen');
  const [toast, notify] = useToast();
  const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState<null | { kind: 'product'; product?: Product } | { kind: 'move'; product: Product } | { kind: 'po'; productId?: string; qty?: number } | { kind: 'invoice' } | { kind: 'viewInvoice'; inv: Invoice }>(null);
  const orgId = membership.orgId, role = membership.role;

  const reload = useCallback(async () => {
    try { setLoadErr(''); setDb(await loadDb(orgId, role)); } catch (e) { setLoadErr(friendlyError(e)); }
  }, [orgId, role]);
  useEffect(() => { void reload(); }, [reload]);

  const products = db?.products ?? [];
  const forecasts = useMemo(() => Object.fromEntries(products.map(p => [p.id, forecast(p.history)])), [products]);
  const pendingFor = useCallback((pid: string) => (db?.orders ?? []).filter(o => o.productId === pid && o.status === 'pendiente').reduce((a, o) => a + o.qty, 0), [db]);
  const plans = useMemo(() => Object.fromEntries(products.map(p => [p.id, reorderPlan(forecasts[p.id], p.leadTimeWeeks, totalStock(p), pendingFor(p.id))])), [products, forecasts, pendingFor]);

  // Ejecuta una acción en el servidor, recarga los datos y avisa. Si falla, el modal queda abierto con el error en un aviso.
  const run = async (fn: () => Promise<unknown>, ok: string, close = true) => {
    if (busy) return false;
    setBusy(true);
    try { await fn(); await reload(); if (close) setModal(null); notify(ok); return true; }
    catch (e) { notify(friendlyError(e)); return false; }
    finally { setBusy(false); }
  };

  const actions = {
    saveProduct: (p: Product, initial: { warehouse_id: string; qty: number }[], isNew: boolean) =>
      run(() => api.saveProduct(orgId, { ...p, id: isNew ? undefined : p.id }, initial), 'Producto guardado'),
    move: (pid: string, type: 'entrada' | 'salida' | 'traspaso' | 'ajuste', qty: number, from: WarehouseId | undefined, to: WarehouseId | undefined, note: string) =>
      run(() => api.moveStock(orgId, pid, type, qty, from, to, note), 'Movimiento registrado'),
    createPO: (productId: string, qty: number, warehouse: WarehouseId, supplier: string) =>
      run(() => api.createPO(orgId, productId, qty, warehouse, supplier), 'Orden de compra creada'),
    receivePO: (id: string) => run(() => api.receivePO(orgId, id), 'Mercancía recibida y sumada al inventario', false),
    cancelPO: (id: string) => run(() => api.cancelPO(orgId, id), 'Orden cancelada', false),
    createInvoice: (inv: { ecfType: '31' | '32'; customer: string; rnc: string; payment: 'contado' | 'credito'; warehouse: string; lines: InvoiceLine[] }) =>
      run(() => api.createInvoice(orgId, inv), 'e-CF emitido y existencias descontadas'),
    cancelInvoice: (id: string) => run(() => api.cancelInvoice(orgId, id), 'e-CF anulado y mercancía devuelta al inventario'),
  };

  const foot = (
    <>
      {orgs.length > 1 ? (
        <div className="field" style={{ marginBottom: 8 }}><label className="label" htmlFor="org-sw">Empresa</label>
          <select id="org-sw" className="select" value={orgId} onChange={e => onSwitchOrg(e.target.value)}>{orgs.map(o => <option key={o.orgId} value={o.orgId}>{o.orgName}</option>)}</select></div>
      ) : <div style={{ fontWeight: 500, color: 'var(--text)' }}>{membership.orgName}</div>}
      <div className="who" title={userEmail}>{userEmail} · {ROLE_LABEL[role]}</div>
      <button className="btn btn-sm" style={{ marginTop: 8, width: '100%' }} onClick={onSignOut}><LogOut size={14} />Cerrar sesión</button>
    </>
  );

  if (!db) {
    return (
      <Shell name="NexusStock" mark="NS" nav={NAV} active={page} onNav={setPage} title={TITLES[page]} foot={foot}>
        {loadErr ? <div className="card" role="alert"><p style={{ marginTop: 0 }}>{loadErr}</p><button className="btn" onClick={() => void reload()}>Reintentar</button></div>
          : <div className="card empty" role="status">Cargando datos…</div>}
        {toast}
      </Shell>
    );
  }

  const headerActions = page === 'inventario' && can(role, 'stock') ? <button className="btn btn-primary" onClick={() => setModal({ kind: 'product' })}><Plus size={16} />Producto</button>
    : page === 'facturas' && can(role, 'sell') ? <button className="btn btn-primary" disabled={!db.products.length} onClick={() => setModal({ kind: 'invoice' })}><Plus size={16} />Nueva factura</button>
    : page === 'ordenes' && can(role, 'stock') ? <button className="btn btn-primary" disabled={!db.products.length} onClick={() => setModal({ kind: 'po' })}><Plus size={16} />Nueva orden</button> : null;

  const empty = db.products.length === 0 && !['ajustes'].includes(page);

  return (
    <Shell name="NexusStock" mark="NS" nav={NAV} active={page} onNav={setPage} title={TITLES[page]} actions={headerActions} foot={foot}>
      {empty ? <EmptyCatalog role={role} busy={busy}
          onAdd={() => setModal({ kind: 'product' })}
          onSample={() => void run(() => api.loadSampleData(orgId), 'Datos de ejemplo cargados', false)} /> : <>
        {page === 'resumen' && <Dashboard db={db} plans={plans} forecasts={forecasts} go={setPage} onPO={can(role, 'stock') ? (productId, qty) => setModal({ kind: 'po', productId, qty }) : undefined} />}
        {page === 'inventario' && <Inventory db={db} plans={plans} onEdit={can(role, 'stock') ? p => setModal({ kind: 'product', product: p }) : undefined} onMove={can(role, 'stock') ? p => setModal({ kind: 'move', product: p }) : undefined} />}
        {page === 'pronostico' && <ForecastPage db={db} forecasts={forecasts} plans={plans} onOrder={pendingFor} onPO={can(role, 'stock') ? (productId, qty) => setModal({ kind: 'po', productId, qty }) : undefined} />}
        {page === 'ordenes' && <Orders db={db} onReceive={can(role, 'stock') ? actions.receivePO : undefined} onCancel={can(role, 'stock') ? actions.cancelPO : undefined} />}
        {page === 'facturas' && <Invoices db={db} onView={inv => setModal({ kind: 'viewInvoice', inv })} />}
        {page === 'movimientos' && <Movements db={db} />}
      </>}
      {page === 'ajustes' && <SettingsPage db={db} userEmail={userEmail} busy={busy} run={run} onOrgsChanged={onOrgsChanged} />}

      {modal?.kind === 'product' && <ProductForm product={modal.product} busy={busy} onSave={actions.saveProduct} onClose={() => setModal(null)} />}
      {modal?.kind === 'move' && <MoveForm product={modal.product} busy={busy} onSave={actions.move} onClose={() => setModal(null)} />}
      {modal?.kind === 'po' && <POForm db={db} productId={modal.productId} qty={modal.qty} busy={busy} onSave={actions.createPO} onClose={() => setModal(null)} />}
      {modal?.kind === 'invoice' && <InvoiceForm db={db} busy={busy} onSave={actions.createInvoice} onClose={() => setModal(null)} />}
      {modal?.kind === 'viewInvoice' && <InvoiceView db={db} inv={db.invoices.find(i => i.id === modal.inv.id) ?? modal.inv} onCancel={can(role, 'sell') ? actions.cancelInvoice : undefined} onClose={() => setModal(null)} />}
      {toast}
    </Shell>
  );
}

function EmptyCatalog({ role, busy, onAdd, onSample }: { role: Org['role']; busy: boolean; onAdd: () => void; onSample: () => void }) {
  return (
    <div className="card" style={{ maxWidth: 620 }}>
      <h2 style={{ fontSize: 17, marginBottom: 6 }}>Tu catálogo está vacío</h2>
      <p className="muted" style={{ marginTop: 0 }}>Agrega tus productos con su existencia inicial por almacén. Desde ahí NexusStock calcula el pronóstico de demanda, te avisa cuándo reponer y descuenta el inventario con cada factura.</p>
      {can(role, 'stock') ? <div className="row">
        <button className="btn btn-primary" onClick={onAdd}><Plus size={16} />Agregar producto</button>
        {role === 'admin' && <button className="btn" disabled={busy} onClick={onSample}>{busy ? 'Cargando…' : 'Probar con datos de ejemplo'}</button>}
      </div> : <p className="muted">Pide a un administrador que cargue el catálogo.</p>}
    </div>
  );
}

function SettingsPage({ db, userEmail, busy, run, onOrgsChanged }: { db: DB; userEmail: string; busy: boolean; run: (fn: () => Promise<unknown>, ok: string, close?: boolean) => Promise<boolean>; onOrgsChanged: () => Promise<void> }) {
  const admin = db.org.role === 'admin';
  const [name, setName] = useState(db.org.name); const [rnc, setRnc] = useState(db.org.rnc); const [address, setAddress] = useState(db.org.address);
  const [wh, setWh] = useState('');
  const [members, setMembers] = useState<{ user_id: string; email: string; role: Org['role'] }[] | null>(null);
  const [mEmail, setMEmail] = useState(''); const [mRole, setMRole] = useState<Org['role']>('ventas');
  const [err, setErr] = useState('');
  const loadMembers = useCallback(async () => { try { setMembers(await api.listMembers(db.org.id)); } catch (e) { setErr(friendlyError(e)); } }, [db.org.id]);
  useEffect(() => { void loadMembers(); }, [loadMembers]);

  const saveOrg = async () => {
    const d = rnc.replace(/\D/g, '');
    if (name.trim().length < 2) return setErr('Escribe el nombre de la empresa.');
    if (d && !/^(\d{9}|\d{11})$/.test(d)) return setErr('El RNC debe tener 9 dígitos (o la cédula 11).');
    setErr('');
    if (await run(() => api.updateOrganization(db.org.id, name, d, address), 'Datos de la empresa guardados', false)) await onOrgsChanged();
  };
  const importCsv = async (file: File) => {
    const text = await file.text();
    const rows = text.split(/\r?\n/).slice(1).map(l => l.split(/[,;]/).map(c => c.trim().replace(/^"|"$/g, ''))).filter(c => c.length >= 3 && c[0])
      .map(([sku, week_start, qty]) => ({ sku, week_start, qty: Number(qty) })).filter(r => /^\d{4}-\d{2}-\d{2}$/.test(r.week_start) && r.qty >= 0);
    if (!rows.length) return setErr('El CSV no tiene filas válidas. Columnas: sku, semana (AAAA-MM-DD), cantidad.');
    setErr('');
    await run(() => api.importSalesHistory(db.org.id, rows), `Historial importado: ${rows.length} filas`, false);
  };

  return (
    <div className="grid g-2">
      <div className="card">
        <div className="card-h"><h2>Empresa</h2></div>
        <p className="muted" style={{ marginTop: 0 }}>Estos datos salen como emisor en tus e-CF.</p>
        <div className="field"><label className="label" htmlFor="s-n">Razón social</label><input id="s-n" className="input" disabled={!admin} value={name} onChange={e => setName(e.target.value)} /></div>
        <div className="grid g-2" style={{ marginTop: 10 }}>
          <div className="field"><label className="label" htmlFor="s-r">RNC</label><input id="s-r" className="input mono" disabled={!admin} value={rnc} onChange={e => setRnc(e.target.value.replace(/[^\d-]/g, ''))} /></div>
          <div className="field"><label className="label" htmlFor="s-i">ITBIS</label><input id="s-i" className="input" disabled value={`${Math.round(db.org.itbisRate * 100)} %`} /></div>
        </div>
        <div className="field" style={{ marginTop: 10 }}><label className="label" htmlFor="s-a">Dirección</label><input id="s-a" className="input" disabled={!admin} value={address} onChange={e => setAddress(e.target.value)} /></div>
        {admin && <button className="btn btn-primary" style={{ marginTop: 12 }} disabled={busy} onClick={() => void saveOrg()}>Guardar</button>}
      </div>

      <div className="card">
        <div className="card-h"><h2>Almacenes</h2></div>
        <ul style={{ margin: '0 0 12px', paddingLeft: 18 }}>{db.warehouses.map(w => <li key={w.id}>{w.name}</li>)}</ul>
        {admin && <div className="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-end' }}>
          <div className="field" style={{ flex: 1 }}><label className="label" htmlFor="s-w">Nuevo almacén</label><input id="s-w" className="input" placeholder="Ej. Santiago · Cibao" value={wh} onChange={e => setWh(e.target.value)} /></div>
          <button className="btn" disabled={busy || wh.trim().length < 2} onClick={async () => { if (await run(() => api.addWarehouse(db.org.id, wh), 'Almacén agregado', false)) setWh(''); }}><Plus size={15} />Agregar</button>
        </div>}
      </div>

      <div className="card">
        <div className="card-h"><h2>Equipo</h2></div>
        {members === null ? <p className="muted">Cargando…</p> : <table><tbody>{members.map(m => (
          <tr key={m.user_id}><td>{m.email}{m.email === userEmail && <span className="muted"> (tú)</span>}</td><td>{ROLE_LABEL[m.role]}</td>
            <td style={{ textAlign: 'right' }}>{admin && m.email !== userEmail && <button className="btn btn-ghost btn-sm" aria-label={`Quitar a ${m.email}`} disabled={busy} onClick={async () => { if (confirm(`¿Quitar a ${m.email} de la empresa?`) && await run(() => api.removeMember(db.org.id, m.user_id), 'Miembro quitado', false)) await loadMembers(); }}><X size={14} /></button>}</td></tr>
        ))}</tbody></table>}
        {admin && <>
          <p className="muted" style={{ fontSize: 13 }}>Tu compañero primero crea su cuenta en esta misma página; luego lo agregas con su correo.</p>
          <div className="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-end' }}>
            <div className="field" style={{ flex: 1, minWidth: 0 }}><label className="label" htmlFor="s-me">Correo</label><input id="s-me" className="input" type="email" value={mEmail} onChange={e => setMEmail(e.target.value)} /></div>
            <div className="field"><label className="label" htmlFor="s-mr">Rol</label><select id="s-mr" className="select" value={mRole} onChange={e => setMRole(e.target.value as Org['role'])}><option value="ventas">Ventas</option><option value="almacen">Almacén</option><option value="admin">Administrador</option></select></div>
            <button className="btn" disabled={busy || !/^\S+@\S+\.\S+$/.test(mEmail)} onClick={async () => { if (await run(() => api.addMember(db.org.id, mEmail, mRole), 'Miembro agregado', false)) { setMEmail(''); await loadMembers(); } }}>Agregar</button>
          </div>
        </>}
      </div>

      {admin && <div className="card">
        <div className="card-h"><h2>Historial de ventas</h2></div>
        <p className="muted" style={{ marginTop: 0 }}>Para que el pronóstico funcione desde el primer día, sube tus ventas semanales pasadas en CSV con las columnas <code>sku, semana, cantidad</code> (semana en formato AAAA-MM-DD).</p>
        <div className="row">
          <label className="btn"><Upload size={15} />Subir CSV<input type="file" accept=".csv,text/csv" hidden onChange={e => { const f = e.target.files?.[0]; if (f) void importCsv(f); e.target.value = ''; }} /></label>
          <button className="btn btn-ghost" onClick={() => downloadFile('plantilla-historial.csv', 'sku,semana,cantidad\n' + db.products.slice(0, 3).map(p => `${p.sku},2026-01-05,0`).join('\n') + '\n', 'text/csv')}><Download size={15} />Plantilla</button>
        </div>
      </div>}
      {err && <p role="alert" style={{ color: 'var(--danger)', margin: 0 }}>{err}</p>}
    </div>
  );
}

type Plans = Record<string, ReturnType<typeof reorderPlan>>;
type Forecasts = Record<string, ReturnType<typeof forecast>>;

function stockStatus(p: Product, plan: Plans[string]) {
  const t = totalStock(p);
  if (t <= 0) return <span className="badge b-bad">Agotado</span>;
  if (t <= plan.reorderPoint) return <span className="badge b-warn">Reponer</span>;
  return <span className="badge b-ok">Correcto</span>;
}

function Dashboard({ db, plans, forecasts, go, onPO }: { db: DB; plans: Plans; forecasts: Forecasts; go: (p: Page) => void; onPO?: (pid: string, qty: number) => void }) {
  const value = db.products.reduce((a, p) => a + totalStock(p) * p.cost, 0);
  const alerts = db.products.filter(p => totalStock(p) <= plans[p.id].reorderPoint);
  const salesHist = Array.from({ length: 52 }, (_, w) => db.products.reduce((a, p) => a + p.history[w] * p.price, 0));
  const fut = Array.from({ length: 8 }, (_, h) => db.products.reduce((a, p) => a + forecasts[p.id].future[h] * p.price, 0));
  const last4 = salesHist.slice(-4).reduce((a, b) => a + b, 0), prev4 = salesHist.slice(-8, -4).reduce((a, b) => a + b, 0);
  const now = new Date();
  const billed = db.invoices.filter(i => i.status === 'emitida' && new Date(i.date).getMonth() === now.getMonth()).reduce((a, i) => a + invoiceTotals(i).total, 0);
  const show = 20;
  const labels = weekLabels(show + 8, 8);
  const byWh = WAREHOUSES.map((w, i) => ({ label: w.name.split(' · ')[0], value: db.products.reduce((a, p) => a + p.stock[w.id] * p.cost, 0), color: ['var(--c-cobalt)', 'var(--c-ink)', 'var(--c-sky)'][i] }));
  const byCat = Object.entries(db.products.reduce<Record<string, number>>((a, p) => { a[p.category] = (a[p.category] ?? 0) + p.history.slice(-4).reduce((x, y) => x + y, 0) * p.price; return a; }, {})).sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value }));
  return (
    <>
      <div className="grid g-4">
        <div className="card"><div className="kpi-label">Valor del inventario (a costo)</div><div className="kpi-value">{fmtMoney(value)}</div><div className="kpi-delta muted">{fmtNum(db.products.reduce((a, p) => a + totalStock(p), 0))} unidades en 3 almacenes</div></div>
        <div className="card"><div className="kpi-label">Ventas últimas 4 semanas</div><div className="kpi-value">{fmtMoney(last4)}</div><div className={`kpi-delta ${last4 >= prev4 ? 'up' : 'down'}`}>{last4 >= prev4 ? '▲' : '▼'} {fmtNum(Math.abs((last4 / prev4 - 1) * 100), 1)} % vs. 4 semanas previas</div></div>
        <div className="card"><div className="kpi-label">Facturado este mes (con ITBIS)</div><div className="kpi-value">{fmtMoney(billed)}</div><div className="kpi-delta muted">{db.invoices.filter(i => i.status === 'emitida').length} facturas emitidas</div></div>
        <div className="card"><div className="kpi-label">Productos por reponer</div><div className="kpi-value" style={{ color: alerts.length ? 'var(--warning)' : undefined }}>{alerts.length}</div><div className="kpi-delta muted">de {db.products.length} productos</div></div>
      </div>
      <div className="grid g-21">
        <div className="card">
          <div className="card-h"><h2>Ventas semanales y pronóstico</h2><div className="legend"><span><i style={{ background: 'var(--c-cobalt)' }} />Real</span><span><i style={{ background: 'var(--c-amber)' }} />Pronóstico</span></div></div>
          <LineChart label="Ventas semanales reales y pronóstico de 8 semanas" labels={labels} format={n => fmtMoney(n)}
            series={[{ name: 'Real', color: 'var(--c-cobalt)', values: [...salesHist.slice(-show), ...Array(8).fill(null)], area: true }, { name: 'Pronóstico', color: 'var(--c-amber)', dashed: true, values: [...Array(show - 1).fill(null), salesHist[51], ...fut] }]} />
        </div>
        <div className="card">
          <div className="card-h"><h2>Alertas de reposición</h2><button className="btn btn-ghost btn-sm" onClick={() => go('pronostico')}>Ver todo</button></div>
          {alerts.length === 0 ? <div className="empty">Todo el inventario está por encima del punto de reorden.</div> : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {alerts.slice(0, 6).map(p => (
                <div key={p.id} className="row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap', borderBottom: '1px solid var(--line)', paddingBottom: 10 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}><AlertTriangle size={13} color="var(--warning)" style={{ marginRight: 6, verticalAlign: -1 }} />{p.name}</div>
                    <div className="muted" style={{ fontSize: 12.5 }}>{fmtNum(totalStock(p))} {p.unit} · cubre {fmtNum(plans[p.id].weeksOfCover, 1)} sem.</div>
                  </div>
                  {plans[p.id].suggested > 0 ? (onPO && <button className="btn btn-sm" onClick={() => onPO(p.id, plans[p.id].suggested)}>Pedir {fmtNum(plans[p.id].suggested)}</button>) : <span className="badge b-info">En camino</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="grid g-2">
        <div className="card"><div className="card-h"><h2>Valor por almacén</h2></div><Donut label="Valor del inventario por almacén" data={byWh} format={n => fmtMoney(n)} /></div>
        <div className="card"><div className="card-h"><h2>Ventas por categoría · 4 semanas</h2></div><BarChart horizontal label="Ventas por categoría" data={byCat} format={n => fmtMoney(n)} /></div>
      </div>
    </>
  );
}

function Inventory({ db, plans, onEdit, onMove }: { db: DB; plans: Plans; onEdit?: (p: Product) => void; onMove?: (p: Product) => void }) {
  const [q, setQ] = useState(''); const [cat, setCat] = useState(''); const [st, setSt] = useState('');
  const cats = [...new Set(db.products.map(p => p.category))];
  const rows = db.products.filter(p => (!q || `${p.sku} ${p.name}`.toLowerCase().includes(q.toLowerCase())) && (!cat || p.category === cat) && (!st || (st === 'low' ? totalStock(p) <= plans[p.id].reorderPoint : totalStock(p) > plans[p.id].reorderPoint)));
  const exportCsv = () => downloadFile('inventario.csv', ['SKU,Producto,Categoría,Santo Domingo,Santiago,La Romana,Total,Costo,Precio', ...rows.map(p => [p.sku, `"${p.name}"`, p.category, p.stock.sdq, p.stock.sti, p.stock.est, totalStock(p), p.cost, p.price].join(','))].join('\n'), 'text/csv');
  return (
    <div className="card">
      <div className="row" style={{ marginBottom: 14 }}>
        <div style={{ position: 'relative', flex: '1 1 220px' }}><Search size={15} style={{ position: 'absolute', left: 10, top: 12, color: 'var(--muted)' }} aria-hidden="true" /><input className="input" style={{ paddingLeft: 32 }} placeholder="Buscar por SKU o nombre" value={q} onChange={e => setQ(e.target.value)} aria-label="Buscar producto" /></div>
        <select className="select" style={{ width: 'auto' }} value={cat} onChange={e => setCat(e.target.value)} aria-label="Categoría"><option value="">Todas las categorías</option>{cats.map(c => <option key={c}>{c}</option>)}</select>
        <select className="select" style={{ width: 'auto' }} value={st} onChange={e => setSt(e.target.value)} aria-label="Estado"><option value="">Todos los estados</option><option value="low">Por reponer</option><option value="ok">Correcto</option></select>
        <button className="btn" onClick={exportCsv}><Download size={15} />CSV</button>
      </div>
      <div className="table-wrap" tabIndex={0}>
        <table>
          <thead><tr><th>SKU</th><th>Producto</th>{WAREHOUSES.map(w => <th key={w.id} className="num">{w.name.split(' · ')[0]}</th>)}<th className="num">Total</th><th>Tendencia</th><th>Estado</th><th><span className="sr-only">Acciones</span></th></tr></thead>
          <tbody>
            {rows.map(p => (
              <tr key={p.id}>
                <td className="mono" style={{ fontSize: 12.5 }}>{p.sku}</td>
                <td><div style={{ fontWeight: 500 }}>{p.name}</div><div className="muted" style={{ fontSize: 12.5 }}>{p.category} · {fmtMoney(p.price)} / {p.unit}</div></td>
                {WAREHOUSES.map(w => <td key={w.id} className="num" style={{ color: p.stock[w.id] < 0 ? 'var(--danger)' : undefined }}>{fmtNum(p.stock[w.id])}</td>)}
                <td className="num" style={{ fontWeight: 600 }}>{fmtNum(totalStock(p))}</td>
                <td><Sparkline values={p.history.slice(-16)} /></td>
                <td>{stockStatus(p, plans[p.id])}</td>
                <td>{onMove && onEdit && <div className="row" style={{ flexWrap: 'nowrap', gap: 4 }}><button className="btn btn-sm" onClick={() => onMove(p)}><ArrowLeftRight size={14} />Mover</button><button className="btn btn-ghost btn-sm" onClick={() => onEdit(p)}>Editar</button></div>}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={9} className="empty">No hay productos con esos filtros.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ForecastPage({ db, forecasts, plans, onOrder, onPO }: { db: DB; forecasts: Forecasts; plans: Plans; onOrder: (pid: string) => number; onPO?: (pid: string, qty: number) => void }) {
  const [pid, setPid] = useState(db.products[0]?.id);
  const p = db.products.find(x => x.id === pid) ?? db.products[0];
  if (!p) return <div className="card empty">Agrega productos para ver su pronóstico.</div>;
  const f = forecasts[p.id], plan = plans[p.id];
  const show = 26; const labels = weekLabels(show + 8, 8);
  const upper = f.future.map((v, h) => v + 1.65 * f.sigma * Math.sqrt(h + 1));
  const sorted = [...db.products].sort((a, b) => plans[a.id].weeksOfCover - plans[b.id].weeksOfCover);
  return (
    <>
      <div className="card">
        <div className="card-h" style={{ flexWrap: 'wrap' }}>
          <div className="field" style={{ minWidth: 260 }}><label className="label" htmlFor="fp">Producto</label><select id="fp" className="select" value={p.id} onChange={e => setPid(e.target.value)}>{db.products.map(x => <option key={x.id} value={x.id}>{x.sku} · {x.name}</option>)}</select></div>
          <div className="legend"><span><i style={{ background: 'var(--c-cobalt)' }} />Ventas reales</span><span><i style={{ background: 'var(--c-amber)' }} />Pronóstico</span><span><i style={{ background: 'var(--c-band)' }} />Rango alto (95 %)</span></div>
        </div>
        <LineChart label={`Ventas y pronóstico de ${p.name}`} labels={labels} format={n => fmtNum(n)} height={260}
          series={[
            { name: 'Ventas reales', color: 'var(--c-cobalt)', values: [...p.history.slice(-show), ...Array(8).fill(null)], area: true },
            { name: 'Pronóstico', color: 'var(--c-amber)', dashed: true, values: [...Array(show - 1).fill(null), p.history[51], ...f.future.map(Math.round)] },
            { name: 'Rango alto', color: 'var(--c-band)', dashed: true, values: [...Array(show).fill(null), ...upper.map(Math.round)] },
          ]} />
        <div className="grid g-4" style={{ marginTop: 16 }}>
          <div><div className="kpi-label">Existencia + en camino</div><div className="kpi-value">{fmtNum(totalStock(p))} <span className="muted" style={{ fontSize: 15 }}>+ {fmtNum(onOrder(p.id))}</span></div></div>
          <div><div className="kpi-label">Punto de reorden</div><div className="kpi-value">{fmtNum(plan.reorderPoint)}</div><div className="kpi-delta muted">incluye {fmtNum(plan.safety)} de seguridad</div></div>
          <div><div className="kpi-label">Error del modelo (MAPE, 8 sem.)</div><div className="kpi-value">{fmtNum(f.mape * 100, 1)} %</div><div className="kpi-delta muted">Holt α={f.alpha.toFixed(2)} β={f.beta.toFixed(2)}</div></div>
          <div><div className="kpi-label">Pedido sugerido</div><div className="kpi-value" style={{ color: plan.suggested ? 'var(--accent)' : undefined }}>{fmtNum(plan.suggested)} <span className="muted" style={{ fontSize: 15 }}>{p.unit}</span></div>
            {plan.suggested > 0 && onPO && <button className="btn btn-primary btn-sm" style={{ marginTop: 6 }} onClick={() => onPO(p.id, plan.suggested)}>Crear orden de compra</button>}</div>
        </div>
        <p className="muted" style={{ fontSize: 12.5, margin: '14px 0 0' }}>El pronóstico usa suavizado exponencial doble (nivel y tendencia), ajustado con las últimas 8 semanas como prueba. El punto de reorden cubre la demanda esperada durante los {p.leadTimeWeeks} sem. de entrega del proveedor más un inventario de seguridad para un nivel de servicio del 95 %.</p>
      </div>
      <div className="card">
        <div className="card-h"><h2>Plan de reposición de todos los productos</h2></div>
        <div className="table-wrap" tabIndex={0}><table>
          <thead><tr><th>Producto</th><th className="num">Existencia</th><th className="num">En camino</th><th className="num">Demanda prox. 4 sem.</th><th className="num">Semanas de cobertura</th><th className="num">Punto de reorden</th><th className="num">Sugerido</th><th><span className="sr-only">Acciones</span></th></tr></thead>
          <tbody>{sorted.map(x => (
            <tr key={x.id}>
              <td><button className="btn btn-ghost btn-sm" style={{ padding: 0, fontWeight: 500 }} onClick={() => setPid(x.id)}>{x.name}</button></td>
              <td className="num">{fmtNum(totalStock(x))}</td><td className="num">{fmtNum(onOrder(x.id))}</td>
              <td className="num">{fmtNum(forecasts[x.id].future.slice(0, 4).reduce((a, b) => a + b, 0))}</td>
              <td className="num" style={{ color: plans[x.id].weeksOfCover < x.leadTimeWeeks ? 'var(--danger)' : undefined }}>{fmtNum(plans[x.id].weeksOfCover, 1)}</td>
              <td className="num">{fmtNum(plans[x.id].reorderPoint)}</td>
              <td className="num" style={{ fontWeight: 600 }}>{plans[x.id].suggested ? fmtNum(plans[x.id].suggested) : '—'}</td>
              <td>{plans[x.id].suggested > 0 && onPO && <button className="btn btn-sm" onClick={() => onPO(x.id, plans[x.id].suggested)}>Pedir</button>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </div>
    </>
  );
}

function Orders({ db, onReceive, onCancel }: { db: DB; onReceive?: (id: string) => void; onCancel?: (id: string) => void }) {
  const name = (pid: string) => db.products.find(p => p.id === pid)?.name ?? '—';
  return (
    <div className="card"><div className="table-wrap" tabIndex={0}><table>
      <thead><tr><th>Folio</th><th>Fecha</th><th>Proveedor</th><th>Producto</th><th className="num">Cantidad</th><th>Destino</th><th className="num">Importe</th><th>Estado</th><th><span className="sr-only">Acciones</span></th></tr></thead>
      <tbody>{db.orders.map(o => (
        <tr key={o.id}>
          <td className="mono">{o.folio}</td><td>{fmtDate(o.date)}</td><td>{o.supplier}</td><td>{name(o.productId)}</td>
          <td className="num">{fmtNum(o.qty)}</td><td>{whName(o.warehouse)}</td><td className="num">{fmtMoney(o.qty * o.cost)}</td>
          <td><span className={`badge ${o.status === 'recibida' ? 'b-ok' : o.status === 'pendiente' ? 'b-info' : ''}`}>{o.status}</span></td>
          <td>{o.status === 'pendiente' && onReceive && onCancel && <div className="row" style={{ flexWrap: 'nowrap', gap: 4 }}><button className="btn btn-sm" onClick={() => onReceive(o.id)}><Check size={14} />Recibir</button><button className="btn btn-ghost btn-sm" aria-label={`Cancelar ${o.folio}`} onClick={() => onCancel(o.id)}><X size={14} /></button></div>}</td>
        </tr>
      ))}{db.orders.length === 0 && <tr><td colSpan={9} className="empty">Sin órdenes de compra.</td></tr>}</tbody>
    </table></div></div>
  );
}

function Invoices({ db, onView }: { db: DB; onView: (i: Invoice) => void }) {
  return (
    <div className="card"><div className="table-wrap" tabIndex={0}><table>
      <thead><tr><th>e-NCF</th><th>Fecha</th><th>Cliente</th><th>RNC / cédula</th><th>Pago</th><th className="num">Total</th><th>Estado</th><th><span className="sr-only">Acciones</span></th></tr></thead>
      <tbody>{db.invoices.map(i => (
        <tr key={i.id}>
          <td className="mono">{i.folio}</td><td>{fmtDate(i.date)}</td><td>{i.customer}</td><td className="mono" style={{ fontSize: 12.5 }}>{i.rnc || 'Consumidor final'}</td><td style={{ textTransform: 'capitalize' }}>{i.payment === 'credito' ? 'crédito' : 'contado'}</td>
          <td className="num">{fmtMoney(invoiceTotals(i).total)}</td>
          <td><span className={`badge ${i.status === 'emitida' ? 'b-ok' : 'b-bad'}`}>{i.status}</span></td>
          <td><button className="btn btn-sm" onClick={() => onView(i)}>Ver</button></td>
        </tr>
      ))}{db.invoices.length === 0 && <tr><td colSpan={8} className="empty">Sin facturas.</td></tr>}</tbody>
    </table></div></div>
  );
}

function Movements({ db }: { db: DB }) {
  const name = (pid: string) => db.products.find(p => p.id === pid)?.name ?? '—';
  const cls: Record<string, string> = { entrada: 'b-ok', venta: 'b-info', salida: 'b-warn', traspaso: '', ajuste: 'b-bad' };
  return (
    <div className="card"><div className="table-wrap" tabIndex={0}><table>
      <thead><tr><th>Fecha</th><th>Tipo</th><th>Producto</th><th className="num">Cantidad</th><th>Origen</th><th>Destino</th><th>Nota</th></tr></thead>
      <tbody>{db.movements.slice(0, 200).map(m => (
        <tr key={m.id}><td style={{ whiteSpace: 'nowrap' }}>{fmtDate(m.date)}</td><td><span className={`badge ${cls[m.type]}`}>{m.type}</span></td><td>{name(m.productId)}</td><td className="num">{fmtNum(m.qty)}</td><td>{whName(m.from)}</td><td>{whName(m.to)}</td><td className="muted">{m.note}</td></tr>
      ))}</tbody>
    </table></div></div>
  );
}

function ProductForm({ product, busy, onSave, onClose }: { product?: Product; busy: boolean; onSave: (p: Product, initial: { warehouse_id: string; qty: number }[], isNew: boolean) => void; onClose: () => void }) {
  const [f, setF] = useState<Product>(() => product ?? { id: '', sku: '', name: '', category: 'General', unit: 'ud.', cost: 0, price: 0, leadTimeWeeks: 2, stock: Object.fromEntries(WAREHOUSES.map(w => [w.id, 0])), history: Array.from({ length: 52 }, () => 0) });
  const [err, setErr] = useState('');
  const set = <K extends keyof Product>(k: K, v: Product[K]) => setF(x => ({ ...x, [k]: v }));
  const submit = () => {
    if (!f.sku.trim() || !f.name.trim()) return setErr('Escribe el SKU y el nombre.');
    if (f.price < f.cost) return setErr('El precio de venta es menor que el costo.');
    if (Object.values(f.stock).some(v => v < 0)) return setErr('La existencia inicial no puede ser negativa.');
    onSave(f, product ? [] : Object.entries(f.stock).map(([warehouse_id, qty]) => ({ warehouse_id, qty })), !product);
  };
  return (
    <Modal title={product ? 'Editar producto' : 'Nuevo producto'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancelar</button><button className="btn btn-primary" disabled={busy} onClick={submit}>Guardar</button></>}>
      <div className="grid g-2">
        <div className="field"><label className="label" htmlFor="sku">SKU</label><input id="sku" className="input mono" value={f.sku} onChange={e => set('sku', e.target.value.toUpperCase())} /></div>
        <div className="field"><label className="label" htmlFor="cat">Categoría</label><input id="cat" className="input" list="cat-l" value={f.category} onChange={e => set('category', e.target.value)} /><datalist id="cat-l">{['General', 'Eléctrico', 'Iluminación', 'Plomería', 'Herramienta', 'Pintura', 'Seguridad'].map(c => <option key={c} value={c} />)}</datalist></div>
      </div>
      <div className="field"><label className="label" htmlFor="pname">Nombre</label><input id="pname" className="input" value={f.name} onChange={e => set('name', e.target.value)} /></div>
      <div className="grid g-2">
        <div className="field"><label className="label" htmlFor="cost">Costo (RD$)</label><input id="cost" type="number" min="0" className="input" value={f.cost} onChange={e => set('cost', +e.target.value)} /></div>
        <div className="field"><label className="label" htmlFor="price">Precio de venta (RD$)</label><input id="price" type="number" min="0" className="input" value={f.price} onChange={e => set('price', +e.target.value)} /></div>
        <div className="field"><label className="label" htmlFor="unit">Unidad</label><input id="unit" className="input" value={f.unit} onChange={e => set('unit', e.target.value)} /></div>
        <div className="field"><label className="label" htmlFor="lead">Entrega del proveedor (semanas)</label><input id="lead" type="number" min="1" max="12" className="input" value={f.leadTimeWeeks} onChange={e => set('leadTimeWeeks', Math.max(1, +e.target.value))} /></div>
      </div>
      {!product && <div className="grid g-3">{WAREHOUSES.map(w => <div key={w.id} className="field"><label className="label" htmlFor={`s-${w.id}`}>Inicial {w.name.split(' · ')[0]}</label><input id={`s-${w.id}`} type="number" min="0" className="input" value={f.stock[w.id]} onChange={e => set('stock', { ...f.stock, [w.id]: +e.target.value })} /></div>)}</div>}
      {err && <p role="alert" style={{ color: 'var(--danger)', margin: 0 }}>{err}</p>}
    </Modal>
  );
}

function MoveForm({ product, busy, onSave, onClose }: { product: Product; busy: boolean; onSave: (pid: string, type: 'entrada' | 'salida' | 'traspaso' | 'ajuste', qty: number, from: WarehouseId | undefined, to: WarehouseId | undefined, note: string) => void; onClose: () => void }) {
  const [type, setType] = useState<'entrada' | 'salida' | 'traspaso' | 'ajuste'>('traspaso');
  const [qty, setQty] = useState(1); const [from, setFrom] = useState<WarehouseId>(WAREHOUSES[0]?.id ?? ''); const [to, setTo] = useState<WarehouseId>(WAREHOUSES[1]?.id ?? WAREHOUSES[0]?.id ?? ''); const [note, setNote] = useState('');
  const needsFrom = type !== 'entrada', needsTo = type === 'entrada' || type === 'traspaso';
  const err = qty <= 0 ? 'La cantidad debe ser mayor que cero.' : needsFrom && qty > product.stock[from] ? `Solo hay ${product.stock[from]} en ${whName(from)}.` : type === 'traspaso' && from === to ? 'Elige almacenes distintos.' : '';
  return (
    <Modal title={`Mover · ${product.name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancelar</button><button className="btn btn-primary" disabled={!!err || busy} onClick={() => onSave(product.id, type, qty, needsFrom ? from : undefined, needsTo ? to : undefined, note || type)}>Registrar</button></>}>
      <div role="tablist" className="tabs">{(['traspaso', 'entrada', 'salida', 'ajuste'] as const).map(t => <button key={t} role="tab" aria-selected={type === t} className="tab" onClick={() => setType(t)} style={{ textTransform: 'capitalize' }}>{t}</button>)}</div>
      <div className="grid g-3">
        {needsFrom && <div className="field"><label className="label" htmlFor="from">Desde</label><select id="from" className="select" value={from} onChange={e => setFrom(e.target.value as WarehouseId)}>{WAREHOUSES.map(w => <option key={w.id} value={w.id}>{w.name.split(' · ')[0]} ({product.stock[w.id]})</option>)}</select></div>}
        {needsTo && <div className="field"><label className="label" htmlFor="to">Hacia</label><select id="to" className="select" value={to} onChange={e => setTo(e.target.value as WarehouseId)}>{WAREHOUSES.map(w => <option key={w.id} value={w.id}>{w.name.split(' · ')[0]}</option>)}</select></div>}
        <div className="field"><label className="label" htmlFor="qty">Cantidad ({product.unit})</label><input id="qty" type="number" min="1" className="input" value={qty} onChange={e => setQty(+e.target.value)} /></div>
      </div>
      <div className="field"><label className="label" htmlFor="note">Nota</label><input id="note" className="input" placeholder="Ej. Merma, devolución, balanceo de almacenes" value={note} onChange={e => setNote(e.target.value)} /></div>
      {err && <p role="alert" style={{ color: 'var(--danger)', margin: 0 }}>{err}</p>}
    </Modal>
  );
}

function POForm({ db, productId, qty: q0, busy, onSave, onClose }: { db: DB; productId?: string; qty?: number; busy: boolean; onSave: (pid: string, qty: number, wh: WarehouseId, supplier: string) => void; onClose: () => void }) {
  const [pid, setPid] = useState(productId ?? db.products[0]?.id);
  const p = db.products.find(x => x.id === pid);
  const lowest = p ? WAREHOUSES.reduce((a, w) => ((p.stock[w.id] ?? 0) < (p.stock[a] ?? 0) ? w.id : a), WAREHOUSES[0]?.id ?? '') : WAREHOUSES[0]?.id ?? '';
  const [qty, setQty] = useState(q0 ?? 10); const [wh, setWh] = useState<WarehouseId>(lowest); const [sup, setSup] = useState(db.suppliers[0] ?? '');
  return (
    <Modal title="Nueva orden de compra" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancelar</button><button className="btn btn-primary" disabled={!p || qty <= 0 || sup.trim().length < 2 || busy} onClick={() => onSave(pid!, qty, wh, sup.trim())}>Crear orden</button></>}>
      <div className="field"><label className="label" htmlFor="po-p">Producto</label><select id="po-p" className="select" value={pid} onChange={e => setPid(e.target.value)}>{db.products.map(x => <option key={x.id} value={x.id}>{x.sku} · {x.name}</option>)}</select></div>
      <div className="grid g-2">
        <div className="field"><label className="label" htmlFor="po-q">Cantidad</label><input id="po-q" type="number" min="1" className="input" value={qty} onChange={e => setQty(+e.target.value)} /></div>
        <div className="field"><label className="label" htmlFor="po-w">Almacén destino</label><select id="po-w" className="select" value={wh} onChange={e => setWh(e.target.value as WarehouseId)}>{WAREHOUSES.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div>
      </div>
      <div className="field"><label className="label" htmlFor="po-s">Proveedor</label><input id="po-s" className="input" list="po-sl" placeholder="Nombre del proveedor" value={sup} onChange={e => setSup(e.target.value)} /><datalist id="po-sl">{db.suppliers.map(s => <option key={s} value={s} />)}</datalist></div>
      {p && <p className="muted" style={{ margin: 0 }}>Importe estimado: <strong style={{ color: 'var(--text)' }}>{fmtMoney(qty * p.cost)}</strong> · llega en ~{p.leadTimeWeeks} semanas</p>}
    </Modal>
  );
}

// RNC: 9 dígitos (empresas) · cédula: 11 dígitos (personas). Se aceptan con o sin guiones.
const ID_RE = /^(\d{9}|\d{11})$/;
function InvoiceForm({ db, busy, onSave, onClose }: { db: DB; busy: boolean; onSave: (inv: { ecfType: '31' | '32'; customer: string; rnc: string; payment: 'contado' | 'credito'; warehouse: string; lines: InvoiceLine[] }) => void; onClose: () => void }) {
  const [customer, setCustomer] = useState(''); const [rnc, setRnc] = useState(''); const [ecfType, setEcfType] = useState<'31' | '32'>('31'); const [payment, setPayment] = useState<'contado' | 'credito'>('contado'); const [wh, setWh] = useState<WarehouseId>(WAREHOUSES[0]?.id ?? '');
  const [lines, setLines] = useState<InvoiceLine[]>([]); const [pick, setPick] = useState(db.products[0]?.id ?? ''); const [qty, setQty] = useState(1);
  const [tried, setTried] = useState(false);
  const sub = lines.reduce((a, l) => a + l.qty * l.price, 0);
  const avail = (pid: string) => (db.products.find(p => p.id === pid)?.stock[wh] ?? 0) - lines.filter(l => l.productId === pid).reduce((a, l) => a + l.qty, 0);
  const add = () => { const p = db.products.find(x => x.id === pick); if (!p || qty <= 0 || qty > avail(pick)) return; setLines(ls => [...ls, { productId: p.id, description: p.name, qty, price: p.price }]); setQty(1); };
  const digits = rnc.replace(/\D/g, '');
  const errors = [
    ecfType === '31' && !customer.trim() && 'Escribe la razón social del cliente.',
    ecfType === '31' && !ID_RE.test(digits) && 'El RNC debe tener 9 dígitos (o la cédula 11).',
    ecfType === '32' && digits && !ID_RE.test(digits) && 'Si pones RNC o cédula, debe tener 9 u 11 dígitos.',
    lines.length === 0 && 'Agrega al menos un artículo.',
  ].filter(Boolean) as string[];
  return (
    <Modal title="Nueva factura (e-CF)" onClose={onClose} footer={<><span className="muted spacer" style={{ fontSize: 13 }}>Total con ITBIS: <strong style={{ color: 'var(--text)' }}>{fmtMoney(sub * (1 + db.org.itbisRate))}</strong></span><button className="btn" onClick={onClose}>Cancelar</button><button className="btn btn-primary" disabled={busy} onClick={() => { setTried(true); if (!errors.length) onSave({ customer: customer.trim() || 'Consumidor final', rnc: digits, ecfType, payment, warehouse: wh, lines }); }}>Emitir e-CF</button></>}>
      <div className="grid g-2">
        <div className="field"><label className="label" htmlFor="tipo">Tipo de comprobante</label><select id="tipo" className="select" value={ecfType} onChange={e => setEcfType(e.target.value as '31' | '32')}><option value="31">31 · Crédito fiscal (empresas)</option><option value="32">32 · Consumo (consumidor final)</option></select></div>
        <div className="field"><label className="label" htmlFor="pago">Condición de pago</label><select id="pago" className="select" value={payment} onChange={e => setPayment(e.target.value as 'contado' | 'credito')}><option value="contado">Contado</option><option value="credito">Crédito</option></select></div>
      </div>
      <div className="field"><label className="label" htmlFor="c">Razón social del cliente{ecfType === '32' && ' (opcional)'}</label><input id="c" className="input" value={customer} onChange={e => setCustomer(e.target.value)} /></div>
      <div className="grid g-2">
        <div className="field"><label className="label" htmlFor="rnc">RNC o cédula{ecfType === '32' && ' (opcional)'}</label><input id="rnc" className="input mono" inputMode="numeric" maxLength={13} placeholder="131245678" value={rnc} onChange={e => setRnc(e.target.value.replace(/[^\d-]/g, ''))} /></div>
        <div className="field"><label className="label" htmlFor="wh">Despachar desde</label><select id="wh" className="select" value={wh} onChange={e => { setWh(e.target.value as WarehouseId); setLines([]); }}>{WAREHOUSES.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div>
      </div>
      <div className="row" style={{ alignItems: 'flex-end', flexWrap: 'nowrap' }}>
        <div className="field" style={{ flex: 1, minWidth: 0 }}><label className="label" htmlFor="pick">Artículo</label><select id="pick" className="select" value={pick} onChange={e => setPick(e.target.value)}>{db.products.map(p => <option key={p.id} value={p.id} disabled={avail(p.id) <= 0}>{p.name} · {avail(p.id)} disp.</option>)}</select></div>
        <div className="field" style={{ width: 80 }}><label className="label" htmlFor="q">Cant.</label><input id="q" type="number" min="1" className="input" value={qty} onChange={e => setQty(+e.target.value)} /></div>
        <button className="btn" onClick={add} disabled={qty <= 0 || qty > avail(pick)}>Agregar</button>
      </div>
      {lines.length > 0 && <table><tbody>{lines.map((l, i) => <tr key={i}><td>{l.description}</td><td className="num">{l.qty} × {fmtMoney(l.price)}</td><td className="num">{fmtMoney(l.qty * l.price)}</td><td><button className="btn btn-ghost btn-sm" aria-label={`Quitar ${l.description}`} onClick={() => setLines(ls => ls.filter((_, j) => j !== i))}><X size={14} /></button></td></tr>)}</tbody></table>}
      {tried && errors.length > 0 && <ul role="alert" style={{ color: 'var(--danger)', margin: 0, paddingLeft: 18 }}>{errors.map(e => <li key={e}>{e}</li>)}</ul>}
    </Modal>
  );
}

function InvoiceView({ db, inv, onCancel, onClose }: { db: DB; inv: Invoice; onCancel?: (id: string) => void; onClose: () => void }) {
  const t = invoiceTotals(inv);
  const [tab, setTab] = useState<'pdf' | 'xml'>('pdf');
  const xml = buildEcfXml(inv, db.org);
  const print = () => {
    const w = window.open('', '_blank'); if (!w) return;
    w.document.write(`<html><head><title>Factura ${inv.folio}</title><style>body{font-family:system-ui;padding:32px;color:#0F1115}table{width:100%;border-collapse:collapse}td,th{padding:8px;border-bottom:1px solid #ddd;text-align:left}.r{text-align:right}</style></head><body>${document.getElementById('inv-print')!.innerHTML}</body></html>`);
    w.document.close(); w.focus(); w.print();
  };
  return (
    <Modal title={`Factura ${inv.folio}`} onClose={onClose} footer={<>
      {inv.status === 'emitida' && onCancel && <button className="btn btn-danger spacer" style={{ flex: 'none', marginRight: 'auto' }} onClick={() => confirm('¿Anular este e-CF y devolver la mercancía al inventario?') && onCancel(inv.id)}>Anular</button>}
      <button className="btn" onClick={() => downloadFile(`${inv.folio}.xml`, xml, 'application/xml')}><Download size={15} />XML</button>
      <button className="btn btn-primary" onClick={print}><Printer size={15} />Imprimir</button></>}>
      <div role="tablist" className="tabs"><button role="tab" className="tab" aria-selected={tab === 'pdf'} onClick={() => setTab('pdf')}>Representación impresa</button><button role="tab" className="tab" aria-selected={tab === 'xml'} onClick={() => setTab('xml')}>XML (e-CF DGII)</button></div>
      {tab === 'pdf' ? (
        <div id="inv-print">
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'nowrap' }}>
            <div><strong>{db.org.name}</strong><div className="muted" style={{ fontSize: 12.5 }}>{db.org.rnc ? `RNC ${db.org.rnc}` : 'RNC pendiente'}{db.org.address ? ` · ${db.org.address}` : ''}</div></div>
            <div style={{ textAlign: 'right' }}><div className="mono">{inv.folio}</div><div className="muted" style={{ fontSize: 12.5 }}>{fmtDate(inv.date)}</div><div className="muted" style={{ fontSize: 12.5 }}>{inv.ecfType === '31' ? 'Factura de crédito fiscal' : 'Factura de consumo'}</div>{inv.status === 'anulada' && <span className="badge b-bad">Anulada</span>}</div>
          </div>
          <div style={{ margin: '14px 0', padding: 12, background: 'var(--surface-2)', borderRadius: 6 }}><div style={{ fontWeight: 500 }}>{inv.customer}</div><div className="muted mono" style={{ fontSize: 12.5 }}>{inv.rnc ? `RNC/Cédula ${inv.rnc}` : 'Consumidor final'} · {inv.payment === 'credito' ? 'Crédito' : 'Contado'}</div></div>
          <table><thead><tr><th>Artículo</th><th className="num">Cant.</th><th className="num">P. unitario</th><th className="num">Importe</th></tr></thead>
            <tbody>{inv.lines.map((l, i) => <tr key={i}><td>{l.description}</td><td className="num">{l.qty}</td><td className="num">{fmtMoney(l.price)}</td><td className="num">{fmtMoney(l.qty * l.price)}</td></tr>)}</tbody></table>
          <div style={{ textAlign: 'right', marginTop: 10, lineHeight: 1.9 }}>Subtotal {fmtMoney(t.sub)}<br />ITBIS {fmtMoney(t.itbis)}<br /><strong style={{ fontSize: 16 }}>Total {fmtMoney(t.total)}</strong></div>
          <p className="muted" style={{ fontSize: 12, marginTop: 12 }}>Representación sin firma digital. Para que tenga validez fiscal, el e-CF debe firmarse con el certificado digital de la empresa y enviarse a la DGII, que devuelve el código de seguridad y el QR.</p>
        </div>
      ) : <pre className="code" tabIndex={0}>{xml}</pre>}
    </Modal>
  );
}
