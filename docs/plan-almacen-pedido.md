# Almacén del pedido (despacho desde varios almacenes) — plan

Estado: **fases 1-5 implementadas 2026-12-01** (`almacen_pedido.sql` + front); falta aplicar y el recorrido. Origen: un cliente abre un almacén externo en otra ciudad
desde el que se atenderá a ciertos clientes.

## Decisión

El almacén se decide **en el pedido**, no al facturar (como Odoo y SAP): disponibilidad, alistado, despacho y
factura dependen de él. Lo propone un default y la oficina lo puede cambiar mientras el pedido no esté alistado.

**Default** (en este orden): almacén de la **dirección de entrega** → almacén del **cliente** → almacén
predeterminado de la empresa (`almacenes.es_default`). Por dirección porque una cadena puede tener sucursales
en las dos ciudades.

Respuestas del cliente que acotan el diseño:
- Cada cliente tiene su almacén asignado, pero puede cambiarse caso a caso.
- El externo se abastece con **transferencias** desde Producto Terminado.
- El almacén externo **no usa soma ops**: la oficina toma, alista, factura y despacha todo. Sin permisos por
  almacén.
- Mismos precios en las dos ciudades.

## Hoy

- Ni `pedidos` ni `ventas` guardan almacén. Facturar (`Pedidos.jsx` ~822, `Ventas.jsx` ~525 y ~1198)
  descuenta SIEMPRE de `almacenPredeterminado()`.
- NuevoPedido muestra el semáforo con `productos_terminados.stock_actual` = suma de TODOS los almacenes: con
  el externo cargado, ofrecería en una ciudad lo que está en la otra.
- `anular_nota_no_despachada` devuelve al almacén de los movimientos: no cambia.
- La SDR (devolución) ya elige almacén de destino en Despacho: solo falta proponer el de la nota.

## Fases

### 1. Base de datos
- `pedidos.almacen_id`, `ventas.almacen_id` (FK `almacenes`), `clientes.almacen_id`,
  `direcciones_entrega.almacen_id` (NULL = hereda).
- Trigger BEFORE INSERT en `pedidos` y `ventas`: si llega NULL, lo llena con el default de arriba. Así las
  versiones viejas de la app en caché y la cola offline de NuevoPedido quedan bien sin tocarlas.
- Candados: el almacén es de la misma empresa y activo; en `pedidos` no se cambia desde `alistado` en adelante.
- Backfill: pedidos y notas existentes = almacén predeterminado (es lo que realmente pasó).
- `v_export_ventas` / `v_export_pedidos`: columna `almacen` (+ catálogo del exportador) y dimensión
  `almacen` en el Asistente IA.

### 2. Maestros
- Clientes: campo "Almacén que lo atiende" (vacío = predeterminado) y, en cada dirección de entrega, uno
  opcional que lo reemplaza.
- Asignación inicial: el cliente pasa la lista de clientes/sucursales del externo; carga por SQL o en
  pantalla.

### 3. Toma de pedidos (NuevoPedido y Pedidos → nuevo)
- Se muestra "Sale de: <almacén>" prellenado al elegir cliente y dirección; cambiable con un selector.
- Semáforo y avisos de stock con el stock de ESE almacén (`stock_ubicacion`), también en la caché offline.
- Un pedido sale de un solo almacén; si se necesita de los dos, se hacen dos pedidos.

### 4. Alistado, facturación y despacho
- Pedidos → facturar y Ventas → facturar pedido: `verificarStock` y `moverStockLote` con el almacén del
  pedido; la nota hereda `almacen_id`.
- Venta directa (Ventas → nueva venta): selector de almacén, default el predeterminado.
- Pedidos, Ventas y Despacho: columna y campo "Almacén" en la barra de búsqueda (filtrar "por alistar del
  externo"). Cambiar el almacén de un pedido pendiente/aprobado desde su detalle.

### 5. Devoluciones y reportes
- SDR: almacén de destino propuesto = el de la nota (sigue editable).
- Dashboard Comercial: filtro por almacén. Inventario ya muestra stock por almacén.

## Transferencias

Sin código: Inventario → Transferencia inmediata (Producto Terminado → Almacén Externo). Decisión del
cliente (2026-12-01): sin almacén "En tránsito".

## Decisiones al implementar (2026-12-01)

- Sin la lista de clientes del externo por ahora: todos salen del predeterminado y se cambia en el pedido.
- No se imprime "Despacha desde" en la nota.
- NuevoPedido manda `almacen_id` solo si el vendedor lo cambió a mano; si no, lo pone la base con datos
  frescos (el cliente en caché puede no traer su almacén).
- La nota no cambia de almacén una vez creada (trigger): su stock ya salió de ahí.
- Listas: "Sale de: X" bajo el cliente solo cuando NO es el predeterminado; filtro/agrupación "Almacén" en
  Pedidos y Ventas (barra) y en Despacho (combo). El detalle del pedido permite cambiarlo en pendiente/aprobado.
- Exportador: columna `almacen` en ventas y pedidos (documento y detalle). Asistente IA: dimensión
  `almacen` en `asistente_ia_almacen.sql`.
- Tras publicar: subir `app_version_minima`, porque una pestaña con la versión anterior facturaría desde el
  predeterminado aunque el pedido diga otro almacén.

## Fuera de alcance

- Costo por almacén (el flete de la transferencia no se suma al costo; `costo_promedio` es por producto).
- Reserva de stock por pedidos aprobados (pendiente también para el agente de WhatsApp: el "disponible" se
  calculará por almacén cuando se haga).
- Usuarios o permisos del almacén externo.

## Recorrido de prueba
Asignar un cliente al externo, transferir stock, tomar un pedido en NuevoPedido (ver semáforo del externo),
cambiarlo a PT y devolverlo, alistar, facturar y ver el movimiento salir del externo; anular la nota y ver el
reingreso al externo; SDR con destino propuesto; venta directa desde el externo; exportador con la columna.
