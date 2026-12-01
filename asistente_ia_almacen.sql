-- Asistente IA: dimensión "almacen" (de qué almacén salió la venta / sale el pedido) — 2026-12-01
-- docs/plan-almacen-pedido.md. Requiere almacen_pedido.sql (columna "almacen" en v_export_ventas,
-- v_export_pedidos y sus vistas de detalle). La cartera (v_export_cartera_cxc) no la trae: no aplica.
--
-- Igual que asistente_ia_sucursal.sql: reemplazos puntuales sobre la definición VIGENTE de cada función,
-- cada uno verifica cuántas veces calza; si no, aborta sin tocar nada.

CREATE OR REPLACE FUNCTION pg_temp._reemplazar(p_def text, p_viejo text, p_nuevo text, p_veces int)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE n int := (length(p_def) - length(replace(p_def, p_viejo, ''))) / length(p_viejo);
BEGIN
    IF n <> p_veces THEN
        RAISE EXCEPTION 'Reemplazo no calza (% de % veces): %', n, p_veces, p_viejo;
    END IF;
    RETURN replace(p_def, p_viejo, p_nuevo);
END $f$;

DO $mig$
DECLARE v_def text;
BEGIN
    -- 1) Expresión SQL de la dimensión
    v_def := pg_get_functiondef('public._asistente_dim_sql(text)'::regprocedure);
    IF position('almacen' in v_def) > 0 THEN RAISE EXCEPTION '_asistente_dim_sql ya tiene almacen'; END IF;
    v_def := pg_temp._reemplazar(v_def,
        $r$when 'sucursal' then $x$coalesce(sucursal, '(sin dirección de entrega)')$x$$r$,
        $r$when 'sucursal' then $x$coalesce(sucursal, '(sin dirección de entrega)')$x$
        when 'almacen' then $x$coalesce(almacen, '(sin almacén)')$x$$r$, 1);
    EXECUTE v_def;

    -- 2) asistente_analisis: columna y dimensión válida en ventas y pedidos (no en cartera)
    v_def := pg_get_functiondef('public.asistente_analisis(uuid,text,text[],text[],jsonb,jsonb,date,date,text,integer)'::regprocedure);
    IF position('almacen' in v_def) > 0 THEN RAISE EXCEPTION 'asistente_analisis ya tiene almacen'; END IF;
    v_def := pg_temp._reemplazar(v_def, 'direccion_entrega_nombre as sucursal, sku,',
                                 'direccion_entrega_nombre as sucursal, almacen, sku,', 2);
    v_def := pg_temp._reemplazar(v_def, $r$'ciudad', 'sucursal', 'producto'$r$,
                                 $r$'ciudad', 'sucursal', 'almacen', 'producto'$r$, 2);
    EXECUTE v_def;

    -- 3) asistente_ventas_resumen: agrupar por almacén
    v_def := pg_get_functiondef('public.asistente_ventas_resumen(uuid,date,date,text,uuid,uuid,uuid,text,text,text,boolean,integer)'::regprocedure);
    IF position('almacen' in v_def) > 0 THEN RAISE EXCEPTION 'asistente_ventas_resumen ya tiene almacen'; END IF;
    v_def := pg_temp._reemplazar(v_def, $r$'ciudad', 'sucursal', 'producto'$r$,
                                 $r$'ciudad', 'sucursal', 'almacen', 'producto'$r$, 1);
    v_def := pg_temp._reemplazar(v_def,
        $r$when 'sucursal' then coalesce(v.direccion_entrega_nombre, '(sin dirección de entrega)')$r$,
        $r$when 'sucursal' then coalesce(v.direccion_entrega_nombre, '(sin dirección de entrega)')
               when 'almacen' then coalesce(v.almacen, '(sin almacén)')$r$, 1);
    EXECUTE v_def;
END $mig$;
