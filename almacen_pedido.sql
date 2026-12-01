-- Almacén del pedido y de la nota — docs/plan-almacen-pedido.md (2026-12-01)
-- El almacén se decide en el pedido (default: dirección de entrega → cliente → predeterminado de la
-- empresa), la nota lo hereda y la facturación descuenta de él. NULL en cliente/dirección = hereda.

-- 1) Columnas
ALTER TABLE public.pedidos             ADD COLUMN IF NOT EXISTS almacen_id uuid REFERENCES public.almacenes(id);
ALTER TABLE public.ventas              ADD COLUMN IF NOT EXISTS almacen_id uuid REFERENCES public.almacenes(id);
ALTER TABLE public.clientes            ADD COLUMN IF NOT EXISTS almacen_id uuid REFERENCES public.almacenes(id);
ALTER TABLE public.direcciones_entrega ADD COLUMN IF NOT EXISTS almacen_id uuid REFERENCES public.almacenes(id);
CREATE INDEX IF NOT EXISTS pedidos_almacen_idx ON public.pedidos (almacen_id);
CREATE INDEX IF NOT EXISTS ventas_almacen_idx  ON public.ventas (almacen_id);

-- 2) Almacén sugerido (misma regla que src/lib/inventario.js → almacenSugerido)
CREATE OR REPLACE FUNCTION public.almacen_sugerido(p_empresa uuid, p_cliente uuid, p_direccion uuid)
RETURNS uuid LANGUAGE sql STABLE SET search_path TO 'public' AS $$
    SELECT COALESCE(
        (SELECT d.almacen_id FROM direcciones_entrega d JOIN almacenes a ON a.id = d.almacen_id AND a.activo
          WHERE d.id = p_direccion AND d.empresa_id = p_empresa),
        (SELECT c.almacen_id FROM clientes c JOIN almacenes a ON a.id = c.almacen_id AND a.activo
          WHERE c.id = p_cliente AND c.empresa_id = p_empresa),
        (SELECT a.id FROM almacenes a WHERE a.empresa_id = p_empresa AND a.es_default AND a.activo
          ORDER BY a.created_at LIMIT 1))
$$;
GRANT EXECUTE ON FUNCTION public.almacen_sugerido(uuid, uuid, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public._almacen_valido(p_almacen uuid, p_empresa uuid)
RETURNS void LANGUAGE plpgsql STABLE SET search_path TO 'public' AS $$
BEGIN
    IF p_almacen IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM almacenes WHERE id = p_almacen AND empresa_id = p_empresa AND activo) THEN
        RAISE EXCEPTION 'El almacén elegido no existe o está inactivo';
    END IF;
END $$;

-- 3) Pedidos: se llena solo si no viene (app vieja en caché, cola offline) y no cambia desde alistado
CREATE OR REPLACE FUNCTION public._pedidos_almacen()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.almacen_id IS NULL THEN
            NEW.almacen_id := almacen_sugerido(NEW.empresa_id, NEW.cliente_id, NEW.direccion_entrega_id);
        END IF;
        PERFORM _almacen_valido(NEW.almacen_id, NEW.empresa_id);
    ELSIF NEW.almacen_id IS DISTINCT FROM OLD.almacen_id THEN
        IF OLD.almacen_id IS NOT NULL AND OLD.estado IN ('alistado', 'facturado', 'despachado') THEN
            RAISE EXCEPTION 'El pedido % ya está %: no se puede cambiar el almacén', NEW.numero_pedido, OLD.estado;
        END IF;
        PERFORM _almacen_valido(NEW.almacen_id, NEW.empresa_id);
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS pedidos_almacen ON public.pedidos;
CREATE TRIGGER pedidos_almacen BEFORE INSERT OR UPDATE OF almacen_id ON public.pedidos
    FOR EACH ROW EXECUTE FUNCTION public._pedidos_almacen();

-- 4) Notas: heredan el del pedido; una nota no cambia de almacén (su stock ya salió de ahí)
CREATE OR REPLACE FUNCTION public._ventas_almacen()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.almacen_id IS NULL AND NEW.pedido_id IS NOT NULL THEN
            SELECT almacen_id INTO NEW.almacen_id FROM pedidos WHERE id = NEW.pedido_id;
        END IF;
        IF NEW.almacen_id IS NULL THEN
            NEW.almacen_id := almacen_sugerido(NEW.empresa_id, NEW.cliente_id, NEW.direccion_entrega_id);
        END IF;
        PERFORM _almacen_valido(NEW.almacen_id, NEW.empresa_id);
    ELSIF NEW.almacen_id IS DISTINCT FROM OLD.almacen_id THEN
        IF OLD.almacen_id IS NOT NULL THEN
            RAISE EXCEPTION 'La nota % ya descontó inventario de su almacén: no se puede cambiar', NEW.numero_factura;
        END IF;
        PERFORM _almacen_valido(NEW.almacen_id, NEW.empresa_id);
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS ventas_almacen ON public.ventas;
CREATE TRIGGER ventas_almacen BEFORE INSERT OR UPDATE OF almacen_id ON public.ventas
    FOR EACH ROW EXECUTE FUNCTION public._ventas_almacen();

-- 5) Histórico: hasta hoy todo salió del almacén predeterminado
UPDATE public.pedidos p SET almacen_id = a.id
  FROM public.almacenes a
 WHERE p.almacen_id IS NULL AND a.empresa_id = p.empresa_id AND a.es_default;
UPDATE public.ventas v SET almacen_id = a.id
  FROM public.almacenes a
 WHERE v.almacen_id IS NULL AND a.empresa_id = v.empresa_id AND a.es_default;

-- 6) Exportador: columna "almacen" al final de v_export_ventas y v_export_pedidos
DO $mig$
DECLARE v_def text; v_pos int;
BEGIN
    v_def := pg_get_viewdef('public.v_export_ventas'::regclass);
    IF position('almacen' in v_def) > 0 THEN RAISE EXCEPTION 'v_export_ventas ya tiene almacen'; END IF;
    v_pos := position(E'\n   FROM ' in v_def);
    IF v_pos = 0 THEN RAISE EXCEPTION 'No se encontró el FROM de v_export_ventas'; END IF;
    v_def := overlay(v_def placing E',\n    (SELECT al.nombre FROM almacenes al WHERE al.id = v.almacen_id) AS almacen' from v_pos for 0);
    EXECUTE 'CREATE OR REPLACE VIEW public.v_export_ventas WITH (security_invoker = on) AS ' || v_def;

    v_def := pg_get_viewdef('public.v_export_pedidos'::regclass);
    IF position('almacen' in v_def) > 0 THEN RAISE EXCEPTION 'v_export_pedidos ya tiene almacen'; END IF;
    v_pos := position(E'\n   FROM ' in v_def);
    IF v_pos = 0 THEN RAISE EXCEPTION 'No se encontró el FROM de v_export_pedidos'; END IF;
    v_def := overlay(v_def placing E',\n    (SELECT al.nombre FROM almacenes al WHERE al.id = pe.almacen_id) AS almacen' from v_pos for 0);
    EXECUTE 'CREATE OR REPLACE VIEW public.v_export_pedidos WITH (security_invoker = on) AS ' || v_def;

    -- Las vistas de detalle por producto listan las columnas del documento (d.*) una a una
    v_def := pg_get_viewdef('public.v_export_ventas_detalle'::regclass);
    v_pos := position(E'\n   FROM ' in v_def);
    IF v_pos = 0 THEN RAISE EXCEPTION 'No se encontró el FROM de v_export_ventas_detalle'; END IF;
    v_def := overlay(v_def placing E',\n    d.almacen' from v_pos for 0);
    EXECUTE 'CREATE OR REPLACE VIEW public.v_export_ventas_detalle WITH (security_invoker = on) AS ' || v_def;

    v_def := pg_get_viewdef('public.v_export_pedidos_detalle'::regclass);
    v_pos := position(E'\n   FROM ' in v_def);
    IF v_pos = 0 THEN RAISE EXCEPTION 'No se encontró el FROM de v_export_pedidos_detalle'; END IF;
    v_def := overlay(v_def placing E',\n    d.almacen' from v_pos for 0);
    EXECUTE 'CREATE OR REPLACE VIEW public.v_export_pedidos_detalle WITH (security_invoker = on) AS ' || v_def;
END $mig$;
