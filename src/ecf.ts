import { invoiceTotals, type Invoice, type Org } from './data';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const m = (n: number) => n.toFixed(2);
const ddmmyyyy = (iso: string) => { const d = new Date(iso); return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`; };


// Estructura de un Comprobante Fiscal Electrónico (e-CF) de la DGII, formato 1.0.
// Sin firma digital ni envío: en producción el emisor lo firma con su certificado y lo envía a la DGII.
export function buildEcfXml(inv: Invoice, org: Org) {
  const EMISOR = { rnc: org.rnc, nombre: esc(org.name.toUpperCase()), direccion: esc(org.address) };
  const t = invoiceTotals(inv);
  const items = inv.lines.map((l, i) => `    <Item>
      <NumeroLinea>${i + 1}</NumeroLinea>
      <IndicadorFacturacion>1</IndicadorFacturacion>
      <NombreItem>${esc(l.description)}</NombreItem>
      <IndicadorBienoServicio>1</IndicadorBienoServicio>
      <CantidadItem>${m(l.qty)}</CantidadItem>
      <PrecioUnitarioItem>${m(l.price)}</PrecioUnitarioItem>
      <MontoItem>${m(l.qty * l.price)}</MontoItem>
    </Item>`).join('\n');
  const comprador = inv.ecfType === '31' || inv.rnc
    ? `    <Comprador>
      <RNCComprador>${esc(inv.rnc)}</RNCComprador>
      <RazonSocialComprador>${esc(inv.customer.toUpperCase())}</RazonSocialComprador>
    </Comprador>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- e-CF sin firma digital: debe firmarse con el certificado del emisor antes de enviarlo a la DGII -->
<ECF>
  <Encabezado>
    <Version>1.0</Version>
    <IdDoc>
      <TipoeCF>${inv.ecfType}</TipoeCF>
      <eNCF>${inv.folio}</eNCF>
      <FechaVencimientoSecuencia>31-12-${new Date(inv.date).getFullYear() + 1}</FechaVencimientoSecuencia>
      <IndicadorMontoGravado>0</IndicadorMontoGravado>
      <TipoIngresos>01</TipoIngresos>
      <TipoPago>${inv.payment === 'contado' ? 1 : 2}</TipoPago>
    </IdDoc>
    <Emisor>
      <RNCEmisor>${EMISOR.rnc}</RNCEmisor>
      <RazonSocialEmisor>${EMISOR.nombre}</RazonSocialEmisor>
      <DireccionEmisor>${EMISOR.direccion}</DireccionEmisor>
      <FechaEmision>${ddmmyyyy(inv.date)}</FechaEmision>
    </Emisor>
${comprador}
    <Totales>
      <MontoGravadoTotal>${m(t.sub)}</MontoGravadoTotal>
      <MontoGravadoI1>${m(t.sub)}</MontoGravadoI1>
      <ITBIS1>${Math.round(org.itbisRate * 100)}</ITBIS1>
      <TotalITBIS>${m(t.itbis)}</TotalITBIS>
      <TotalITBIS1>${m(t.itbis)}</TotalITBIS1>
      <MontoTotal>${m(t.total)}</MontoTotal>
    </Totales>
  </Encabezado>
  <DetallesItems>
${items}
  </DetallesItems>
  <FechaHoraFirma></FechaHoraFirma>
</ECF>`.replace(/\n\n/g, '\n');
}
