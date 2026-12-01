import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabaseClient'
import { conTodas } from '../lib/traerTodas'
import { useAuth } from '../contexts/AuthContext'
import { Check, X, FileText, ChevronRight, Clock, Search, Bell, Ban, Pencil, Trash2 } from 'lucide-react'
import { precioBaseItem, baseLinea, totalesDeItems, totalesGuardados, camposIvaLinea, IVA_PCT } from '../lib/iva'
import { prepararFacturaPedido, lineasFacturables, lineasParaInsert, camposTotalesVenta, cantidadPrimaria } from '../lib/facturacion'
import { sinSaldoQueCobrar } from '../lib/cobro'
import { almacenPredeterminado, almacenesVenta, verificarStock, moverStockLote } from '../lib/inventario'
import ModalFaltanteStock from '../components/ModalFaltanteStock'
import FiltroCombo from '../components/FiltroCombo'
import BarraBusqueda from '../components/BarraBusqueda'
import { useBusquedaLista, ControlGrupos, filasDeGrupos } from '../components/BusquedaLista'
import { filtrar, agrupar, ordenGruposPor, campoMes, campoDia } from '../lib/busqueda'
import AvisoDocumentoEntrega from '../components/AvisoDocumentoEntrega'
import AvisoExoneracion from '../components/AvisoExoneracion'
import { exoneracionVigente, aplicaIvaCliente } from '../lib/exoneracion'
import ModalAnularPedido from '../components/ModalAnularPedido'
import { useAltoBarra, ThOrden, BarraFija, estiloTarjetaTabla } from '../components/TablaOrdenable'

const fmt = (n) => `$${Number(n || 0).toFixed(2)}`

const ESTADOS = {
    pendiente:  { bg: '#fef9c3', color: '#854d0e', label: 'Pendiente' },
    aprobado:   { bg: '#dbeafe', color: '#1e40af', label: 'Aprobado' },
    alistado:   { bg: '#fff7ed', color: '#c2410c', label: 'Alistado' },
    rechazado:  { bg: '#fee2e2', color: '#991b1b', label: 'Rechazado' },
    facturado:  { bg: '#dcfce7', color: '#166534', label: 'Facturado' },
    despachado: { bg: '#d1fae5', color: '#065f46', label: 'Despachado' },
    anulado:    { bg: '#f3f4f6', color: '#6b7280', label: 'Anulado' },
}

function BadgeEstado({ estado }) {
    const e = ESTADOS[estado] || ESTADOS.pendiente
    return (
        <span style={{ backgroundColor: e.bg, color: e.color, padding: '2px 10px', borderRadius: '20px', fontSize: '12px', fontWeight: 500 }}>
            {e.label}
        </span>
    )
}

const inputStyle = {
    width: '100%', padding: '8px 12px', border: '1px solid #d1d5db',
    borderRadius: '8px', fontSize: '14px', color: '#374151',
    backgroundColor: '#fff', boxSizing: 'border-box',
}

// Mismas opciones que el cobro de contado en Ventas.jsx

// Encabezado de columna ordenable y fijo al hacer scroll (TablaOrdenable)
function SortableTh({ label, col, sortCol, sortDir, onSort, right, top }) {
    return (
        <ThOrden col={col} orden={{ col: sortCol, dir: sortDir }} onOrdenar={onSort} top={top}
            align={right ? 'right' : 'left'} style={{ padding: '10px 16px' }}>
            {label}
        </ThOrden>
    )
}

// ══════════════════════════════════════════════════════════════
// COMPONENTE PRINCIPAL
// ══════════════════════════════════════════════════════════════
export default function Pedidos() {
    const { perfil } = useAuth()
    // Barra de búsqueda (docs/plan-barra-busqueda.md); la pestaña de estado se guarda con los favoritos
    const blP = useBusquedaLista('pedidos', { pestanaPorDefecto: 'pendientes' })
    const tabActiva = blP.pestana
    const setTabActiva = blP.setPestana
    const [pedidos, setPedidos] = useState([])
    const [loading, setLoading] = useState(true)
    const [pedidoActual, setPedidoActual] = useState(null)
    const [modalAnulacion, setModalAnulacion] = useState(null)
    const [toasts, setToasts] = useState([])
    const [reloadKey, setReloadKey] = useState(0)
    const [conteos, setConteos] = useState({ pendiente: 0, aprobado: 0, alistado: 0, facturado: 0 })
    const [catNombres, setCatNombres] = useState({})   // categorias_clientes id → nombre
    const [fechaDesde, setFechaDesde] = useState('')
    const [fechaHasta, setFechaHasta] = useState('')
    const [filtroSku, setFiltroSku] = useState('')
    const [skuMatch, setSkuMatch] = useState(null) // Set de pedido_id que contienen el SKU/producto, o null si no hay filtro
    const [pagina, setPagina] = useState(0)
    const [pageSize, setPageSize] = useState(50)
    const [sortCol, setSortCol] = useState('fecha_pedido')
    const [sortDir, setSortDir] = useState('desc')
    const [barraRef, altoBarra] = useAltoBarra([pedidoActual])

    useEffect(() => { cargar(); cargarConteos() }, [tabActiva, reloadKey])

    useEffect(() => {
        if (!perfil?.empresa_id) return
        const channel = supabase
            .channel(`pedidos_backoffice_${perfil.empresa_id}`)
            .on('postgres_changes', {
                event: 'INSERT',
                schema: 'public',
                table: 'pedidos',
                filter: `empresa_id=eq.${perfil.empresa_id}`
            }, (payload) => {
                const nuevo = payload.new
                const id = Date.now()
                setToasts(prev => [...prev, { id, pedido: nuevo }])
                setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), 5000)
                setReloadKey(k => k + 1)
            })
            .subscribe()
        return () => supabase.removeChannel(channel)
    }, [perfil?.empresa_id])

    useEffect(() => {
        if (!perfil?.empresa_id) return
        supabase.from('categorias_clientes').select('id, nombre').eq('empresa_id', perfil.empresa_id)
            .then(({ data }) => setCatNombres(Object.fromEntries((data || []).map(c => [c.id, c.nombre]))))
    }, [perfil?.empresa_id])

    // Resolver el filtro por SKU/producto a un conjunto de pedido_id
    useEffect(() => {
        const term = filtroSku.trim()
        if (!term) { setSkuMatch(null); return }
        let cancel = false
        ;(async () => {
            const { data: prods } = await supabase.from('productos_terminados')
                .select('id').eq('empresa_id', perfil.empresa_id)
                .or(`sku.ilike.%${term}%,nombre.ilike.%${term}%`)
            const prodIds = (prods || []).map(p => p.id)
            if (prodIds.length === 0) { if (!cancel) setSkuMatch(new Set()); return }
            const { data: its } = await supabase.from('pedido_items').select('pedido_id').in('producto_id', prodIds)
            if (!cancel) setSkuMatch(new Set((its || []).map(r => r.pedido_id)))
        })()
        return () => { cancel = true }
    }, [filtroSku, perfil?.empresa_id])

    // Resetear a la primera página cuando cambian tab o filtros
    useEffect(() => { setPagina(0) }, [tabActiva, blP.busq, fechaDesde, fechaHasta, filtroSku])

    function handleSort(col) {
        if (sortCol === col) setSortDir(d => d === 'asc' ? 'desc' : 'asc')
        else { setSortCol(col); setSortDir('asc') }
        setPagina(0)
    }
    function sortVal(p, col) {
        switch (col) {
            case 'numero_pedido': return p.numero_pedido || ''
            case 'oc_cliente': return p.oc_cliente || ''
            case 'cliente': return p.clientes?.nombre || ''
            case 'vendedor': return p.usuarios?.nombre || ''
            case 'estado': return p.estado || ''
            case 'motivo': return p.motivo_anulacion || ''
            case 'fecha_pedido': return p.fecha_pedido ? new Date(p.fecha_pedido).getTime() : 0
            case 'fecha_entrega': return p.fecha_entrega || ''
            case 'fecha_despacho': return p.fecha_despacho || ''
            case 'total': return Number(p.total || 0)
            default: return ''
        }
    }

    async function cargarConteos() {
        const eid = perfil.empresa_id
        const [r1, r2, r3, r4] = await Promise.all([
            supabase.from('pedidos').select('*', { count: 'exact', head: true }).eq('empresa_id', eid).eq('estado', 'pendiente'),
            supabase.from('pedidos').select('*', { count: 'exact', head: true }).eq('empresa_id', eid).eq('estado', 'aprobado'),
            supabase.from('pedidos').select('*', { count: 'exact', head: true }).eq('empresa_id', eid).eq('estado', 'alistado'),
            supabase.from('pedidos').select('*', { count: 'exact', head: true }).eq('empresa_id', eid).eq('estado', 'facturado'),
        ])
        setConteos({ pendiente: r1.count || 0, aprobado: r2.count || 0, alistado: r3.count || 0, facturado: r4.count || 0 })
    }

    async function cargar() {
        setLoading(true)
        // En bloques de 1000 (la API corta cada respuesta en ese tope)
        const { data } = await conTodas(() => {
            let q = supabase
                .from('pedidos')
                .select(`
                    *,
                    clientes(nombre, rif, descripcion, direccion_fiscal, cat1_id),
                    usuarios(nombre),
                    direcciones_entrega(ciudad),
                    almacenes(nombre, es_default)
                `)
                .eq('empresa_id', perfil.empresa_id)
                .order('created_at', { ascending: false })

            if (tabActiva === 'pendientes') q = q.eq('estado', 'pendiente')
            else if (tabActiva === 'aprobados') q = q.eq('estado', 'aprobado')
            else if (tabActiva === 'alistados') q = q.eq('estado', 'alistado')
            else if (tabActiva === 'pordespachar') q = q.eq('estado', 'facturado')
            else if (tabActiva === 'historial') q = q.in('estado', ['rechazado', 'despachado'])
            else if (tabActiva === 'anulados') q = q.eq('estado', 'anulado')
            return q.order('id')
        })
        if (data) setPedidos(data)
        setLoading(false)
    }

    // ── Campos de la barra de búsqueda ──
    const camposPedidos = [
        { campo: 'cliente', etiqueta: 'Cliente', valor: p => p.cliente_id, etiquetaValor: (k, p) => p?.clientes?.nombre || 'Cliente',
            texto: p => `${p.clientes?.nombre || ''} ${p.clientes?.descripcion || ''}`, filtrable: true, agrupable: true, buscable: true, comun: true },
        { campo: 'vendedor', etiqueta: 'Vendedor', valor: p => p.vendedor_id, etiquetaValor: (k, p) => p?.usuarios?.nombre || 'Vendedor',
            texto: p => p.usuarios?.nombre, filtrable: true, agrupable: true, buscable: true, comun: true },
        campoDia('programada', 'Fecha programada', p => p.fecha_despacho, { comun: true }),
        { campo: 'origen', etiqueta: 'Origen', valor: p => p.origen, orden: ['oficina', 'campo'],
            etiquetaValor: k => ({ oficina: 'Oficina', campo: 'Fuerza de ventas' }[k] || k), filtrable: true, agrupable: true, comun: true },
        { campo: 'ciudad', etiqueta: 'Ciudad de entrega', valor: p => p.direcciones_entrega?.ciudad, filtrable: true, agrupable: true },
        // Almacén del que sale (docs/plan-almacen-pedido.md)
        { campo: 'almacen', etiqueta: 'Almacén', valor: p => p.almacen_id, etiquetaValor: (k, p) => p?.almacenes?.nombre || 'Almacén',
            texto: p => p.almacenes?.nombre, filtrable: true, agrupable: true, buscable: true, comun: true },
        { campo: 'cat1', etiqueta: 'Categoría 1', valor: p => p.clientes?.cat1_id, etiquetaValor: k => catNombres[k] || 'Categoría', filtrable: true, agrupable: true },
        campoDia('prometida', 'Fecha prometida', p => p.fecha_entrega),
        campoMes(p => p.fecha_pedido, 'Mes del pedido'),
        { campo: 'estado', etiqueta: 'Estado', valor: p => p.estado, etiquetaValor: k => ESTADOS[k]?.label || k,
            orden: Object.keys(ESTADOS), filtrable: true, agrupable: true },
        { campo: 'pedido', etiqueta: 'N° de pedido', valor: p => p.numero_pedido, texto: p => p.numero_pedido, buscable: true },
        { campo: 'oc', etiqueta: 'O/C del cliente', valor: p => p.oc_cliente, texto: p => p.oc_cliente, buscable: true },
        { campo: 'rif', etiqueta: 'RIF', valor: p => p.clientes?.rif, texto: p => p.clientes?.rif, buscable: true },
    ]
    // Barra + rango de fechas del pedido + producto (se resuelve en la base a ids de pedido)
    const filtrados = filtrar(pedidos, blP.busq, camposPedidos).filter(p => {
        const fp = (p.fecha_pedido || '').slice(0, 10)
        const matchDesde = !fechaDesde || (fp && fp >= fechaDesde)
        const matchHasta = !fechaHasta || (fp && fp <= fechaHasta)
        const matchSku = !skuMatch || skuMatch.has(p.id)
        return matchDesde && matchHasta && matchSku
    })
    const ordenados = [...filtrados].sort((a, b) => {
        const va = sortVal(a, sortCol), vb = sortVal(b, sortCol)
        if (typeof va === 'string') return sortDir === 'asc' ? va.localeCompare(vb) : vb.localeCompare(va)
        return sortDir === 'asc' ? va - vb : vb - va
    })
    const totalFiltrados = ordenados.length
    const paginados = ordenados.slice(pagina * pageSize, (pagina + 1) * pageSize)
    const sumaTotal = ps => ps.reduce((s, p) => s + Number(p.total || 0), 0)
    // Agrupado: por fecha en orden cronológico; el resto, por monto (mayor primero)
    const arbolPedidos = blP.busq.agrupar.length
        ? agrupar(ordenados, blP.busq.agrupar, camposPedidos, ps => ({ total: sumaTotal(ps) }), ordenGruposPor(camposPedidos, 'total'))
        : null

    // Fila de cada tabla (también dentro de un grupo)
    const filaAnulado = p => (
        <tr key={p.id} style={{ borderBottom: '1px solid #f3f4f6' }}
            onMouseEnter={e => e.currentTarget.style.backgroundColor = '#f9fafb'}
            onMouseLeave={e => e.currentTarget.style.backgroundColor = 'transparent'}>
            <td style={{ padding: '12px 16px', fontSize: '13px', fontFamily: 'monospace', fontWeight: 600, color: '#9ca3af' }}>{p.numero_pedido || '—'}</td>
            <td style={{ padding: '12px 16px', fontSize: '12px', fontFamily: 'monospace', color: p.oc_cliente ? '#9ca3af' : '#d1d5db' }}>{p.oc_cliente || '—'}</td>
            <td style={{ padding: '12px 16px', fontSize: '13px', color: '#6b7280' }}>
                {p.clientes?.nombre || '—'}
                {p.clientes?.rif && <div style={{ fontSize: '11px', color: '#9ca3af', fontFamily: 'monospace' }}>{p.clientes.rif}</div>}
            </td>
            <td style={{ padding: '12px 16px', fontSize: '13px', color: '#6b7280' }}>{p.usuarios?.nombre || '—'}</td>
            <td style={{ padding: '12px 16px', fontSize: '13px', color: '#6b7280', whiteSpace: 'nowrap' }}>
                {new Date(p.fecha_pedido).toLocaleDateString('es-VE')}
            </td>
            <td style={{ padding: '12px 16px', fontSize: '13px', color: '#dc2626', maxWidth: '280px' }}>
                {p.motivo_anulacion || '—'}
            </td>
            <td style={{ padding: '12px 16px' }}>
                <button onClick={() => setPedidoActual(p)}
                    style={{ display: 'flex', alignItems: 'center', gap: '4px', background: 'none', border: '1px solid #e5e7eb', borderRadius: '6px', padding: '4px 10px', fontSize: '12px', color: '#374151', cursor: 'pointer' }}>
                    <FileText size={13} /> Ver
                </button>
            </td>
        </tr>
    )

    const filaPedido = p => (
        <tr key={p.id} style={{ borderBottom: '1px solid #f3f4f6' }}
            onMouseEnter={e => e.currentTarget.style.backgroundColor = '#f9fafb'}
            onMouseLeave={e => e.currentTarget.style.backgroundColor = 'transparent'}>
            <td style={{ padding: '12px 16px', fontSize: '13px', fontFamily: 'monospace', color: '#374151', fontWeight: 600 }}>
                {p.numero_pedido || '—'}
            </td>
            <td style={{ padding: '12px 16px', fontSize: '12px', fontFamily: 'monospace', color: p.oc_cliente ? '#374151' : '#d1d5db' }}>
                {p.oc_cliente || '—'}
            </td>
            <td style={{ padding: '12px 16px', fontSize: '13px', fontWeight: 500, color: '#1f2937' }}>
                {p.clientes?.nombre || '—'}
                {p.clientes?.descripcion && <span style={{ fontWeight: 400, color: '#9ca3af', marginLeft: '6px', fontSize: '12px' }}>— {p.clientes.descripcion}</span>}
                {p.clientes?.rif && <div style={{ fontSize: '11px', color: '#9ca3af', fontFamily: 'monospace' }}>{p.clientes.rif}</div>}
                {p.almacenes && !p.almacenes.es_default && (
                    <div style={{ fontSize: '11px', color: '#1d4ed8', fontWeight: 600 }}>Sale de: {p.almacenes.nombre}</div>
                )}
            </td>
            <td style={{ padding: '12px 16px', fontSize: '13px', color: '#6b7280' }}>{p.usuarios?.nombre || '—'}</td>
            <td style={{ padding: '12px 16px', fontSize: '13px', color: '#6b7280', whiteSpace: 'nowrap' }}>
                {new Date(p.fecha_pedido).toLocaleDateString('es-VE')}
            </td>
            <td style={{ padding: '12px 16px', fontSize: '13px', color: '#6b7280', whiteSpace: 'nowrap' }}>
                {p.fecha_entrega ? new Date(p.fecha_entrega + 'T00:00:00').toLocaleDateString('es-VE') : '—'}
            </td>
            <td style={{ padding: '12px 16px', fontSize: '13px', whiteSpace: 'nowrap', color: p.fecha_despacho ? '#1f2937' : '#d1d5db', fontWeight: p.fecha_despacho ? 500 : 400 }}>
                {p.fecha_despacho ? new Date(p.fecha_despacho + 'T00:00:00').toLocaleDateString('es-VE') : '—'}
            </td>
            <td style={{ padding: '12px 16px', fontSize: '13px', fontWeight: 600, color: '#1f2937' }}>
                <TotalPedido pedido={p} />
            </td>
            <td style={{ padding: '12px 16px' }}><BadgeEstado estado={p.estado} /></td>
            <td style={{ padding: '12px 16px' }}>
                <div style={{ display: 'flex', gap: '6px' }}>
                    <button onClick={() => setPedidoActual(p)}
                        style={{ display: 'flex', alignItems: 'center', gap: '4px', background: 'none', border: '1px solid #e5e7eb', borderRadius: '6px', padding: '4px 10px', fontSize: '12px', color: '#374151', cursor: 'pointer' }}>
                        <FileText size={13} /> Ver
                    </button>
                    {(tabActiva === 'aprobados' || tabActiva === 'alistados') && (
                        <button onClick={() => setModalAnulacion(p)}
                            style={{ display: 'flex', alignItems: 'center', gap: '4px', background: 'none', border: '1px solid #fca5a5', borderRadius: '6px', padding: '4px 10px', fontSize: '12px', color: '#dc2626', cursor: 'pointer' }}>
                            <Ban size={12} /> Anular
                        </button>
                    )}
                </div>
            </td>
        </tr>
    )

    if (pedidoActual)
        return <DetallePedido
            pedido={pedidoActual}
            onVolver={() => { setPedidoActual(null); cargar() }}
        />

    return (
        <div style={{ padding: '24px' }}>

            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px' }}>
                <div>
                    <h1 style={{ fontSize: '20px', fontWeight: 600, color: '#1f2937', margin: 0 }}>Pedidos</h1>
                    <p style={{ fontSize: '13px', color: '#6b7280', margin: '4px 0 0' }}>Gestión de pedidos de la fuerza de ventas</p>
                </div>
                {conteos.pendiente > 0 && (
                    <div style={{ backgroundColor: '#fef9c3', border: '1px solid #fde68a', borderRadius: '10px', padding: '10px 16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <Clock size={16} style={{ color: '#d97706' }} />
                        <span style={{ fontSize: '13px', fontWeight: 600, color: '#854d0e' }}>
                            {conteos.pendiente} pedido{conteos.pendiente > 1 ? 's' : ''} pendiente{conteos.pendiente > 1 ? 's' : ''} de revisión
                        </span>
                    </div>
                )}
            </div>

            {/* Tabs + filtros: fijos al hacer scroll */}
            <BarraFija ref={barraRef}>
            <div style={{ display: 'flex', gap: '8px', marginBottom: '12px', flexWrap: 'wrap' }}>
                {[
                    { key: 'pendientes',   label: 'Pendientes por Aprobación', estado: 'pendiente',  badgeBg: '#fef9c3', badgeColor: '#854d0e' },
                    { key: 'aprobados',    label: 'Por Alistar',               estado: 'aprobado',   badgeBg: '#dbeafe', badgeColor: '#1e40af' },
                    { key: 'alistados',    label: 'Por Registrar',             estado: 'alistado',   badgeBg: '#fff7ed', badgeColor: '#c2410c' },
                    { key: 'pordespachar', label: 'Por Despachar',             estado: 'facturado',  badgeBg: '#dcfce7', badgeColor: '#166534' },
                    { key: 'historial',    label: 'Completados',               estado: null },
                    { key: 'anulados',     label: 'Anulados',                  estado: null,         badgeBg: '#f3f4f6', badgeColor: '#6b7280' },
                ].map(tab => {
                    const count = tab.estado ? conteos[tab.estado] : 0
                    const isActive = tabActiva === tab.key
                    const hasItems = count > 0
                    return (
                        <button key={tab.key} onClick={() => setTabActiva(tab.key)}
                            style={{
                                padding: '8px 16px', borderRadius: '8px', fontSize: '13px', fontWeight: 500,
                                border: '1px solid', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px',
                                borderColor: isActive ? '#16a34a' : hasItems ? tab.badgeColor + '66' : '#e5e7eb',
                                backgroundColor: isActive ? '#f0fdf4' : '#fff',
                                color: isActive ? '#16a34a' : '#6b7280',
                            }}>
                            {tab.label}
                            {hasItems && (
                                <span style={{
                                    backgroundColor: isActive ? '#16a34a' : tab.badgeBg,
                                    color: isActive ? '#fff' : tab.badgeColor,
                                    fontSize: '11px', fontWeight: 700,
                                    padding: '1px 7px', borderRadius: '10px', lineHeight: '18px',
                                }}>
                                    {count}
                                </span>
                            )}
                        </button>
                    )
                })}
            </div>

            {/* Filtros */}
            <div style={{ display: 'flex', gap: '10px', marginBottom: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
                <BarraBusqueda campos={camposPedidos} filas={pedidos} unidad="pedidos"
                    placeholder="Buscar cliente, vendedor, N° de pedido, O/C o RIF…" {...blP.propsBarra} />
                {/* El producto se busca en las líneas del pedido (en la base): va aparte de la barra */}
                <input id="pedidos-producto" type="text" placeholder="SKU o producto…"
                    value={filtroSku} onChange={e => setFiltroSku(e.target.value)}
                    style={{ ...inputStyle, width: 'auto', minWidth: '160px' }} />
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span style={{ fontSize: '12px', color: '#6b7280' }}>Desde</span>
                    <input type="date" value={fechaDesde} onChange={e => setFechaDesde(e.target.value)}
                        style={{ ...inputStyle, width: 'auto' }} />
                    <span style={{ fontSize: '12px', color: '#6b7280' }}>Hasta</span>
                    <input type="date" value={fechaHasta} onChange={e => setFechaHasta(e.target.value)}
                        style={{ ...inputStyle, width: 'auto' }} />
                </div>
            </div>
            </BarraFija>

            {!loading && <ControlGrupos arbol={arbolPedidos} n={totalFiltrados} unidad={['pedido', 'pedidos']} bl={blP}
                resumen={tabActiva !== 'anulados' ? `Total ${fmt(sumaTotal(ordenados))}` : undefined} />}

            {/* Tabla */}
            <div style={estiloTarjetaTabla}>
                {loading ? (
                    <div style={{ padding: '48px', textAlign: 'center', color: '#9ca3af', fontSize: '14px' }}>Cargando...</div>
                ) : filtrados.length === 0 ? (
                    <div style={{ padding: '48px', textAlign: 'center', color: '#9ca3af', fontSize: '14px' }}>
                        {pedidos.length ? 'Ningún pedido coincide con la búsqueda' : 'No hay pedidos en este estado'}
                    </div>
                ) : tabActiva === 'anulados' ? (
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                        <thead>
                            <tr style={{ backgroundColor: '#f9fafb', borderBottom: '1px solid #e5e7eb' }}>
                                {[
                                    { label: 'Pedido', col: 'numero_pedido' },
                                    { label: 'O/C Cliente', col: 'oc_cliente' },
                                    { label: 'Cliente', col: 'cliente' },
                                    { label: 'Vendedor', col: 'vendedor' },
                                    { label: 'Fecha pedido', col: 'fecha_pedido' },
                                    { label: 'Motivo anulación', col: 'motivo' },
                                    { label: '', col: null },
                                ].map(c => <SortableTh key={c.label || 'acc'} {...c} sortCol={sortCol} sortDir={sortDir} onSort={handleSort} top={altoBarra} />)}
                            </tr>
                        </thead>
                        <tbody>
                            {arbolPedidos ? filasDeGrupos({ grupos: arbolPedidos, bl: blP, colsEtiqueta: 5, celdas: [{ key: 'motivo' }, { key: 'acc' }], renderFila: filaAnulado, unidad: ['pedido', 'pedidos'], padding: '12px 16px' }) : paginados.map(filaAnulado)}
                        </tbody>
                    </table>
                ) : (
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                        <thead>
                            <tr style={{ backgroundColor: '#f9fafb', borderBottom: '1px solid #e5e7eb' }}>
                                {[
                                    { label: 'Pedido', col: 'numero_pedido' },
                                    { label: 'O/C Cliente', col: 'oc_cliente' },
                                    { label: 'Cliente', col: 'cliente' },
                                    { label: 'Vendedor', col: 'vendedor' },
                                    { label: 'Fecha pedido', col: 'fecha_pedido' },
                                    { label: 'F. Prometida', col: 'fecha_entrega' },
                                    { label: 'F. Programada', col: 'fecha_despacho' },
                                    { label: 'Total', col: 'total' },
                                    { label: 'Estado', col: 'estado' },
                                    { label: '', col: null },
                                ].map(c => <SortableTh key={c.label || 'acc'} {...c} sortCol={sortCol} sortDir={sortDir} onSort={handleSort} top={altoBarra} />)}
                            </tr>
                        </thead>
                        <tbody>
                            {arbolPedidos ? filasDeGrupos({ grupos: arbolPedidos, bl: blP, colsEtiqueta: 7, celdas: [{ key: 'total', contenido: g => fmt(g.sumas.total) }, { key: 'estado' }, { key: 'acc' }], renderFila: filaPedido, unidad: ['pedido', 'pedidos'], padding: '12px 16px' }) : paginados.map(filaPedido)}
                        </tbody>
                    </table>
                )}
                {!loading && totalFiltrados > 0 && !arbolPedidos && (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', borderTop: '1px solid #e5e7eb', backgroundColor: '#f9fafb' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                            <span style={{ fontSize: '13px', color: '#6b7280' }}>
                                {pagina * pageSize + 1}–{Math.min((pagina + 1) * pageSize, totalFiltrados)} de {totalFiltrados}
                            </span>
                            <select value={pageSize} onChange={e => { setPageSize(Number(e.target.value)); setPagina(0) }}
                                style={{ fontSize: '13px', border: '1px solid #e5e7eb', borderRadius: '6px', padding: '4px 8px', color: '#374151', backgroundColor: '#fff', cursor: 'pointer' }}>
                                <option value={25}>25 / pág</option>
                                <option value={50}>50 / pág</option>
                                <option value={100}>100 / pág</option>
                            </select>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <button onClick={() => setPagina(p => p - 1)} disabled={pagina === 0}
                                style={{ padding: '6px 14px', borderRadius: '8px', fontSize: '13px', border: '1px solid #e5e7eb', backgroundColor: '#fff', color: pagina === 0 ? '#d1d5db' : '#374151', cursor: pagina === 0 ? 'default' : 'pointer' }}>
                                ←
                            </button>
                            <span style={{ fontSize: '13px', color: '#6b7280' }}>Pág {pagina + 1} / {Math.ceil(totalFiltrados / pageSize)}</span>
                            <button onClick={() => setPagina(p => p + 1)} disabled={(pagina + 1) * pageSize >= totalFiltrados}
                                style={{ padding: '6px 14px', borderRadius: '8px', fontSize: '13px', border: '1px solid #e5e7eb', backgroundColor: '#fff', color: (pagina + 1) * pageSize >= totalFiltrados ? '#d1d5db' : '#374151', cursor: (pagina + 1) * pageSize >= totalFiltrados ? 'default' : 'pointer' }}>
                                →
                            </button>
                        </div>
                    </div>
                )}
            </div>

            {modalAnulacion && (
                <ModalAnularPedido
                    pedido={modalAnulacion}
                    onCerrar={() => setModalAnulacion(null)}
                    onAnulado={() => { setModalAnulacion(null); cargar(); cargarConteos() }}
                />
            )}

            {/* Toasts de nuevo pedido */}
            <div style={{ position: 'fixed', top: '20px', right: '20px', zIndex: 9999, display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {toasts.map((toast, idx) => (
                    <div key={toast.id} style={{
                        backgroundColor: '#fff', border: '1px solid #bbf7d0', borderRadius: '12px',
                        padding: '14px 16px', boxShadow: '0 4px 20px rgba(0,0,0,0.12)',
                        display: 'flex', alignItems: 'center', gap: '12px', minWidth: '280px',
                        animation: 'slideIn 0.2s ease',
                    }}>
                        <div style={{ backgroundColor: '#f0fdf4', borderRadius: '8px', padding: '8px', flexShrink: 0 }}>
                            <Bell size={18} color="#16a34a" />
                        </div>
                        <div style={{ flex: 1 }}>
                            <p style={{ fontSize: '13px', fontWeight: 600, color: '#1f2937', margin: '0 0 2px' }}>Nuevo pedido recibido</p>
                            <p style={{ fontSize: '12px', color: '#6b7280', margin: 0, fontFamily: 'monospace' }}>
                                {toast.pedido.numero_pedido || 'Sin número'}
                            </p>
                        </div>
                        <button onClick={() => setToasts(prev => prev.filter(t => t.id !== toast.id))}
                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', padding: '2px', lineHeight: 1 }}>
                            ✕
                        </button>
                    </div>
                ))}
            </div>
        </div>
    )
}

// Total con IVA del pedido: lo mantiene la base de datos en el encabezado
// (recalcular_totales_pedido, iva_base_imponible_fase1.sql); facturado = el de su nota.
const TotalPedido = ({ pedido }) => <span>{pedido.total != null ? fmt(pedido.total) : '—'}</span>

// ══════════════════════════════════════════════════════════════
// DETALLE DEL PEDIDO
// ══════════════════════════════════════════════════════════════
function DetallePedido({ pedido, onVolver }) {
    const { perfil } = useAuth()
    const [items, setItems] = useState([])
    const [loading, setLoading] = useState(true)
    const [procesando, setProcesando] = useState(false)
    // Faltantes detectados antes de facturar: el modal los muestra y, si el
    // usuario confirma, se vuelve a entrar con permitirFaltante = true.
    const [faltantes, setFaltantes] = useState([])
    const [modalRechazo, setModalRechazo] = useState(false)
    const [motivoRechazo, setMotivoRechazo] = useState('')
    const [error, setError] = useState('')
    const [exito, setExito] = useState('')
    const [editando, setEditando] = useState(false)
    const [itemsEdit, setItemsEdit] = useState([])
    const [descGlobalEdit, setDescGlobalEdit] = useState('')
    const [descGlobalActual, setDescGlobalActual] = useState(Number(pedido.descuento_global || 0))
    const [guardandoEdit, setGuardandoEdit] = useState(false)
    const [eliminados, setEliminados] = useState([])        // ids de líneas quitadas en la edición
    const [catalogoEdit, setCatalogoEdit] = useState([])    // productos que se pueden agregar (con precio de la lista del pedido)
    // Condición del cliente: solo para avisar al facturar (contado vence hoy)
    const [condicionCliente, setCondicionCliente] = useState(null)
    // Almacén del que sale: se puede cambiar hasta antes de alistar (la base lo
    // impide después). docs/plan-almacen-pedido.md
    const [almacenes, setAlmacenes] = useState([])
    const [almacenActual, setAlmacenActual] = useState(pedido.almacen_id || '')
    const [cambiandoAlmacen, setCambiandoAlmacen] = useState(false)
    const almacenEditable = ['pendiente', 'aprobado'].includes(pedido.estado)
    useEffect(() => { almacenesVenta(perfil.empresa_id).then(setAlmacenes) }, [])

    async function cambiarAlmacen(id) {
        if (!id || id === almacenActual) return
        setCambiandoAlmacen(true); setError('')
        const { error: err } = await supabase.from('pedidos').update({ almacen_id: id }).eq('id', pedido.id)
        setCambiandoAlmacen(false)
        if (err) { setError('No se pudo cambiar el almacén: ' + err.message); return }
        setAlmacenActual(id)
        setExito('Almacén actualizado'); setTimeout(() => setExito(''), 3000)
    }

    useEffect(() => {
        supabase.from('pedido_items')
            .select('*, productos_terminados(nombre, sku, aplica_iva, factor_conversion_2, unidad_medida, unidad_venta_2, costo_promedio)')
            .eq('pedido_id', pedido.id)
            .then(({ data }) => { if (data) setItems(data); setLoading(false) })
    }, [pedido.id])

    // Exoneración de IVA vigente hoy: decide el IVA de la nota al facturar
    const [exoneracion, setExoneracion] = useState(null)
    useEffect(() => {
        if (!['pendiente', 'aprobado', 'alistado'].includes(pedido.estado)) return
        exoneracionVigente(pedido.cliente_id).then(setExoneracion)
    }, [pedido.id, pedido.estado])

    // Condición del cliente, para el aviso del paso de facturación
    useEffect(() => {
        if (pedido.estado !== 'alistado' || !perfil?.empresa_id) return
        supabase.from('clientes').select('condicion_pago').eq('id', pedido.cliente_id).single()
            .then(({ data }) => setCondicionCliente(data?.condicion_pago || 'credito'))
    }, [pedido.id, pedido.estado, perfil?.empresa_id])

    // En modo edición los totales se calculan en vivo con los valores del formulario
    const descGlobal = editando
        ? Math.min(100, Math.max(0, Number(descGlobalEdit) || 0))
        : descGlobalActual
    const esAlistado = ['alistado', 'facturado', 'despachado'].includes(pedido.estado)
    // NuevoPedido guarda unidad_venta='2'; Ventas guarda el nombre (ej: 'caja').
    // Ambos casos indican unidad secundaria si coincide con unidad_venta_2 del producto.
    const esUM2 = (item) => {
        const uv = item.unidad_venta
        const uv2 = item.productos_terminados?.unidad_venta_2
        return uv === '2' || (uv2 && uv === uv2)
    }
    // cantidad_alistada está en unidades primarias → convertir a unidad de venta
    const cantFn = (item) => {
        if (!esAlistado) return Number(item.cantidad)
        const cantAlistada = Number(item.cantidad_alistada ?? item.cantidad)
        const factor = Number(item.productos_terminados?.factor_conversion_2 || 1)
        return (esUM2(item) && factor > 1) ? cantAlistada / factor : cantAlistada
    }
    // "Precio lista" se muestra SIEMPRE sin IVA y por unidad primaria, igual que la
    // columna de cantidad. precio_unitario está en la unidad de venta de la línea
    // (caja en UM2): es solo visual, el subtotal sale de cantFn × precio base.
    const precioPrimario = (item) => {
        const factor = Number(item.productos_terminados?.factor_conversion_2 || 1)
        return (esUM2(item) && factor > 1) ? precioBaseItem(item) / factor : precioBaseItem(item)
    }
    // cantidad en unidades primarias para mostrar en columna principal
    const cantPrimaria = (item) => {
        if (esAlistado) return Number(item.cantidad_alistada ?? item.cantidad)
        if (item.cantidad_primaria != null) return Number(item.cantidad_primaria)
        const factor = Number(item.productos_terminados?.factor_conversion_2 || 1)
        return (esUM2(item) && factor > 1) ? Number(item.cantidad) * factor : Number(item.cantidad)
    }
    // cantidad en unidades secundarias (null si el item no tiene UM2)
    const cantSecundaria = (item) => {
        const factor = Number(item.productos_terminados?.factor_conversion_2 || 0)
        if (factor <= 1 || !item.productos_terminados?.unidad_venta_2) return null
        return cantPrimaria(item) / factor
    }
    const tieneUM2 = items.some(i => Number(i.productos_terminados?.factor_conversion_2 || 0) > 1 && i.productos_terminados?.unidad_venta_2)
    // Fuente de los totales: los valores del formulario mientras se edita, los guardados si no.
    // En edición el precio que se escribe es base (precio_incluye_iva = false).
    const itemsCalc = editando
        ? itemsEdit.map(i => ({
            ...i,
            cantidad: Math.max(0, Number(i._cantidad) || 0),
            precio_unitario: Math.max(0, Number(i._precio) || 0),
            descuento_item: Math.min(100, Math.max(0, Number(i._descuento) || 0)),
            precio_incluye_iva: false,
        }))
        : items
    // Fórmula única (src/lib/iva.js). Un pedido facturado muestra los montos de su nota.
    const bruto = totalesDeItems(itemsCalc, { cantidad: cantFn })
    const montos = (pedido.venta_id && !editando && pedido.total != null)
        ? totalesGuardados(pedido)
        : totalesDeItems(itemsCalc, { cantidad: cantFn, descGlobal })
    const subtotalBruto = bruto.subtotal
    const descGlobalMonto = pedido.venta_id && !editando ? 0 : Math.max(0, bruto.subtotal - montos.subtotal)
    const { iva, total } = montos
    const esContado = condicionCliente === 'contado'

    async function aprobar() {
        setProcesando(true); setError('')
        const { error: err } = await supabase.from('pedidos')
            .update({ estado: 'aprobado' })
            .eq('id', pedido.id)
        setProcesando(false)
        if (err) { setError('Error: ' + err.message); return }
        setExito('Pedido aprobado correctamente')
        setTimeout(() => onVolver(), 1500)
    }

    async function rechazar() {
        if (!motivoRechazo.trim()) { setError('Ingresa el motivo de rechazo'); return }
        setProcesando(true); setError('')
        const { error: err } = await supabase.from('pedidos')
            .update({ estado: 'rechazado', motivo_rechazo: motivoRechazo.trim() })
            .eq('id', pedido.id)
        setProcesando(false)
        if (err) { setError('Error: ' + err.message); return }
        setExito('Pedido rechazado')
        setTimeout(() => onVolver(), 1500)
    }

    function iniciarEdicion() {
        setItemsEdit(items.map(i => ({
            ...i,
            _key: i.id,
            _cantidad: String(Number(i.cantidad)),
            // Se edita en base: una línea anterior al cambio traía el IVA embebido
            _precio: String(precioBaseItem(i).toFixed(4)),
            _descuento: String(Number(i.descuento_item || 0)),
        })))
        setEliminados([])
        setDescGlobalEdit(String(descGlobalActual))
        setEditando(true)
        setExito('')
        setError('')
        cargarCatalogoEdit()
    }

    // Productos para agregar al pedido: precio de SU lista de precios (base
    // imponible, igual que Ventas); sin lista, el precio de venta del catálogo.
    async function cargarCatalogoEdit() {
        const campos = 'id, nombre, sku, precio_venta, aplica_iva, tipo_producto, unidad_medida, unidad_venta_2, factor_conversion_2'
        if (pedido.lista_precio_id) {
            const { data } = await conTodas(() => supabase.from('producto_precios')
                .select(`precio, productos_terminados(${campos}, activo)`)
                .eq('empresa_id', perfil.empresa_id).eq('lista_id', pedido.lista_precio_id).order('id'))
            setCatalogoEdit((data || []).filter(x => x.productos_terminados?.activo)
                .map(x => ({ ...x.productos_terminados, precio_venta: Number(x.precio) }))
                .sort((a, b) => a.nombre.localeCompare(b.nombre)))
        } else {
            const { data } = await conTodas(() => supabase.from('productos_terminados').select(campos)
                .eq('empresa_id', perfil.empresa_id).eq('activo', true).order('nombre').order('id'))
            setCatalogoEdit(data || [])
        }
    }

    function agregarProducto(productoId) {
        if (!productoId) return
        const prod = catalogoEdit.find(x => x.id === productoId)
        if (!prod) return
        if (itemsEdit.some(i => i.producto_id === productoId)) {
            setError(`${prod.nombre} ya está en el pedido: modifica su cantidad en la línea existente`)
            return
        }
        setError('')
        const precio = Number(prod.precio_venta || 0)
        setItemsEdit(prev => [...prev, {
            _key: `nuevo-${productoId}`,
            _nuevo: true,
            _precioBase: precio,              // precio de lista en la unidad principal
            producto_id: productoId,
            nombre_producto: prod.nombre,
            aplica_iva: prod.aplica_iva ?? true,
            unidad_venta: prod.unidad_medida,
            productos_terminados: {
                nombre: prod.nombre, sku: prod.sku, aplica_iva: prod.aplica_iva,
                factor_conversion_2: prod.factor_conversion_2, unidad_medida: prod.unidad_medida, unidad_venta_2: prod.unidad_venta_2,
            },
            _cantidad: '1',
            _precio: precio.toFixed(4),
            _descuento: '0',
        }])
    }

    // Unidad de una línea nueva: principal o secundaria (precio UM2 = lista × factor, como Ventas)
    function cambiarUnidadNueva(key, usarUM2) {
        setItemsEdit(prev => prev.map(it => {
            if (it._key !== key) return it
            const pt = it.productos_terminados
            const factor = Number(pt?.factor_conversion_2 || 1)
            return {
                ...it,
                unidad_venta: usarUM2 ? pt.unidad_venta_2 : pt.unidad_medida,
                _precio: (it._precioBase * (usarUM2 ? factor : 1)).toFixed(4),
            }
        }))
    }

    function quitarLinea(key) {
        const item = itemsEdit.find(i => i._key === key)
        if (item && !item._nuevo) setEliminados(prev => [...prev, item.id])
        setItemsEdit(prev => prev.filter(i => i._key !== key))
    }

    async function guardarEdicion() {
        if (itemsEdit.length === 0) {
            setError('El pedido debe tener al menos un producto. Si ya no se quiere, recházalo.')
            return
        }
        if (itemsEdit.some(i => !(Number(i._cantidad) > 0))) {
            setError('La cantidad debe ser mayor a 0 en todas las líneas')
            return
        }
        setGuardandoEdit(true); setError('')

        // 1) Líneas quitadas. Se verifica cuántas se borraron: RLS filtra en
        //    silencio y un borrado a medias dejaría el pedido con líneas fantasma.
        if (eliminados.length > 0) {
            const { data: borradas, error: errDel } = await supabase.from('pedido_items')
                .delete().in('id', eliminados).eq('pedido_id', pedido.id).select('id')
            if (errDel || (borradas || []).length !== eliminados.length) {
                setError('No se pudieron quitar todas las líneas: ' + (errDel?.message || 'sin permiso sobre alguna'))
                setGuardandoEdit(false); return
            }
        }

        // 2) Líneas nuevas
        const nuevas = itemsEdit.filter(i => i._nuevo)
        if (nuevas.length > 0) {
            const { error: errIns } = await supabase.from('pedido_items').insert(nuevas.map(item => {
                const cantidad = Number(item._cantidad)
                const factor = Number(item.productos_terminados?.factor_conversion_2 || 1)
                const precio = Math.max(0, Number(item._precio) || 0)
                const desc = Math.min(100, Math.max(0, Number(item._descuento) || 0))
                return {
                    pedido_id: pedido.id, empresa_id: perfil.empresa_id,
                    producto_id: item.producto_id, nombre_producto: item.nombre_producto,
                    cantidad, precio_unitario: precio, descuento_item: desc,
                    subtotal: cantidad * precio * (1 - desc / 100),
                    unidad_venta: item.unidad_venta,
                    cantidad_primaria: (esUM2(item) && factor > 1) ? cantidad * factor : cantidad,
                    // Snapshot de la condición de IVA al crear la línea; precio en base (src/lib/iva.js).
                    // Cliente exonerado: sin IVA (la nota lo vuelve a evaluar al facturar)
                    ...camposIvaLinea(aplicaIvaCliente(item.aplica_iva ?? true, !!exoneracion)),
                }
            }))
            if (errIns) { setError('Error al agregar productos: ' + errIns.message); setGuardandoEdit(false); return }
        }

        // 3) Líneas existentes
        for (const item of itemsEdit.filter(i => !i._nuevo)) {
            // cantidad va en unidad de venta → cantidad_primaria siempre normalizada a UM1
            const cantidad = Number(item._cantidad)
            const factor = Number(item.productos_terminados?.factor_conversion_2 || 1)
            const precio = Math.max(0, Number(item._precio) || 0)
            const desc = Math.min(100, Math.max(0, Number(item._descuento) || 0))
            const { error: err } = await supabase.from('pedido_items').update({
                cantidad,
                cantidad_primaria: (esUM2(item) && factor > 1) ? cantidad * factor : cantidad,
                precio_unitario: precio,
                descuento_item: desc,
                // `subtotal` es la base de la línea (columna almacenada). El total del
                // pedido lo recalcula la base de datos en el encabezado.
                subtotal: cantidad * precio * (1 - desc / 100),
                // El precio editado es base: la línea queda con la convención nueva
                precio_incluye_iva: false,
                iva_pct: (item.aplica_iva ?? true) ? IVA_PCT : 0,
            }).eq('id', item.id)
            if (err) { setError('Error al guardar: ' + err.message); setGuardandoEdit(false); return }
        }
        const nuevoDescGlobal = Math.min(100, Math.max(0, Number(descGlobalEdit) || 0))
        await supabase.from('pedidos').update({ descuento_global: nuevoDescGlobal }).eq('id', pedido.id)
        const { data } = await supabase.from('pedido_items')
            .select('*, productos_terminados(nombre, sku, aplica_iva, factor_conversion_2, unidad_medida, unidad_venta_2, costo_promedio)')
            .eq('pedido_id', pedido.id)
        if (data) setItems(data)
        setDescGlobalActual(nuevoDescGlobal)
        setGuardandoEdit(false)
        setEditando(false)
        setExito('Pedido actualizado correctamente')
        setTimeout(() => setExito(''), 3000)
    }

    async function convertirEnFactura(permitirFaltante = false) {
        // Red de seguridad además del botón deshabilitado: nunca emitir una
        // factura sin líneas. Un pedido de muestras sí puede totalizar 0, pero
        // siempre tiene ítems; cero ítems solo ocurre si algo salió mal.
        if (lineasFacturables(items).length === 0) {
            setError('El pedido no tiene ítems por facturar. Recarga la pantalla e intenta de nuevo.')
            return
        }
        setProcesando(true); setError('')

        // Stock a descontar, en unidades primarias (cantidad_alistada es lo
        // realmente despachado). Sale del almacén del pedido (los anteriores a la
        // columna, del predeterminado de la empresa).
        const itemsStock = lineasFacturables(items)
            .map(i => ({
                tipo_item: 'producto_terminado',
                item_id: i.producto_id,
                cantidad: cantidadPrimaria(i),
            }))
        const almacenId = almacenActual || await almacenPredeterminado(perfil.empresa_id)

        // Se pregunta ANTES de crear la factura: si el usuario cancela, no queda
        // ningún documento a medias.
        if (!permitirFaltante) {
            try {
                const faltan = await verificarStock(itemsStock, almacenId)
                if (faltan.length > 0) {
                    setFaltantes(faltan); setProcesando(false); return
                }
            } catch (e) {
                setError('No se pudo verificar el stock: ' + e.message); setProcesando(false); return
            }
        }

        const { data: numeroConsecutivo } = await supabase.rpc('obtener_siguiente_ventas_numero', {
            p_empresa_id: perfil.empresa_id
        })
        const numero = numeroConsecutivo || 'NE-000001'
        const { data: { user } } = await supabase.auth.getUser()

        const { data: clienteData } = await supabase
            .from('clientes')
            .select('condicion_pago, dias_credito, contribuyente_especial')
            .eq('id', pedido.cliente_id)
            .single()

        const condicion = clienteData?.condicion_pago || 'credito'
        const diasCredito = Number(clienteData?.dias_credito) || 0

        if (condicion === 'credito' && diasCredito <= 0) {
            setProcesando(false)
            setError('El cliente tiene condición de crédito pero no tiene días de crédito configurados. Corrígelo en Administración → Clientes antes de facturar.')
            return
        }

        // Contado = plazo de 0 días: vence el mismo día de emisión (hora de Venezuela).
        // El cobro se registra en CxC cuando el dinero entra, con su fecha y tasa reales.
        let fechaVencimiento = condicion === 'contado'
            ? new Date().toLocaleDateString('en-CA', { timeZone: 'America/Caracas' })
            : null
        if (condicion === 'credito' && diasCredito > 0) {
            const d = new Date()
            d.setDate(d.getDate() + diasCredito)
            fechaVencimiento = d.toISOString().split('T')[0]
        }

        // Líneas y totales de la nota: src/lib/facturacion.js (IVA del catálogo vigente)
        // Exoneración: se vuelve a consultar al facturar (pudo vencer o revocarse)
        const exo = await exoneracionVigente(pedido.cliente_id)
        const { lineas: lineasNota, totales: totalesNota } = prepararFacturaPedido(items, descGlobal, { exonerado: !!exo })

        const { data: venta, error: errVenta } = await supabase
            .from('ventas')
            .insert({
                cliente_id: pedido.cliente_id,
                usuario_id: user.id,
                numero_factura: numero,
                ...camposTotalesVenta(totalesNota),
                // Toda nota con saldo nace 'pendiente', también las de contado: el
                // cobro se registra en CxC cuando el cliente paga. Una nota en $0
                // (muestra, reposición, cortesía) nace 'pagado' o quedaría atrapada.
                estado_cobro: sinSaldoQueCobrar(totalesNota.total) ? 'pagado' : 'pendiente',
                empresa_id: perfil.empresa_id,
                fecha_vencimiento_pago: fechaVencimiento,
                oc_cliente: pedido.oc_cliente || null,
                direccion_entrega_id: pedido.direccion_entrega_id || null,
                direccion_entrega_texto: pedido.direccion_entrega_texto || null,
                direccion_entrega_nombre: pedido.direccion_entrega_nombre || null,
                pedido_id: pedido.id,
                exoneracion_id: exo?.id || null,
                almacen_id: almacenId || null,
            })
            .select()
            .single()

        if (errVenta) { setError('Error al crear factura: ' + errVenta.message); setProcesando(false); return }

        // Si las líneas no entran (p. ej. el candado de exoneración), no puede
        // quedar una nota vacía: se borra la recién creada y se avisa.
        const { error: errItems } = await supabase.from('venta_items').insert(lineasParaInsert(lineasNota, venta.id, perfil.empresa_id))
        if (errItems) {
            await supabase.from('ventas').delete().eq('id', venta.id)
            setError('No se pudo registrar la nota: ' + errItems.message); setProcesando(false); return
        }

        // Descontar stock — una sola transacción en la base (mover_stock_lote).
        // Antes esto eran 4 llamadas HTTP por ítem desde el navegador: si se
        // cortaba a mitad, el stock quedaba inconsistente y nadie se enteraba.
        // El motor salta servicios, reparte entre ubicaciones y emite un
        // movimiento por almacén tocado. Ver motor_inventario_fase2.sql.
        try {
            await moverStockLote({
                items: itemsStock,
                origen: 'pedido_facturado',
                almacenId,
                permitirFaltante,
                usuarioId: user.id,
            })
        } catch (e) {
            // La factura ya existe: avisar en vez de callar, porque el stock no
            // se movió y hay que corregirlo a mano.
            setError('La factura se creó pero el inventario NO se descontó: ' + e.message)
            setProcesando(false)
            return
        }

        await supabase.from('pedidos')
            .update({ estado: 'facturado', venta_id: venta.id })
            .eq('id', pedido.id)

        setProcesando(false)
        setFaltantes([])
        setExito('Factura creada correctamente')
        setTimeout(() => onVolver(), 1500)
    }

    return (
        <div className="print-target" style={{ padding: '24px', maxWidth: '720px' }}>
            <ModalFaltanteStock
                faltantes={faltantes}
                procesando={procesando}
                onConfirmar={() => convertirEnFactura(true)}
                onCancelar={() => setFaltantes([])}
            />
            <style>{`@media print { body * { visibility: hidden; } .print-target, .print-target * { visibility: visible; } .print-target { position: fixed; top: 0; left: 0; width: 100% !important; max-width: none !important; margin: 0; padding: 20px !important; border: none !important; box-shadow: none !important; background: white !important; } .no-print { display: none !important; } }`}</style>
            <div className="no-print" style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '24px' }}>
                <button onClick={onVolver} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#6b7280', fontSize: '13px' }}>← Volver</button>
                <h1 style={{ fontSize: '20px', fontWeight: 600, color: '#1f2937', margin: 0 }}>
                    Pedido {pedido.numero_pedido || '—'}
                </h1>
                <BadgeEstado estado={pedido.estado} />
                <button onClick={() => window.print()} style={{ marginLeft: 'auto', marginRight: '8px', display: 'flex', alignItems: 'center', gap: '6px', backgroundColor: '#16a34a', color: '#fff', border: 'none', borderRadius: '8px', padding: '8px 14px', fontSize: '13px', fontWeight: 500, cursor: 'pointer' }}>🖨️ Imprimir</button>
            </div>

            {exito && (
                <div style={{ backgroundColor: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', padding: '12px 16px', fontSize: '13px', color: '#166534', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Check size={16} /> {exito}
                </div>
            )}

            {/* Pestaña Por Registrar: recordar con qué documento se entrega al cliente */}
            {pedido.estado === 'alistado' && <AvisoDocumentoEntrega clienteId={pedido.cliente_id} />}
            <AvisoExoneracion exoneracion={exoneracion} facturando={pedido.estado === 'alistado'} />

            {/* Info cabecera */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '20px' }}>
                {[
                    { label: 'Cliente', valor: pedido.clientes?.nombre || '—' },
                    { label: 'Vendedor', valor: pedido.usuarios?.nombre || '—' },
                    { label: 'Fecha pedido', valor: new Date(pedido.fecha_pedido).toLocaleDateString('es-VE') },
                    { label: 'Entrega prometida', valor: pedido.fecha_entrega ? new Date(pedido.fecha_entrega + 'T00:00:00').toLocaleDateString('es-VE') : '—' },
                    ...(pedido.oc_cliente ? [{ label: 'O/C del Cliente', valor: pedido.oc_cliente }] : []),
                ].map(f => (
                    <div key={f.label} style={{ backgroundColor: '#f9fafb', borderRadius: '10px', border: '1px solid #e5e7eb', padding: '12px 16px' }}>
                        <p style={{ fontSize: '11px', color: '#9ca3af', margin: '0 0 4px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{f.label}</p>
                        <p style={{ fontSize: '14px', fontWeight: 500, color: '#1f2937', margin: 0 }}>{f.valor}</p>
                    </div>
                ))}
            </div>

            {/* Dirección de entrega */}
            <div style={{ backgroundColor: '#f9fafb', borderRadius: '10px', border: '1px solid #e5e7eb', padding: '12px 16px', marginBottom: '20px' }}>
                <p style={{ fontSize: '11px', color: '#9ca3af', margin: '0 0 4px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Dirección de entrega</p>
                {pedido.direccion_entrega_nombre
                    ? <>
                        <p style={{ fontSize: '14px', fontWeight: 700, color: '#1f2937', margin: '0 0 2px' }}>{pedido.direccion_entrega_nombre}</p>
                        <p style={{ fontSize: '14px', fontWeight: 400, color: '#1f2937', margin: 0 }}>{pedido.direccion_entrega_texto}</p>
                      </>
                    : <p style={{ fontSize: '14px', fontWeight: 500, color: '#1f2937', margin: 0 }}>{pedido.direccion_entrega_texto || pedido.clientes?.direccion_fiscal || '—'}</p>
                }
            </div>

            {/* Almacén del que sale */}
            {almacenes.length > 1 && (
                <div style={{ backgroundColor: '#f9fafb', borderRadius: '10px', border: '1px solid #e5e7eb', padding: '12px 16px', marginBottom: '20px', display: 'flex', alignItems: 'center', gap: '12px' }}>
                    <p style={{ fontSize: '11px', color: '#9ca3af', margin: 0, textTransform: 'uppercase', letterSpacing: '0.05em', whiteSpace: 'nowrap' }}>Sale de</p>
                    {almacenEditable ? (
                        <select value={almacenActual} disabled={cambiandoAlmacen} onChange={e => cambiarAlmacen(e.target.value)}
                            style={{ padding: '6px 10px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '14px', color: '#1f2937', backgroundColor: '#fff' }}>
                            {!almacenActual && <option value="">— Sin almacén —</option>}
                            {almacenes.map(a => <option key={a.id} value={a.id}>{a.nombre}{a.es_default ? ' (predeterminado)' : ''}</option>)}
                        </select>
                    ) : (
                        <p style={{ fontSize: '14px', fontWeight: 600, color: '#1f2937', margin: 0 }}>
                            {almacenes.find(a => a.id === almacenActual)?.nombre || pedido.almacenes?.nombre || '—'}
                        </p>
                    )}
                </div>
            )}

            {/* Notas */}
            {pedido.notas && (
                <div style={{ backgroundColor: '#fffbeb', border: '1px solid #fde68a', borderRadius: '10px', padding: '12px 16px', marginBottom: '20px' }}>
                    <p style={{ fontSize: '11px', color: '#d97706', margin: '0 0 4px', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 600 }}>Notas del vendedor</p>
                    <p style={{ fontSize: '13px', color: '#78350f', margin: 0 }}>{pedido.notas}</p>
                </div>
            )}

            {/* Motivo rechazo */}
            {pedido.estado === 'rechazado' && pedido.motivo_rechazo && (
                <div style={{ backgroundColor: '#fef2f2', border: '1px solid #fecaca', borderRadius: '10px', padding: '12px 16px', marginBottom: '20px' }}>
                    <p style={{ fontSize: '11px', color: '#dc2626', margin: '0 0 4px', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 600 }}>Motivo de rechazo</p>
                    <p style={{ fontSize: '13px', color: '#991b1b', margin: 0 }}>{pedido.motivo_rechazo}</p>
                </div>
            )}

            {/* Motivo anulación */}
            {pedido.estado === 'anulado' && pedido.motivo_anulacion && (
                <div style={{ backgroundColor: '#fef2f2', border: '1px solid #fecaca', borderRadius: '10px', padding: '12px 16px', marginBottom: '20px', display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
                    <Ban size={16} color="#dc2626" style={{ marginTop: '1px', flexShrink: 0 }} />
                    <div>
                        <p style={{ fontSize: '11px', color: '#dc2626', margin: '0 0 4px', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 600 }}>Motivo de anulación</p>
                        <p style={{ fontSize: '13px', color: '#991b1b', margin: 0 }}>{pedido.motivo_anulacion}</p>
                    </div>
                </div>
            )}

            {/* Items — modo edición */}
            {editando && (
                <div style={{ backgroundColor: '#fff', borderRadius: '12px', border: '2px solid #d97706', overflow: 'hidden', marginBottom: '20px' }}>
                    <div style={{ backgroundColor: '#fffbeb', padding: '10px 16px', borderBottom: '1px solid #fde68a', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <Pencil size={14} color="#d97706" />
                        <span style={{ fontSize: '13px', fontWeight: 600, color: '#92400e' }}>Modo edición — agrega o quita productos, modifica cantidades, precios y descuentos, luego guarda</span>
                    </div>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                        <thead>
                            <tr style={{ backgroundColor: '#fffbeb', borderBottom: '1px solid #fde68a' }}>
                                {['Producto', 'Cantidad', 'Precio unit.', 'Desc. (%)', 'Subtotal', ''].map((h, i) => (
                                    <th key={i} style={{ padding: '10px 16px', fontSize: '12px', fontWeight: 500, color: '#92400e', textAlign: i === 0 ? 'left' : 'right' }}>{h}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {itemsEdit.map((item, idx) => {
                                const precio = Math.max(0, Number(item._precio) || 0)
                                const desc = Math.min(100, Math.max(0, Number(item._descuento) || 0))
                                const cant = Math.max(0, Number(item._cantidad) || 0)
                                const subtotal = cant * precio * (1 - desc / 100)
                                const factor = Number(item.productos_terminados?.factor_conversion_2 || 1)
                                const unidad = esUM2(item)
                                    ? item.productos_terminados?.unidad_venta_2
                                    : item.productos_terminados?.unidad_medida
                                const tieneUM2Prod = Number(item.productos_terminados?.factor_conversion_2 || 0) > 1 && item.productos_terminados?.unidad_venta_2
                                return (
                                    <tr key={item._key} style={{ borderBottom: '1px solid #f3f4f6', backgroundColor: item._nuevo ? '#f0fdf4' : 'transparent' }}>
                                        <td style={{ padding: '12px 16px', fontSize: '13px', color: '#1f2937', fontWeight: 500 }}>
                                            {item.nombre_producto || item.productos_terminados?.nombre || '—'}
                                            {item.productos_terminados?.sku && (
                                                <span style={{ fontSize: '11px', color: '#9ca3af', marginLeft: '6px', fontFamily: 'monospace' }}>{item.productos_terminados.sku}</span>
                                            )}
                                            {item._nuevo && <span style={{ fontSize: '10px', color: '#16a34a', marginLeft: '6px', fontWeight: 600 }}>NUEVO</span>}
                                            {item._nuevo && tieneUM2Prod && (
                                                <div style={{ display: 'flex', gap: '4px', marginTop: '4px' }}>
                                                    {[false, true].map(um2 => (
                                                        <button key={String(um2)} type="button" onClick={() => cambiarUnidadNueva(item._key, um2)}
                                                            style={{ padding: '2px 8px', borderRadius: '10px', fontSize: '11px', cursor: 'pointer', border: '1px solid',
                                                                borderColor: esUM2(item) === um2 ? '#16a34a' : '#e5e7eb', backgroundColor: esUM2(item) === um2 ? '#dcfce7' : '#fff', color: esUM2(item) === um2 ? '#166534' : '#6b7280' }}>
                                                            {um2 ? item.productos_terminados.unidad_venta_2 : item.productos_terminados.unidad_medida}
                                                        </button>
                                                    ))}
                                                </div>
                                            )}
                                        </td>
                                        <td style={{ padding: '8px 12px', textAlign: 'right' }}>
                                            <input type="number" min="0" step="any" value={item._cantidad}
                                                onChange={e => setItemsEdit(prev => prev.map((it, i) => i === idx ? { ...it, _cantidad: e.target.value } : it))}
                                                style={{ width: '90px', padding: '6px 8px', border: '1px solid #d97706', borderRadius: '6px', fontSize: '13px', textAlign: 'right', fontWeight: 600, color: '#1f2937' }} />
                                            {unidad && <div style={{ fontSize: '11px', color: '#9ca3af', marginTop: '2px' }}>{unidad}</div>}
                                            {esUM2(item) && factor > 1 && (
                                                <div style={{ fontSize: '11px', color: '#9ca3af' }}>
                                                    = {(cant * factor).toLocaleString('es-VE', { maximumFractionDigits: 2 })} {item.productos_terminados?.unidad_medida || 'und'}
                                                </div>
                                            )}
                                        </td>
                                        <td style={{ padding: '8px 12px', textAlign: 'right' }}>
                                            <input type="number" min="0" step="0.0001" value={item._precio}
                                                onChange={e => setItemsEdit(prev => prev.map((it, i) => i === idx ? { ...it, _precio: e.target.value } : it))}
                                                style={{ width: '110px', padding: '6px 8px', border: '1px solid #d97706', borderRadius: '6px', fontSize: '13px', textAlign: 'right', fontWeight: 600, color: '#1f2937' }} />
                                        </td>
                                        <td style={{ padding: '8px 12px', textAlign: 'right' }}>
                                            <input type="number" min="0" max="100" step="0.1" value={item._descuento}
                                                onChange={e => setItemsEdit(prev => prev.map((it, i) => i === idx ? { ...it, _descuento: e.target.value } : it))}
                                                style={{ width: '70px', padding: '6px 8px', border: '1px solid #d1d5db', borderRadius: '6px', fontSize: '13px', textAlign: 'right', color: '#374151' }} />
                                        </td>
                                        <td style={{ padding: '12px 16px', fontSize: '13px', fontWeight: 600, color: '#1f2937', textAlign: 'right' }}>{fmt(subtotal)}</td>
                                        <td style={{ padding: '8px 12px', textAlign: 'right' }}>
                                            <button type="button" onClick={() => quitarLinea(item._key)} title="Quitar del pedido"
                                                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#ef4444', padding: '4px' }}>
                                                <Trash2 size={15} />
                                            </button>
                                        </td>
                                    </tr>
                                )
                            })}
                        </tbody>
                    </table>
                    <div style={{ padding: '12px 16px', borderTop: '1px solid #fde68a', display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '13px', color: '#92400e', fontWeight: 500 }}>Agregar producto:</span>
                        <FiltroCombo value="" onChange={agregarProducto}
                            options={catalogoEdit.filter(x => !itemsEdit.some(i => i.producto_id === x.id))
                                .map(x => ({ value: x.id, label: `${x.nombre}${x.sku ? ` (${x.sku})` : ''} — ${fmt(x.precio_venta)}` }))}
                            placeholder="Buscar producto…" width="360px" />
                        {eliminados.length > 0 && <span style={{ fontSize: '12px', color: '#dc2626' }}>{eliminados.length} línea(s) se quitarán al guardar</span>}
                    </div>
                    <div style={{ padding: '12px 16px', borderTop: '1px solid #fde68a', backgroundColor: '#fffbeb', display: 'flex', alignItems: 'center', gap: '12px' }}>
                        <span style={{ fontSize: '13px', color: '#92400e', fontWeight: 500 }}>Descuento global (%):</span>
                        <input type="number" min="0" max="100" step="0.1" value={descGlobalEdit}
                            onChange={e => setDescGlobalEdit(e.target.value)}
                            style={{ width: '80px', padding: '6px 8px', border: '1px solid #d1d5db', borderRadius: '6px', fontSize: '13px', textAlign: 'right' }} />
                    </div>
                </div>
            )}

            {/* Items — modo lectura */}
            {!editando && (
                <div style={{ backgroundColor: '#fff', borderRadius: '12px', border: '1px solid #e5e7eb', overflow: 'hidden', marginBottom: '20px' }}>
                    {loading ? (
                        <div style={{ padding: '24px', textAlign: 'center', color: '#9ca3af', fontSize: '14px' }}>Cargando items...</div>
                    ) : (
                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                            <thead>
                                <tr style={{ backgroundColor: '#f9fafb', borderBottom: '1px solid #e5e7eb' }}>
                                    {['Producto', esAlistado ? 'Cant. alistada' : 'Cant. pedida', tieneUM2 ? 'Cant. (2)' : null, 'Precio lista', 'Desc. item', 'Subtotal'].filter(Boolean).map((h, i) => (
                                        <th key={i} style={{ padding: '10px 16px', fontSize: '12px', fontWeight: 500, color: '#6b7280', textAlign: i === 0 ? 'left' : 'right' }}>{h}</th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {items.map((item, idx) => {
                                    // Base de la línea (sin IVA), con la convención con la que se guardó
                                    const cantUsada = cantFn(item)
                                    const cancelado = esAlistado && Number(item.cantidad_alistada) === 0
                                    const subtotal = baseLinea(item, cantUsada)
                                    return (
                                        <tr key={idx} style={{ borderBottom: '1px solid #f3f4f6', opacity: cancelado ? 0.5 : 1 }}>
                                            <td style={{ padding: '12px 16px', fontSize: '13px', color: '#1f2937', fontWeight: 500 }}>
                                                {item.nombre_producto || item.productos_terminados?.nombre || '—'}
                                                {item.productos_terminados?.sku && (
                                                    <span style={{ fontSize: '11px', color: '#9ca3af', marginLeft: '6px', fontFamily: 'monospace' }}>{item.productos_terminados.sku}</span>
                                                )}
                                                {cancelado && <span style={{ fontSize: '11px', color: '#dc2626', marginLeft: '8px', fontWeight: 600 }}>CANCELADO</span>}
                                            </td>
                                            <td style={{ padding: '12px 16px', fontSize: '13px', fontWeight: esAlistado ? 600 : 400, textAlign: 'right', color: cancelado ? '#dc2626' : esAlistado ? '#16a34a' : '#6b7280' }}>
                                                {cantPrimaria(item).toLocaleString('es-VE')}
                                            </td>
                                            {tieneUM2 && (
                                                <td style={{ padding: '12px 16px', fontSize: '13px', textAlign: 'right', color: '#6b7280' }}>
                                                    {(() => { const c2 = cantSecundaria(item); return c2 != null ? c2.toLocaleString('es-VE', { maximumFractionDigits: 2 }) : '—' })()}
                                                </td>
                                            )}
                                            <td style={{ padding: '12px 16px', fontSize: '13px', color: '#6b7280', textAlign: 'right' }}>{fmt(precioPrimario(item))}</td>
                                            <td style={{ padding: '12px 16px', fontSize: '13px', textAlign: 'right' }}>
                                                {Number(item.descuento_item || 0) > 0
                                                    ? <span style={{ color: '#16a34a', fontWeight: 500 }}>-{item.descuento_item}%</span>
                                                    : <span style={{ color: '#9ca3af' }}>—</span>}
                                            </td>
                                            <td style={{ padding: '12px 16px', fontSize: '13px', fontWeight: 600, color: '#1f2937', textAlign: 'right' }}>{cancelado ? '—' : fmt(subtotal)}</td>
                                        </tr>
                                    )
                                })}
                            </tbody>
                        </table>
                    )}
                </div>
            )}

            {/* Totales */}
            <div style={{ backgroundColor: '#f9fafb', borderRadius: '12px', border: '1px solid #e5e7eb', padding: '16px 20px', marginBottom: '20px' }}>
                {[
                    descGlobalMonto > 0 && { label: 'Subtotal bruto', valor: fmt(subtotalBruto) },
                    descGlobalMonto > 0 && { label: `Descuento global (${descGlobal}%)`, valor: `-${fmt(descGlobalMonto)}`, color: '#16a34a' },
                    { label: 'Base imponible', valor: fmt(montos.base_gravada) },
                    montos.base_exenta > 0 && { label: 'Exento', valor: fmt(montos.base_exenta) },
                    { label: 'IVA (16%)', valor: fmt(iva) },
                ].filter(Boolean).map((f, i) => (
                    <div key={i} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: f.color || '#6b7280', marginBottom: '6px' }}>
                        <span>{f.label}</span><span>{f.valor}</span>
                    </div>
                ))}
                <div style={{ height: '1px', backgroundColor: '#e5e7eb', margin: '10px 0' }} />
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '18px', fontWeight: 700, color: '#1f2937' }}>
                    <span>Total</span><span style={{ color: '#16a34a' }}>{fmt(total)}</span>
                </div>
            </div>

            {error && (
                <div style={{ backgroundColor: '#fef2f2', border: '1px solid #fecaca', borderRadius: '8px', padding: '10px 14px', fontSize: '13px', color: '#dc2626', marginBottom: '16px' }}>
                    {error}
                </div>
            )}

            {/* Acciones */}
            {pedido.estado === 'pendiente' && !editando && (
                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                    <button onClick={aprobar} disabled={procesando}
                        style={{ display: 'flex', alignItems: 'center', gap: '8px', backgroundColor: '#16a34a', color: '#fff', border: 'none', borderRadius: '8px', padding: '11px 20px', fontSize: '14px', fontWeight: 600, cursor: 'pointer', opacity: procesando ? 0.6 : 1 }}>
                        <Check size={16} /> {procesando ? 'Procesando...' : 'Aprobar pedido'}
                    </button>
                    <button onClick={() => setModalRechazo(true)} disabled={procesando}
                        style={{ display: 'flex', alignItems: 'center', gap: '8px', backgroundColor: '#fff', color: '#dc2626', border: '1px solid #fecaca', borderRadius: '8px', padding: '11px 20px', fontSize: '14px', fontWeight: 500, cursor: 'pointer' }}>
                        <X size={16} /> Rechazar
                    </button>
                    <button onClick={iniciarEdicion} disabled={procesando}
                        style={{ display: 'flex', alignItems: 'center', gap: '8px', backgroundColor: '#fff', color: '#d97706', border: '1px solid #fde68a', borderRadius: '8px', padding: '11px 20px', fontSize: '14px', fontWeight: 500, cursor: 'pointer' }}>
                        <Pencil size={16} /> Editar pedido
                    </button>
                </div>
            )}

            {editando && (
                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                    <button onClick={guardarEdicion} disabled={guardandoEdit}
                        style={{ display: 'flex', alignItems: 'center', gap: '8px', backgroundColor: '#d97706', color: '#fff', border: 'none', borderRadius: '8px', padding: '11px 20px', fontSize: '14px', fontWeight: 600, cursor: 'pointer', opacity: guardandoEdit ? 0.6 : 1 }}>
                        <Check size={16} /> {guardandoEdit ? 'Guardando...' : 'Guardar cambios'}
                    </button>
                    <button onClick={() => setEditando(false)} disabled={guardandoEdit}
                        style={{ display: 'flex', alignItems: 'center', gap: '8px', backgroundColor: '#fff', color: '#6b7280', border: '1px solid #e5e7eb', borderRadius: '8px', padding: '11px 20px', fontSize: '14px', fontWeight: 500, cursor: 'pointer' }}>
                        <X size={16} /> Cancelar edición
                    </button>
                </div>
            )}

            {pedido.estado === 'alistado' && (
                <>
                    {esContado && (
                        <div className="no-print" style={{ backgroundColor: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '10px', padding: '10px 14px', fontSize: '13px', color: '#1e40af', marginBottom: '16px' }}>
                            <strong>Cliente de contado:</strong> la nota pasa a Cuentas por Cobrar con vencimiento hoy. Registra el cobro desde CxC cuando el cliente pague, con su fecha y tasa reales.
                        </div>
                    )}

                    {/* disabled con `loading`: sin esto, hacer clic antes de que
                        carguen los ítems facturaba con `items` vacío → factura en $0
                        y sin líneas, con la mercancía igual descontada del inventario. */}
                    <button onClick={() => convertirEnFactura()} disabled={procesando || loading}
                        style={{ display: 'flex', alignItems: 'center', gap: '8px', backgroundColor: '#1d4ed8', color: '#fff', border: 'none', borderRadius: '8px', padding: '11px 24px', fontSize: '14px', fontWeight: 600, cursor: procesando || loading ? 'default' : 'pointer', opacity: procesando || loading ? 0.6 : 1 }}>
                        <ChevronRight size={16} /> {loading ? 'Cargando ítems...' : procesando ? 'Creando factura...' : 'Convertir en factura'}
                    </button>
                </>
            )}

            {/* Modal rechazo */}
            {modalRechazo && (
                <>
                    <div onClick={() => setModalRechazo(false)} style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.4)', zIndex: 40 }} />
                    <div style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', backgroundColor: '#fff', borderRadius: '16px', padding: '28px', width: '420px', zIndex: 50, boxShadow: '0 20px 60px rgba(0,0,0,0.2)' }}>
                        <h3 style={{ fontSize: '16px', fontWeight: 700, color: '#1f2937', margin: '0 0 16px' }}>Rechazar pedido</h3>
                        <label style={{ fontSize: '13px', fontWeight: 500, color: '#374151', display: 'block', marginBottom: '6px' }}>Motivo de rechazo *</label>
                        <textarea value={motivoRechazo} onChange={e => setMotivoRechazo(e.target.value)} rows={3}
                            placeholder="Explica el motivo del rechazo al vendedor..."
                            style={{ ...inputStyle, resize: 'vertical', fontFamily: 'inherit', marginBottom: '16px' }} />
                        {error && <div style={{ backgroundColor: '#fef2f2', border: '1px solid #fecaca', borderRadius: '8px', padding: '8px 12px', fontSize: '13px', color: '#dc2626', marginBottom: '12px' }}>{error}</div>}
                        <div style={{ display: 'flex', gap: '10px' }}>
                            <button onClick={() => { setModalRechazo(false); setError('') }}
                                style={{ flex: 1, padding: '10px', borderRadius: '8px', border: '1px solid #e5e7eb', backgroundColor: '#fff', color: '#374151', fontSize: '14px', cursor: 'pointer' }}>
                                Cancelar
                            </button>
                            <button onClick={rechazar} disabled={procesando}
                                style={{ flex: 1, padding: '10px', borderRadius: '8px', border: 'none', backgroundColor: '#dc2626', color: '#fff', fontSize: '14px', fontWeight: 600, cursor: 'pointer' }}>
                                {procesando ? 'Rechazando...' : 'Confirmar rechazo'}
                            </button>
                        </div>
                    </div>
                </>
            )}

        </div>
    )
}
