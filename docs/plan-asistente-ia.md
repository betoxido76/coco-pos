# Plan — Asistente de IA (fase 1: base de consumo + prototipo de solo lectura)

Propuesto 2026-10-26. **Aprobado 2026-11-10** tras la llamada con Meraki: Meraki aprobó el piloto.
SQL: `asistente_ia_fase1.sql` (consumo), `asistente_ia_fase2.sql` (herramientas). Edge Function
`asistente` + adaptador `supabase/functions/_shared/ia.ts`. Pantalla `/asistente` (`src/pages/Asistente.jsx`).

## Objetivo

Un lugar en MiPOS donde el usuario pregunte en lenguaje natural sobre su operación
("¿quién me debe más de 30 días?", "¿cómo van las ventas de helados contra el mes
pasado?") y una IA responda con cifras **sacadas del sistema**, no inventadas.

La fase 1 deja lista la **base para cobrarlo**: todo uso de IA queda registrado por
empresa con su costo, con límite de gasto por empresa y un panel de consumo en
Super Admin. El prototipo del asistente lo usa solo el superadmin, con datos de
Meraki, para medir calidad y costo real antes de ofrecerlo a clientes.

## Cómo funciona

```
Pantalla /asistente ──pregunta──▶ Edge Function `asistente`
                                   │ 1. ¿usuario válido? ¿empresa con IA activa y bajo su límite?
                                   │ 2. arma las herramientas que el usuario puede usar (sus módulos)
                                   │ 3. bucle: modelo ⇄ herramientas (RPC de solo lectura en Postgres)
                                   │ 4. registra tokens y costo en ia_consumo
                ◀──respuesta + "consultó: …"──┘
```

- **La IA nunca toca la base directamente.** Recibe una lista de herramientas
  (tool use) y decide cuáles llamar; cada herramienta es una RPC de Postgres de
  **solo lectura** que devuelve datos ya agregados y acotados.
- **Las RPC corren con la sesión del usuario** (`SECURITY INVOKER`): el RLS sigue
  aplicando. Además reciben `empresa_id` explícito y filtran por él, porque el
  superadmin ve todas las empresas por RLS y no debe mezclarlas: la función usa la
  empresa del usuario o, para el superadmin, la empresa activa del selector.
- **Solo se ofrecen las herramientas de los módulos que el usuario tiene**
  (`usuario_modulos`): quien no tiene CxP no puede preguntar por proveedores.
- **Todas las llamadas a IA pasan por Edge Functions.** La clave vive en los
  secretos de Supabase y ninguna llamada escapa del registro de consumo.

## Decisiones propuestas

| Tema | Propuesta |
|---|---|
| Proveedor | OpenRouter (ya activo, devuelve el costo exacto de cada llamada), detrás de un adaptador pequeño para poder pasar a la API directa de Anthropic sin tocar el resto |
| Modelo | Configurable por empresa. Arranque: **Claude Sonnet 5.5** para el asistente (buen uso de herramientas a costo medio); medir **Haiku 5.5** con las mismas preguntas y quedarse con el más barato que acierte. Opus solo si los análisis lo piden |
| Alcance de datos (fase 1) | Ventas, CxC, pedidos, cobros, inventario (stock), CxP y gastos. Producción queda para después |
| Escritura | **Ninguna.** El asistente no crea, edita ni anula nada en la fase 1 |
| Usuarios (fase 1) | Superadmin (empresa activa del selector) **y el piloto de Meraki**: 1–2 usuarios con el módulo `asistente` (lo asigna el superadmin). Resto de clientes, en la fase 2 |
| Cifras | Regla del sistema: todo número sale de una herramienta y la respuesta dice de dónde y de qué período ("CxC al 26/10"). Si no hay herramienta para algo, lo dice en vez de suponer |
| Datos como datos | Nombres, notas y descripciones que devuelven las herramientas son datos, nunca instrucciones (el sistema lo indica; como todo es lectura, el daño posible es bajo) |
| Topes por pregunta | Máx. 8 vueltas de herramientas y salida acotada; cada herramienta devuelve máx. 200 filas y avisa si recortó |
| Límite por empresa | `empresas.ia_activa` + `ia_limite_mensual_usd`. Antes de cada llamada se suma el consumo del mes; al llegar al límite, el asistente responde que se agotó el cupo |
| Conversaciones | Se guardan en el servidor (para preguntas de seguimiento y para auditar qué se respondió) |
| Fechas | Zona Caracas, como el resto del sistema (`ymdCaracas`) |
| Respuestas | Markdown con tablas; se agrega `react-markdown` + `remark-gfm` solo en esta pantalla (carga diferida) |

## Base de datos

**Tablas nuevas** (con RLS **y `GRANT` explícito**, CLAUDE.md §15):

- `ia_consumo` — una fila por llamada a un modelo: `empresa_id`, `usuario_id`,
  `funcion` (`asistente` | `lectura_vin` | …), `proveedor`, `modelo`,
  `tokens_entrada`, `tokens_salida`, `costo_usd`, `conversacion_id` (nullable),
  `created_at`. La escribe solo la Edge Function (service role); lectura:
  superadmin todo, y en la fase 2 el admin de cada empresa lo suyo.
- `ia_conversaciones` — `empresa_id`, `usuario_id`, `titulo`, `created_at`.
- `ia_mensajes` — `conversacion_id`, `rol`, `contenido` (texto), `herramientas`
  (jsonb: qué consultó y con qué filtros), `created_at`.
- `empresas`: `ia_activa boolean default false`, `ia_limite_mensual_usd numeric`,
  `ia_modelo text`.

**RPC de solo lectura** (prefijo `asistente_`, `SECURITY INVOKER`, `empresa_id`
obligatorio, sobre las vistas `v_export_*` del exportador cuando existan):

| Herramienta | Responde | Fuente | Módulo |
|---|---|---|---|
| `buscar` | Resolver un nombre a cliente/producto/proveedor (búsqueda sin acentos) | maestros | cualquiera |
| `ventas_resumen` | Totales por día/semana/mes/cliente/producto/vendedor/categoría, con filtros | `v_export_ventas`, `_lineas` | ventas |
| `cartera_cxc` | Saldos por cliente, vencido vs. por vencer, antigüedad | `v_export_cartera_cxc` | cxc |
| `cobros_resumen` | Cobrado por período, cliente, método | `v_export_cobros` | cxc |
| `pedidos_resumen` | Pedidos por estado, cliente, fecha programada | `v_export_pedidos` | pedidos |
| `stock` | Existencias por producto/almacén, bajo mínimo | productos + `stock_ubicacion` | inventario |
| `cartera_cxp` | Lo que se debe a proveedores y vencimientos | `v_export_cartera_cxp` | cxp |
| `gastos_resumen` | Gastos por período y tipo | `v_export_gastos` | gastos |

Cada RPC se prueba con BEGIN/ROLLBACK y contra las cifras de las pantallas
(CxC, Dashboard), igual que el exportador.

## Costo estimado por pregunta

Una pregunta típica: instrucciones + definición de herramientas (~4.000 tokens,
cacheables) y 2–3 vueltas de herramientas → ~10–15 mil tokens de entrada y
~1.000 de salida.

| Modelo | Costo aproximado por pregunta |
|---|---|
| Haiku 5.5 | ~0,2 centavos |
| Sonnet 5.5 | ~4 centavos |
| Opus 5.5 | ~8 centavos |

Son estimados: el costo real lo da `ia_consumo` durante el prototipo y con él se
fija el precio del módulo.

## Pantallas

- **Asistente** (`/asistente`, por ahora solo superadmin en el menú): chat,
  preguntas sugeridas, botón "Nueva conversación", lista de conversaciones. Bajo
  cada respuesta, "Consultó: Ventas 01/10–26/10 · CxC al 26/10". El costo de cada
  respuesta se muestra solo al superadmin.
- **Super Admin → Consumo IA**: por empresa y mes, número de consultas, tokens,
  costo en USD y límite. En la fase 2 se suman el precio cobrado y el margen.

## Fases (dentro de la fase 1)

1. **Base de consumo** — `ia_consumo`, columnas de IA en `empresas`; `leer-vin`
   pasa a registrar su consumo y a respetar el límite. Panel de consumo en Super Admin.
2. **RPC de herramientas** — las 8 de la tabla, probadas contra las cifras de las pantallas.
3. **Edge Function `asistente`** — adaptador del proveedor, bucle de herramientas,
   permisos por módulo, topes, conversaciones y registro de consumo.
4. **Pantalla del asistente** — chat con markdown, "consultó", conversaciones.
5. **Evaluación** — 20 preguntas reales de Meraki con su respuesta correcta sacada
   de las pantallas; correrlas con Haiku y Sonnet, medir aciertos y costo, y elegir modelo.

Commit + push al cerrar cada fase.

## Hoja de ruta después de la fase 1

| Fase | Contenido |
|---|---|
| 2 | Acceso de clientes, precio por plan, bolsa prepagada, margen en el panel de consumo |
| 3 | **Análisis profundo** (ver abajo) |
| 4 | Documentos: subir PDF/Excel y consultarlos |
| 5 | Acciones con confirmación, p. ej. crear un pedido |

Respuesta en streaming, gráficos y análisis con ejecución de código requieren la
API directa de Anthropic; se evalúan al llegar a la fase 3.

### Caso de referencia: rentabilidad por cliente (2026-10-26)

Prueba hecha a mano, simulando al agente: "¿qué clientes son más rentables
considerando lo que cuesta servirlos?", tres meses de un cliente real. Necesitó
~20 consultas sobre ventas, líneas, costo de mercancía, NC (devoluciones y
acuerdos comerciales), cambios mano a mano (`cambio_items`), gastos de logística
de un cliente, lista de precios principal y cobros, más el costeo por receta para
validar los costos. Mostró que el cliente de mayor volumen tiene un costo de
servir muchas veces mayor que el resto. Las cifras quedaron en la conversación,
no en el repositorio (son datos del cliente).

Lo que la fase 1 **no** puede hacer de ese análisis, y define la fase 3:

| Hizo falta | Por qué la fase 1 no alcanza |
|---|---|
| Cruzar ventas, costo, NC, cambios, gastos y listas | Cada herramienta mira un solo tema |
| Atribuir gastos de logística a un cliente | Se dedujo leyendo descripciones de texto libre |
| Saber qué NC estaban por revisar y qué gastos tenían monto incompleto | Contexto de sesiones anteriores, no está en los datos |
| Recalcular el costo desde las recetas y detectar costos mal cargados | No hay herramienta de costeo |
| Consultas a la medida | La fase 1 prohíbe consultas libres a propósito |
| Señalar supuestos y pedir que se validen | Replicable con buenas instrucciones |

Costo estimado de un análisis así con un modelo de alto nivel: USD 0,50–2, no
los centavos de una pregunta simple.

### Fase 3 — Análisis profundo

Un segundo modo del asistente, vendible como plan superior:

- **Herramientas compuestas**: `rentabilidad_clientes` (venta, costo, descuento
  vs. lista, NC por tipo, cambios, gastos atribuidos, días de cobro),
  `costo_servir` (detalle por cliente) y `costeo_receta` (costo de materiales por
  unidad desde la receta, con los insumos fabricados resueltos por su propia receta).
- **Consulta libre de solo lectura**: SQL limitado a las vistas `v_export_*` y
  las de análisis, ejecutado con un rol de solo lectura, filtrado a una empresa,
  con tiempo máximo y tope de filas. La respuesta muestra las consultas usadas.
- **Modelo más capaz** que el de las preguntas rápidas.
- **Costo visible antes de ejecutar** ("este análisis costará ~USD 1, ¿continuar?")
  y descontado del cupo de la empresa.
- **Supuestos explícitos**: toda respuesta de análisis cierra con los supuestos
  usados y qué dato los resolvería.

### Ajustes de datos (vía paralela, sirven aunque no exista el agente)

El análisis no debe depender de adivinar. Tres cambios al sistema:

1. **Gasto atribuido a un cliente** — `gastos.cliente_id` opcional (Gastos y CxP):
   la logística de un cliente queda atribuida al registrarla, no deducida de la
   descripción. Los gastos viejos se pueden migrar.
2. **Costeo por receta** — función del sistema que calcula el costo de materiales
   de cada PT y de cada MP fabricada desde sus recetas (resolviendo intermedios).
   Sirve para proponer `costo_promedio` y para corregir la valoración de
   inventario: en la prueba aparecieron MP fabricadas con el costo del lote
   cargado como costo unitario (o casi en cero). El costo completo requiere además
   nómina de planta y gastos de planta por mes.
3. **Notas de contexto por empresa** — texto que el agente lee antes de responder
   (p. ej. "el operador logístico X factura la centralización del cliente Y",
   "el cliente Y cobra acuerdos comerciales por NC"), editable por el admin de la
   empresa y por el superadmin.

### Lo que el agente nunca hace

Corregir datos en producción, publicar código, cambiar configuraciones ni tocar
permisos. Eso sigue siendo trabajo del superadmin con herramientas de desarrollo,
no de los usuarios de las empresas.

## Decidido al aprobar (2026-11-10)

1. Piloto con 1–2 usuarios de Meraki (módulo `asistente`), gratis para ellos (propuesta comercial).
2. Límite del piloto: USD 10/mes (`empresas.ia_limite_mensual_usd`), ajustable en Super Admin → empresa → IA.
3. Producción queda para después.
4. Modelo del piloto: Sonnet 5.5; la evaluación (subfase 5) decide si Haiku alcanza.

## Cómo quedó construido

- **Acceso**: módulo `asistente` en `modulos` (menú "Asistente IA"). La empresa necesita
  `ia_activa` y cupo; el superadmin no tiene límite (su uso se registra igual, a nombre de la empresa).
- **Herramientas**: `buscar` siempre; el resto según `usuario_modulos` (ventas, cxc → cartera y
  cobros, pedidos, inventario → stock, cxp, gastos). Funciones `asistente_*` SECURITY INVOKER que
  validan la empresa con `_asistente_empresa` y crean tablas temporales (por eso son VOLATILE: se
  llaman por POST).
- **Cartera CxC del asistente**: saldo de `v_export_cartera_cxc`, antes de las retenciones por
  registrar (la pantalla las descuenta): puede diferir un poco del KPI "Total pendiente".
- **Sin margen ni costo** en la fase 1: los costos de las MP fabricadas de Meraki están mal cargados.
- **Bucle**: máx. 8 vueltas; en la última se fuerza la respuesta (`tool_choice: none`). Resultado de
  una herramienta máx. 60.000 caracteres. Se reenvían los últimos 10 mensajes de la conversación.
- **Caché**: instrucciones + herramientas con `cache_control` (OpenRouter lo pasa a Anthropic).
- **Consumo**: una fila de `ia_consumo` por llamada al modelo; `leer-vin` también registra (a
  nombre de la empresa del superadmin).

### Paquete 2 de consultas y límite por usuario (2026-11-15, `asistente_ia_fase3.sql`)

- **Nuevas**: `notas_credito` (cxc; NC con y sin crédito por cliente, canal, motivo, tipo o mes, % sobre
  las ventas del mismo período y filtros, diferencial cambiario aparte), `clientes` (ventas; ficha,
  crédito disponible, última compra / inactivos, días de pago 12 m), `dias_pago` (cxc; mismo cálculo que
  el tag de CxC sobre `v_cxc_dias_pago`), `compras_resumen` (compras; precio promedio por insumo),
  `pagos_proveedor` (cxp; dinero a recepciones, anticipos y gastos), `movimientos` (inventario) y `tasas`
  (todos).
- **Mejoras**: `ventas_resumen` filtra por categoría de cliente y de producto de cualquier nivel y lista
  las notas (`detalle`); `buscar` resuelve categorías y trae los precios vigentes por lista.
- **Límite por usuario**: `empresas.ia_preguntas_dia_usuario` (40 por defecto, Super Admin → IA) y 6
  preguntas por minuto fijo en la función. La pregunta se guarda al empezar, así cuenta aunque falle.
  El panel muestra preguntas de hoy y del mes y costo por usuario.
- **Sigue fuera**: bancos y flujo de caja, producción y mermas, márgenes, OC abiertas, anticipos/NC de
  proveedores como consulta propia, visitas comerciales.

### Consulta analítica flexible (2026-11-15, `asistente_ia_analisis.sql`)

- `asistente_analisis`: tabla dinámica sobre ventas, pedidos, cobros, compras, gastos o cartera; hasta 3
  dimensiones, medidas a elección, filtros de inclusión y exclusión. Dimensiones y medidas salen de listas
  cerradas (`_asistente_dim_sql`, `_asistente_med_sql`); el modelo nunca escribe SQL. Ventas, pedidos y
  compras se leen por línea (`v_export_*_detalle`).
- Cada fuente exige su módulo (`FUENTE_MODULO` en el index.ts: ventas, pedidos, cxc → cobros y cartera,
  compras, gastos); la herramienta solo ofrece las fuentes permitidas y el servidor lo vuelve a validar.
- Al validarla aparecieron 17 encabezados de Meraki del 2026-10-05 sin base imponible (14 NE, REC-000061,
  2 NC): se completaron desde sus líneas sin cambiar totales (`fix_encabezados_sin_base_20261005.sql`).

### Costos y márgenes de venta (2026-11-17)

- `asistente_analisis`, fuente ventas: medidas `costo`, `margen`, `margen_pct` y `costo_unitario` (costo de la
  línea de `v_export_ventas_detalle`). Solo admin/finanzas/superadmin: `_asistente_ve_costos()` en la base y,
  en el index.ts, la descripción de la herramienta y una regla del prompt según el rol.
- El costo es el costo promedio del producto al vender (`venta_items.costo_unitario`, guardado desde el
  2026-10-06); antes se estima con el costo promedio actual. El resultado trae
  `totales.base_con_costo_estimado` y el asistente lo advierte. Los servicios no tienen costo.
- Es costo de inventario, no costeo de receta: su calidad depende de los costos de MP y producción cargados.

### Sucursal / dirección de entrega (2026-11-26, `asistente_ia_sucursal.sql`)

- Pregunta de Meraki en la calibración: "¿principales sucursales de Gama entre julio y agosto?". Gama es un
  solo cliente con sus tiendas como direcciones de entrega; "ciudad" no las separa.
- Dimensión `sucursal` (= `direccion_entrega_nombre` de las vistas `v_export_*`) en `asistente_analisis`
  (ventas, pedidos y cartera) y en `ventas_resumen` (agrupar y detalle de notas). Sin dirección =
  "(sin dirección de entrega)". El prompt trata sucursal, tienda, punto de entrega y dirección de entrega
  como sinónimos.
- La migración reemplaza texto sobre la definición vigente de las funciones y verifica cada reemplazo.

### Almacén (2026-12-01, `asistente_ia_almacen.sql`)

Dimensión `almacen` (almacén del que salió la venta o sale el pedido, `docs/plan-almacen-pedido.md`) en
`asistente_analisis` (fuentes ventas y pedidos; la cartera no la trae) y en `asistente_ventas_resumen`
(agrupar). Mismo método que la sucursal: reemplazos verificados sobre la definición vigente.
