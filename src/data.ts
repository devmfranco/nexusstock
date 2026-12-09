export type WarehouseId = string;
export interface Warehouse { id: WarehouseId; name: string }
// Almacenes de la empresa actual. Se rellenan al cargar los datos (ver remote.ts).
export let WAREHOUSES: Warehouse[] = [];
export function setWarehouses(list: Warehouse[]) { WAREHOUSES = list; }

export interface Org { id: string; name: string; rnc: string; address: string; itbisRate: number; role: 'admin' | 'ventas' | 'almacen' }

export interface Product {
  id: string; sku: string; name: string; category: string; unit: string;
  cost: number; price: number; leadTimeWeeks: number;
  stock: Record<WarehouseId, number>;
  history: number[]; // ventas semanales (52 semanas, la última es la más reciente)
}
export interface Movement { id: string; date: string; productId: string; type: 'entrada' | 'salida' | 'traspaso' | 'venta' | 'ajuste' | 'anulacion'; qty: number; from?: WarehouseId; to?: WarehouseId; note: string }
export interface PurchaseOrder { id: string; folio: string; date: string; supplier: string; productId: string; qty: number; warehouse: WarehouseId; cost: number; status: 'pendiente' | 'recibida' | 'cancelada' }
export interface InvoiceLine { productId: string; description: string; qty: number; price: number }
// e-CF tipo 31 = Factura de Crédito Fiscal (empresas con RNC) · tipo 32 = Factura de Consumo (consumidor final).
export interface Invoice { id: string; folio: string; date: string; customer: string; rnc: string; ecfType: '31' | '32'; payment: 'contado' | 'credito'; warehouse: WarehouseId; lines: InvoiceLine[]; status: 'emitida' | 'anulada'; subtotal: number; itbis: number; total: number }

export interface DB { org: Org; warehouses: Warehouse[]; products: Product[]; movements: Movement[]; orders: PurchaseOrder[]; invoices: Invoice[]; suppliers: string[] }

export const totalStock = (p: Product) => Object.values(p.stock).reduce((a, b) => a + b, 0);
// Los totales vienen calculados por el servidor (misma regla: ITBIS sobre el subtotal).
export const invoiceTotals = (inv: Invoice) => ({ sub: inv.subtotal, itbis: inv.itbis, total: inv.total });
