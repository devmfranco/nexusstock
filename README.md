# NexusStock

Inventario multi-almacén, pronóstico de demanda y facturación e-CF para empresas en República Dominicana. Hecho por **Alethia Solutions**.

## Qué hace

- **Cuentas y empresas**: registro con correo y contraseña, recuperación de contraseña, datos de la empresa (razón social, RNC, dirección) y equipo con roles (administrador, ventas, almacén).
- **Inventario**: productos, existencias por almacén, entradas, salidas, traspasos y ajustes, con bitácora de movimientos. El servidor impide existencias negativas.
- **Pronóstico y reposición**: pronóstico semanal (suavizado exponencial doble de Holt) con las ventas reales de la empresa, punto de reorden con inventario de seguridad al 95 % y pedido sugerido. Se puede importar el historial de ventas en CSV.
- **Órdenes de compra**: folios OC consecutivos por empresa; al recibir, suman existencias.
- **Facturación e-CF**: comprobantes tipo 31 (crédito fiscal) y 32 (consumo) con secuencia eNCF por empresa, validación de RNC o cédula, ITBIS calculado en el servidor, descuento de existencias y anulación. Genera la representación impresa y el XML.

> **Pendiente para validez fiscal:** firmar el XML con el certificado digital de la empresa y enviarlo a la DGII (requiere certificación del emisor ante la DGII).

## Arquitectura

- Frontend: React 19 + TypeScript + Vite, publicado en Vercel.
- Backend: Supabase (PostgreSQL + Auth). Cada empresa ve solo sus datos por **Row Level Security**; todas las escrituras pasan por funciones SQL (`supabase/migrations`) que validan el rol y mantienen el inventario consistente en una sola transacción.

## Puesta en marcha

1. Crea un proyecto en [supabase.com](https://supabase.com).
2. En **SQL Editor**, ejecuta en orden los archivos de `supabase/migrations/` (o usa `supabase db push` con la CLI).
3. En **Authentication › URL Configuration**, pon la URL de producción (p. ej. `https://nexusstock.vercel.app`) como *Site URL* para que funcionen los correos de confirmación y de cambio de contraseña.
4. Copia `.env.example` a `.env` y completa `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY` (Supabase › Settings › API).
5. En Vercel, importa este repositorio y agrega las mismas dos variables en **Settings › Environment Variables**.

## Desarrollo

```bash
npm install
npm run dev      # http://localhost:5173
npm run build
```

### Pruebas de la base de datos

`supabase/tests/run.sh` crea una base vacía en un PostgreSQL local, aplica las migraciones y prueba la seguridad entre empresas, los roles y la lógica de inventario y facturación:

```bash
PGHOST=localhost PGUSER=postgres bash supabase/tests/run.sh
```
