import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import * as XLSX from 'xlsx'
import { supabase } from '../lib/supabaseClient'
import { conTodas } from '../lib/traerTodas'
import { useAuth } from '../contexts/AuthContext'
import { X, DollarSign, CheckSquare, FileText, Ban, ChevronDown, ChevronRight, Eye } from 'lucide-react'
import SelectorFechaTasa, { useTasasFecha, hoyYMD, fmtFechaCorta, fechaAtimestamp, OPCIONES_TASA } from '../components/SelectorFechaTasa'
import { ModalEmitirNC, ModalMotivosNC } from '../components/NotasCredito'
import ModalAnularNC from '../components/ModalAnularNC'
import { sinSaldoQueCobrar } from '../lib/cobro'
import BarraBusqueda from '../components/BarraBusqueda'
import { busquedaVacia, filtrar, pasa, soloNivelCliente, agrupar, ordenGruposPor, clavesDe, leerFavoritos, guardarFavoritos } from '../lib/busqueda'
import { useOrden, ordenarFilas, useAltoBarra, ThOrden, BarraFija, estiloTarjetaTabla } from '../components/TablaOrdenable'
import { totalesGuardados, precioBaseItem, redondear2, itemAplicaIva } from '../lib/iva'
import BloqueRetencionesCobro from '../components/BloqueRetencionesCobro'
import PanelRetenciones from '../components/PanelRetenciones'
import { ModalDiferencialCambiario, PanelDiferencialCambiario } from '../components/DiferencialCambiario'
import { retencionesPorRegistrar, retencionesRegistradas, pctRetencionClientes, clienteRetiene } from '../lib/retencionesCliente'

const fmt = n => `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const fmtBs = n => `${Number(n).toLocaleString('es-VE', { minimumFractionDigits: 2 })} Bs.`
// Equivalente en USD de un cobro: parte en USD + parte en Bs convertida por su tasa.
const cobroEnUsd = (c) => Number(c.monto_usd || 0) + Number(c.monto_bs || 0) / Number(c.tasa_cambio || 1)
// { iva: true, islr: true } las retenciones ya registradas en estas filas de `cobros`
const vigentesDe = (cobros) => {
    const r = retencionesRegistradas(cobros)
    return { iva: r.iva > 0, islr: r.islr > 0 }
}

// Pago registrado en la propia fila de `ventas` (pago_usd/pago_bs), sin fila en
// `cobros`. Lo usan las ventas migradas desde el POS anterior. Las ventas de
// contado creadas por la app quedan 'pagado' sin registro de pago en ninguna
// parte: para esas el estado es el único dato disponible.
const pagoDirectoEnUsd = (v) => Number(v.pago_usd || 0) + Number(v.pago_bs || 0) / Number(v.tasa_cambio || 1)

function semaforo(fechaVenc) {
    if (!fechaVenc) return null
    const hoy = new Date(); hoy.setHours(0, 0, 0, 0)
    const venc = new Date(fechaVenc + 'T00:00:00')
    const dias = Math.ceil((venc - hoy) / 86400000)
    if (dias < 0) return { color: '#ef4444', bg: '#fef2f2', label: `Vencida ${Math.abs(dias)}d`, dot: '🔴' }
    if (dias <= 3) return { color: '#d97706', bg: '#fffbeb', label: `En ${dias}d`, dot: '🟡' }
    return { color: '#16a34a', bg: '#f0fdf4', label: `En ${dias}d`, dot: '🟢' }
}

const PAGE_SIZE = 50

// Datos del cliente que necesitan la tabla y la barra de búsqueda (docs/plan-barra-busqueda.md)
const EMBED_CLIENTE_CXC = 'clientes(nombre, rif, condicion_pago, dias_credito, contribuyente_especial, paga_indexado, cat1_id, cat2_id, cat3_id, cat4_id)'

// Tramos de vencimiento de la barra de búsqueda
const TRAMOS_VENC = [['por_vencer', 'Por vencer'], ['1_30', '1–30 días'], ['31_60', '31–60 días'], ['61_90', '61–90 días'], ['mas_90', 'Más de 90 días']]
function tramoVencimiento(fechaVenc) {
    if (!fechaVenc) return null
    const hoy = new Date(); hoy.setHours(0, 0, 0, 0)
    const dias = Math.round((hoy - new Date(fechaVenc + 'T00:00:00')) / 86400000)
    return dias <= 0 ? 'por_vencer' : dias <= 30 ? '1_30' : dias <= 60 ? '31_60' : dias <= 90 ? '61_90' : 'mas_90'
}
const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']
const etiquetaMes = (aaaamm) => { const [a, m] = aaaamm.split('-'); return `${MESES_CORTOS[Number(m) - 1]} ${a}` }
const mesCaracas = (ts) => ts ? new Date(ts).toLocaleDateString('en-CA', { timeZone: 'America/Caracas' }).slice(0, 7) : null

// Fecha corta para las columnas de la tabla (dd/mm/aa): ahorra ancho
const fmtFechaTabla = (d) => d.toLocaleDateString('es-VE', { day: '2-digit', month: '2-digit', year: '2-digit' })

// `cobros.fecha_cobro` puede venir como 'YYYY-MM-DD' (columna date) o como
// timestamp completo. La forma corta se parsea a medianoche LOCAL para que no
// se muestre el día anterior en husos negativos como el de Venezuela.
const parseFecha = (s) => new Date(String(s).length === 10 ? s + 'T00:00:00' : s)

// Días entre dos fechas contados por día calendario (no por horas), para que un
// cobro del mismo día dé 0 y uno del día siguiente dé 1 sin importar la hora.
const diasEntre = (desde, hasta) => {
    if (!desde || !hasta) return null
    const a = parseFecha(desde), b = parseFecha(hasta)
    if (isNaN(a) || isNaN(b)) return null
    const d0 = new Date(a.getFullYear(), a.getMonth(), a.getDate())
    const d1 = new Date(b.getFullYear(), b.getMonth(), b.getDate())
    return Math.round((d1 - d0) / 86400000)
}

export default function CuentasCobrar() {
    const { perfil } = useAuth()
    // Solo finanzas/administración pueden anular notas no despachadas
    const puedeAnular = ['admin', 'finanzas', 'superadmin'].includes(perfil?.rol)
    const [ventas, setVentas] = useState([])
    const [kpiData, setKpiData] = useState([])
    const [cobradoKpi, setCobradoKpi] = useState({})
    // { venta_id: { iva: true, islr: true } } retenciones ya registradas de las parciales
    const [vigentesKpi, setVigentesKpi] = useState({})
    // NC con saldo a favor (por cliente): el KPI se filtra con los atributos del cliente de la barra
    const [ncsFavor, setNcsFavor] = useState([])
    // Notas pagadas para el KPI de días promedio de pago (v_cxc_dias_pago)
    const [diasPagoData, setDiasPagoData] = useState([])
    const [loading, setLoading] = useState(true)
    // Barra de búsqueda (docs/plan-barra-busqueda.md). Favoritos en este navegador, por empresa y usuario.
    const claveFav = `mipos_busquedas_cxc_${perfil?.empresa_id}_${perfil?.id || 'yo'}`
    const [favoritos, setFavoritos] = useState(() => leerFavoritos(claveFav))
    const favInicial = favoritos.find(f => f.porDefecto) || null
    const [busq, setBusq] = useState(() => favInicial?.busqueda || busquedaVacia())
    const [favAplicado, setFavAplicado] = useState(() => favInicial?.nombre || null)
    const [gruposAbiertos, setGruposAbiertos] = useState(() => new Set())
    const [filtro, setFiltro] = useState(() => favInicial?.pestana || 'por_cobrar')
    const [modalVenta, setModalVenta] = useState(null)       // cobro individual
    const [modalMultiple, setModalMultiple] = useState(false) // cobro múltiple
    const [modalEstadoCuenta, setModalEstadoCuenta] = useState(false)
    const [modalDocumento, setModalDocumento] = useState(null)   // fila de la tabla: estado de cuenta de una nota
    const [tasas, setTasas] = useState({ tasa_bcv: 1, tasa_euro: 1, tasa_binance: 1 })
    const [clientes, setClientes] = useState([])
    const [catNombres, setCatNombres] = useState({})        // categorias_clientes id → nombre (los 4 niveles)
    const [usuariosNombres, setUsuariosNombres] = useState({})   // vendedor id → nombre
    // { venta_id: { cobrado, ultimaFecha } } — cobros de la página en un solo lote
    const [cobrosPagina, setCobrosPagina] = useState({})
    const [cobrosListos, setCobrosListos] = useState(false)
    const cobrosReq = useRef(0)
    const [seleccionadas, setSeleccionadas] = useState([]) // ids seleccionados
    const [pagina, setPagina] = useState(0)
    // Orden de la tabla: por defecto la que vence primero
    const [orden, ordenarPor] = useOrden({ col: 'vencimiento', dir: 'asc' },
        ['total', 'retenciones', 'cobrado', 'saldo', 'dias_pago', 'emision', 'ultimo_pago'])
    const [vista, setVista] = useState('cxc')
    const [ncs, setNcs] = useState([])
    const [loadingNcs, setLoadingNcs] = useState(false)
    const [filtroNcEstado, setFiltroNcEstado] = useState('todas')
    const [modalNc, setModalNc] = useState(null)
    const [modalLiquidar, setModalLiquidar] = useState(null)
    const [modalEmitirNc, setModalEmitirNc] = useState(false)
    const [modalMotivosNc, setModalMotivosNc] = useState(false)
    const [modalAnularNc, setModalAnularNc] = useState(null)   // { nc, esRechazo }
    const [aprobando, setAprobando] = useState(null)
    const [modalDiferencial, setModalDiferencial] = useState(null)   // nota a llevar a diferencial cambiario

    useEffect(() => { setPagina(0) }, [filtro, busq, orden])
    // Alto de la barra fija de filtros: los títulos de la tabla se pegan justo debajo
    const [barraRef, altoBarra] = useAltoBarra([vista])
    const [ordenNc, ordenarNc] = useOrden({ col: 'fecha', dir: 'desc' }, ['numero', 'fecha', 'monto'])
    // La pestaña de estado trae las notas; la barra filtra en el navegador
    useEffect(() => { cargar() }, [filtro])
    // Limpiar selección al cambiar filtro
    useEffect(() => { setSeleccionadas([]) }, [filtro, busq])
    // Al cambiar la agrupación, los grupos arrancan cerrados
    useEffect(() => { setGruposAbiertos(new Set()) }, [busq.agrupar.join('|')])

    useEffect(() => {
        supabase.from('clientes').select('id, nombre, cat1_id, paga_indexado')
            .eq('empresa_id', perfil.empresa_id).eq('activo', true).order('nombre')
            .then(({ data }) => setClientes(data || []))
        supabase.from('categorias_clientes').select('id, nombre')
            .eq('empresa_id', perfil.empresa_id)
            .then(({ data }) => setCatNombres(Object.fromEntries((data || []).map(c => [c.id, c.nombre]))))
        supabase.from('usuarios').select('id, nombre').eq('empresa_id', perfil.empresa_id)
            .then(({ data }) => setUsuariosNombres(Object.fromEntries((data || []).map(u => [u.id, u.nombre]))))
    }, [])

    // ── Barra de búsqueda ──
    function cambiarBusqueda(b) { setBusq(b); setFavAplicado(null) }
    function aplicarFavorito(f) {
        setFiltro(f.pestana || 'por_cobrar'); setBusq(f.busqueda || busquedaVacia()); setFavAplicado(f.nombre)
    }
    function quitarFavorito() { setBusq(busquedaVacia()); setFavAplicado(null) }
    function guardarFavorito(nombre, porDefecto) {
        const nuevo = { id: Date.now().toString(36), nombre, porDefecto, pestana: filtro, busqueda: busq }
        const lista = [...favoritos.filter(f => f.nombre !== nombre).map(f => porDefecto ? { ...f, porDefecto: false } : f), nuevo]
        setFavoritos(lista); guardarFavoritos(claveFav, lista); setFavAplicado(nombre)
    }
    function borrarFavorito(fav) {
        const lista = favoritos.filter(f => f.id !== fav.id)
        setFavoritos(lista); guardarFavoritos(claveFav, lista)
        if (favAplicado === fav.nombre) setFavAplicado(null)
    }

    async function cargar() {
        setLoading(true)
        // 'por_cobrar' = todo lo que el cliente aún debe, haya abonado o no.
        const estados = filtro === 'todos' ? ['pendiente', 'parcial', 'pagado']
            : filtro === 'por_cobrar' ? ['pendiente', 'parcial']
            : [filtro]

        // Atributos que usa la barra de búsqueda: cliente, categorías y vendedor del pedido
        const embedCli = `${EMBED_CLIENTE_CXC}, pedidos!pedido_id(vendedor_id)`

        // Se traen TODAS las notas del filtro (no solo la página) para poder
        // ordenar por cualquier columna, incluidas las calculadas (cobrado,
        // saldo, último pago). La paginación se hace en el navegador. Se pide en
        // bloques de 1000 porque la API corta cada respuesta en ese tope.
        const traerVentas = async () => {
            const filas = []
            for (let desde = 0; ; desde += 1000) {
                let q = supabase
                    .from('ventas')
                    .select(`*, ${embedCli}`)
                    .eq('empresa_id', perfil.empresa_id)
                    .in('estado_cobro', estados)
                    .order('created_at', { ascending: true })
                    .order('id', { ascending: true })
                    .range(desde, desde + 999)
                const { data, error } = await q
                if (error) throw error
                filas.push(...(data || []))
                if (!data || data.length < 1000) return filas
            }
        }

        // La tabla se resuelve y muestra de inmediato; los KPIs de cartera se
        // cargan aparte para no bloquear el render si la query pesada tarda o falla.
        try {
            const [data, { data: cfg }] = await Promise.all([
                traerVentas(),
                supabase.from('configuracion').select('clave, valor'),
            ])
            setVentas(data)
            if (cfg) {
                const m = {}; cfg.forEach(r => { m[r.clave] = Number(r.valor) })
                setTasas({ tasa_bcv: m.tasa_bcv || 1, tasa_euro: m.tasa_euro || 1, tasa_binance: m.tasa_binance || 1 })
            }
            cargarCobrosPagina(data || [])
        } catch (e) {
            console.error('Error cargando facturas CxC:', e)
        } finally {
            setLoading(false)
        }

        cargarKpis()
        cargarSaldoFavor()
        cargarDiasPago()
    }

    // Días promedio de pago: notas pagadas con sus días ya ponderados por abono
    // (vista v_cxc_dias_pago, docs/plan-dias-pago.md). Se filtra con la barra.
    async function cargarDiasPago() {
        try {
            const filas = []
            for (let desde = 0; ; desde += 1000) {
                const { data, error } = await supabase.from('v_cxc_dias_pago')
                    .select('id, cliente_id, created_at, fecha_vencimiento_pago, numero_factura, nro_referencia, oc_cliente, usuario_id, vendedor_id, total, cliente_nombre, cliente_rif, condicion_pago, contribuyente_especial, paga_indexado, cat1_id, cat2_id, cat3_id, cat4_id, tiene_retencion, monto_diferencial, monto_dinero, dias_pago, plazo_dias')
                    .eq('empresa_id', perfil.empresa_id)
                    .gt('monto_dinero', 0)
                    .order('id').range(desde, desde + 999)
                if (error) throw error
                filas.push(...(data || []))
                if (!data || data.length < 1000) break
            }
            // Forma de fila de CxC ({ v, … }) para filtrarla con los mismos campos de la barra
            setDiasPagoData(filas.map(r => ({
                v: {
                    id: r.id, cliente_id: r.cliente_id, created_at: r.created_at, fecha_vencimiento_pago: r.fecha_vencimiento_pago,
                    numero_factura: r.numero_factura, nro_referencia: r.nro_referencia, oc_cliente: r.oc_cliente,
                    usuario_id: r.usuario_id, total: r.total, pedidos: { vendedor_id: r.vendedor_id },
                    clientes: { nombre: r.cliente_nombre, rif: r.cliente_rif, condicion_pago: r.condicion_pago,
                        contribuyente_especial: r.contribuyente_especial, paga_indexado: r.paga_indexado,
                        cat1_id: r.cat1_id, cat2_id: r.cat2_id, cat3_id: r.cat3_id, cat4_id: r.cat4_id },
                },
                retRegistrada: r.tiene_retencion ? 1 : 0, diferencial: Number(r.monto_diferencial || 0), faltaComprobante: false,
                monto: Number(r.monto_dinero), dias: Number(r.dias_pago), plazo: Number(r.plazo_dias),
            })))
        } catch (e) {
            console.error('Error cargando días de pago CxC:', e)
        }
    }

    // Cobros de todas las notas cargadas, resueltos aquí: las celdas solo leen
    // del mapa, y el saldo y el "cobrado" salen de los mismos datos. Los ids van
    // en bloques de 100 en paralelo: un IN de miles de ids satura PostgREST.
    async function cargarCobrosPagina(filas) {
        // Si se cambia de filtro rápido, la respuesta anterior puede llegar
        // después: solo se aplica la del último pedido.
        const req = ++cobrosReq.current
        setCobrosListos(false)
        const ids = filas.map(v => v.id)
        if (ids.length === 0) { setCobrosPagina({}); setCobrosListos(true); return }
        const bloques = []
        for (let i = 0; i < ids.length; i += 100) bloques.push(ids.slice(i, i + 100))
        const resp = await Promise.all(bloques.map(b => supabase.from('cobros')
            .select('venta_id, monto_usd, monto_bs, tasa_cambio, fecha_cobro, created_at, retencion_id, diferencial_id, devolucion_id, metodo_usd')
            .in('venta_id', b)))
        if (req !== cobrosReq.current) return
        const data = resp.flatMap(r => r.data || [])
        const m = {}
        ;(data || []).forEach(c => {
            const acc = m[c.venta_id] || (m[c.venta_id] = { cobrado: 0, ultimaFecha: null, retenido: 0, vigentes: {}, diferencial: 0, bs: 0 })
            // El diferencial cambiario llevado a pérdida no es dinero cobrado: va aparte
            // (docs/plan-diferencial-cambiario.md)
            if (c.diferencial_id) { acc.diferencial += Number(c.monto_usd || 0); return }
            // Bs. de dinero recibidos: habilitan el botón de diferencial cambiario
            if (!c.devolucion_id && !c.retencion_id) acc.bs += Number(c.monto_bs || 0)
            // La retención del cliente es abono, pero va en su propia columna
            if (c.retencion_id) {
                acc.retenido += Number(c.monto_usd || 0)
                acc.vigentes[c.metodo_usd === 'retencion_islr' ? 'islr' : 'iva'] = true
                return
            }
            acc.cobrado += cobroEnUsd(c)
            // fecha_cobro es la fecha real del pago; created_at cubre los cobros
            // viejos registrados antes de que se guardara la fecha.
            const f = c.fecha_cobro || c.created_at
            if (f && (!acc.ultimaFecha || parseFecha(f) > parseFecha(acc.ultimaFecha))) acc.ultimaFecha = f
        })
        setCobrosPagina(m)
        setCobrosListos(true)
    }

    // KPIs de cartera (pendiente + parcial), independientes del filtro de pestaña.
    // Respetan todos los filtros de la barra de búsqueda (se aplican en el
    // navegador, más abajo). Se corre fuera de cargar() para no bloquear la tabla.
    async function cargarKpis() {
        try {
            // Montos de la nota (retención por registrar) y los atributos que filtra la barra
            const kpiSelect = 'id, numero_factura, nro_referencia, oc_cliente, usuario_id, total, subtotal, base_gravada, base_exenta, iva, estado_cobro, fecha_vencimiento_pago, cliente_id, created_at, '
                + `${EMBED_CLIENTE_CXC}, pedidos!pedido_id(vendedor_id)`
            const { data: kpi } = await conTodas(() => supabase
                .from('ventas')
                .select(kpiSelect)
                .eq('empresa_id', perfil.empresa_id)
                .in('estado_cobro', ['pendiente', 'parcial']).order('id'))
            if (!kpi) return
            setKpiData(kpi)

            // Solo las facturas 'parcial' tienen cobros; las 'pendiente' aportan
            // saldo completo. Limitar el .in() a las parciales evita un IN de miles
            // de IDs que satura PostgREST y cuelga la carga.
            const parcialIds = kpi.filter(v => v.estado_cobro === 'parcial').map(v => v.id)
            if (parcialIds.length === 0) { setCobradoKpi({}); setVigentesKpi({}); return }
            const { data: kpiCobros } = await supabase
                .from('cobros').select('venta_id, monto_usd, monto_bs, tasa_cambio, retencion_id, metodo_usd').in('venta_id', parcialIds)
            const m = {}, vig = {}
            kpiCobros?.forEach(c => {
                m[c.venta_id] = (m[c.venta_id] || 0) + cobroEnUsd(c)
                if (c.retencion_id) (vig[c.venta_id] = vig[c.venta_id] || {})[c.metodo_usd === 'retencion_islr' ? 'islr' : 'iva'] = true
            })
            setCobradoKpi(m)
            setVigentesKpi(vig)
        } catch (e) {
            console.error('Error cargando KPIs de cartera CxC:', e)
        }
    }

    // Crédito del cliente aún sin aplicar: NC vivas menos lo ya descontado de
    // facturas. Es deuda negativa — sin esto, una NC emitida por más de lo que
    // el cliente debe deja plata que no figura en ningún lado hasta que alguien
    // cobre otra factura.
    // Aprobar una NC en revisión la convierte en crédito aplicable. El rechazo
    // no vive aquí: reutiliza el motor de anulación, porque rechazar es revertir.
    async function aprobarNc(nc) {
        setAprobando(nc.id)
        const { data: { user } } = await supabase.auth.getUser()
        const { error } = await supabase.from('devoluciones').update({
            estado_nc: 'pendiente',
            aprobada_por: user.id,
            fecha_aprobacion: new Date().toISOString(),
        }).eq('id', nc.id)
        setAprobando(null)
        if (!error) { cargarNcs(); cargarSaldoFavor() }
    }

    async function cargarSaldoFavor() {
        try {
            // Con los datos del cliente: la barra filtra este KPI por sus atributos (cliente, categorías…)
            const { data: ncs } = await supabase.from('devoluciones')
                .select(`id, monto_devuelto, estado_nc, cliente_id, ${EMBED_CLIENTE_CXC}`)
                .eq('empresa_id', perfil.empresa_id)
                .eq('genera_credito', true)
                .in('estado_nc', ['pendiente', 'parcial'])
            if (!ncs?.length) { setNcsFavor([]); return }

            // Solo las 'parcial' tienen aplicaciones; acotar el .in() a ellas evita
            // un IN gigante, igual que con las facturas parciales de arriba.
            const parciales = ncs.filter(n => n.estado_nc === 'parcial').map(n => n.id)
            let aplicado = {}
            if (parciales.length) {
                const { data: aplic } = await supabase.from('cobros')
                    .select('devolucion_id, monto_usd').in('devolucion_id', parciales)
                aplic?.forEach(a => {
                    aplicado[a.devolucion_id] = (aplicado[a.devolucion_id] || 0) + Number(a.monto_usd || 0)
                })
            }

            // Forma de fila de CxC ({ v }) para filtrarla con la misma configuración de la barra
            setNcsFavor(ncs.map(n => ({
                v: { cliente_id: n.cliente_id, clientes: n.clientes },
                saldo: Math.max(0, Number(n.monto_devuelto || 0) - (aplicado[n.id] || 0)),
            })))
        } catch (e) {
            console.error('Error cargando saldo a favor:', e)
        }
    }

    async function cargarNcs() {
        setLoadingNcs(true)
        let q = supabase.from('devoluciones')
            .select('id, numero_nc, monto_devuelto, subtotal, iva, estado_nc, genera_credito, tipo_devolucion, origen, es_total, motivo, referencia_fiscal, fecha_emision, created_at, cliente_id, venta_id, afecta_inventario, almacen_id, motivo_anulacion, nota_liquidacion, fecha_liquidacion, clientes(nombre), ventas(numero_factura, nro_referencia)')
            .eq('empresa_id', perfil.empresa_id)
            .order('created_at', { ascending: false })
        // Las notas sin crédito (reposición de mercancía) no llevan N° de NC ni
        // rebajan deuda, pero se listan igual: ocultas, nadie podía encontrarlas.
        if (filtroNcEstado === 'liquidada') q = q.in('estado_nc', ['reembolsada', 'anulada'])
        // "Disponibles" son las que aún tienen saldo: nunca aplicadas o aplicadas
        // en parte a otra factura.
        else if (filtroNcEstado === 'disponible') q = q.eq('genera_credito', true).in('estado_nc', ['pendiente', 'parcial'])
        else if (filtroNcEstado === 'sin_credito') q = q.eq('genera_credito', false).neq('estado_nc', 'anulada')
        else if (filtroNcEstado !== 'todas') q = q.eq('estado_nc', filtroNcEstado)
        const { data } = await q
        setNcs(data || [])
        setLoadingNcs(false)
    }
    useEffect(() => { if (vista === 'nc') cargarNcs() }, [vista, filtroNcEstado])

    // Lógica de selección múltiple
    const ventasSeleccionables = ventas.filter(v => v.estado_cobro !== 'pagado')
    const clienteSeleccionado = seleccionadas.length > 0
        ? ventas.find(v => v.id === seleccionadas[0])?.cliente_id
        : null
    const ventasSeleccionadasObj = ventas.filter(v => seleccionadas.includes(v.id))
    // Lo que se va a cobrar: saldo de cada nota neto de su retención (filasCxc, más abajo)
    const totalSeleccionadoDe = (filas) => filas.filter(f => seleccionadas.includes(f.v.id)).reduce((s, f) => s + f.saldo, 0)

    function toggleSeleccion(venta) {
        if (venta.estado_cobro === 'pagado') return
        setSeleccionadas(prev => {
            if (prev.includes(venta.id)) return prev.filter(id => id !== venta.id)
            // Solo del mismo cliente
            if (clienteSeleccionado && venta.cliente_id !== clienteSeleccionado) return prev
            return [...prev, venta.id]
        })
    }

    const pctRet = pctRetencionClientes(perfil?.empresas)
    const hayRetClientes = pctRet.iva > 0 || pctRet.islr > 0
    // Pestaña de diferencial cambiario: solo si algún cliente no paga indexado
    const hayNoIndexados = puedeAnular && clientes.some(c => c.paga_indexado === false)

    // ─── Campos de la barra de búsqueda (docs/plan-barra-busqueda.md) ───
    // Cada fila es { v: venta con clientes y pedidos, faltaComprobante, retRegistrada, diferencial, … }.
    // nivelCliente = atributo del cliente: también filtra el saldo a favor (NC).
    const nombreCliente = (id, f) => f?.v?.clientes?.nombre || clientes.find(c => c.id === id)?.nombre || 'Cliente'
    const camposBusqueda = [
        { campo: 'cliente', etiqueta: 'Cliente', valor: f => f.v.cliente_id, etiquetaValor: nombreCliente, texto: f => f.v.clientes?.nombre,
            filtrable: true, agrupable: true, buscable: true, comun: true, nivelCliente: true },
        { campo: 'cat1', etiqueta: 'Categoría 1', valor: f => f.v.clientes?.cat1_id, etiquetaValor: k => catNombres[k] || 'Categoría',
            filtrable: true, agrupable: true, comun: true, nivelCliente: true },
        { campo: 'vendedor', etiqueta: 'Vendedor', valor: f => f.v.pedidos?.vendedor_id || f.v.usuario_id, etiquetaValor: k => usuariosNombres[k] || 'Usuario',
            filtrable: true, agrupable: true, comun: true },
        { campo: 'vencimiento', etiqueta: 'Vencimiento', valor: f => tramoVencimiento(f.v.fecha_vencimiento_pago),
            etiquetaValor: k => (TRAMOS_VENC.find(t => t[0] === k) || [k, k])[1], orden: TRAMOS_VENC.map(t => t[0]),
            filtrable: true, agrupable: true, comun: true },
        ...[2, 3, 4].map(n => ({ campo: `cat${n}`, etiqueta: `Categoría ${n}`, valor: f => f.v.clientes?.[`cat${n}_id`],
            etiquetaValor: k => catNombres[k] || 'Categoría', filtrable: true, agrupable: true, nivelCliente: true })),
        { campo: 'condicion', etiqueta: 'Condición de pago', valor: f => f.v.clientes?.condicion_pago,
            etiquetaValor: k => ({ contado: 'Contado', credito: 'Crédito' }[k] || k), filtrable: true, agrupable: true, nivelCliente: true },
        { campo: 'mes', etiqueta: 'Mes de emisión', valor: f => mesCaracas(f.v.created_at), etiquetaValor: etiquetaMes, orden: 'valor_desc',
            filtrable: true, agrupable: true },
        { campo: 'contribuyente', etiqueta: 'Contribuyente especial', valor: f => f.v.clientes?.contribuyente_especial ? 'si' : 'no',
            etiquetaValor: k => k === 'si' ? 'Sí' : 'No', orden: ['si', 'no'], filtrable: true, nivelCliente: true },
        ...(hayRetClientes ? [{ campo: 'retencion', etiqueta: 'Retención', orden: ['falta', 'registrada'],
            valor: f => f.faltaComprobante ? 'falta' : f.retRegistrada > 0 ? 'registrada' : null,
            etiquetaValor: k => ({ falta: 'Falta comprobante', registrada: 'Con retención registrada' }[k] || k), filtrable: true }] : []),
        { campo: 'diferencial', etiqueta: 'Diferencial cambiario', valor: f => f.diferencial > 0.005 ? 'si' : null,
            etiquetaValor: () => 'Con diferencial cambiario', filtrable: true },
        // Solo búsqueda por texto
        { campo: 'nota', etiqueta: 'N° de nota', valor: f => f.v.numero_factura, texto: f => f.v.numero_factura, buscable: true },
        { campo: 'factura', etiqueta: 'Factura', valor: f => f.v.nro_referencia, texto: f => f.v.nro_referencia, buscable: true },
        { campo: 'oc', etiqueta: 'O/C del cliente', valor: f => f.v.oc_cliente, texto: f => f.v.oc_cliente, buscable: true },
        { campo: 'rif', etiqueta: 'RIF', valor: f => f.v.clientes?.rif, texto: f => f.v.clientes?.rif, buscable: true },
    ]

    // ─── Métricas de cartera (pendiente + parcial, con los filtros de la barra) ───
    const hoyKpi = new Date()
    // Neto de la retención por registrar: es lo que de verdad se le cobrará al cliente
    const saldoKpi = (v) => Math.max(0, Number(v.total || 0) - (cobradoKpi[v.id] || 0)
        - retencionesPorRegistrar(v, perfil?.empresas, vigentesKpi[v.id]).total)
    const esVencidaKpi = (v) => v.fecha_vencimiento_pago && new Date(v.fecha_vencimiento_pago) < hoyKpi
    // Las notas pendientes con la forma de fila de la barra (las que tienen diferencial ya están pagadas)
    const kpiVisibles = filtrar(kpiData.map(v => {
        const retPend = retencionesPorRegistrar(v, perfil?.empresas, vigentesKpi[v.id]).total
        return { v, retRegistrada: vigentesKpi[v.id] ? 1 : 0, diferencial: 0, faltaComprobante: retPend > 0 && saldoKpi(v) <= 0.01 }
    }), busq, camposBusqueda).map(f => f.v)
    const saldoFavor = filtrar(ncsFavor, soloNivelCliente(busq, camposBusqueda), camposBusqueda).reduce((s, n) => s + n.saldo, 0)

    const totalPendiente = kpiVisibles.reduce((s, v) => s + saldoKpi(v), 0)
    const valorVencido = kpiVisibles.filter(esVencidaKpi).reduce((s, v) => s + saldoKpi(v), 0)
    const valorPorVencer = kpiVisibles.filter(v => !esVencidaKpi(v)).reduce((s, v) => s + saldoKpi(v), 0)
    // Puede quedar negativa: el cliente tiene más crédito que deuda.
    const deudaNeta = totalPendiente - saldoFavor
    const pctVencido = totalPendiente > 0 ? (valorVencido / totalPendiente) * 100 : 0
    const pctPorVencer = totalPendiente > 0 ? (valorPorVencer / totalPendiente) * 100 : 0

    // Días calle ponderado: Σ((hoy - emisión) * saldo) / Σ saldo. Pondera por el
    // saldo pendiente (para parciales, solo el valor aún por cobrar).
    const diasCalleNum = kpiVisibles.reduce((s, v) => {
        const dias = Math.max(0, Math.floor((hoyKpi - new Date(v.created_at)) / 86400000))
        return s + dias * saldoKpi(v)
    }, 0)
    const diasCalle = totalPendiente > 0 ? (diasCalleNum / totalPendiente).toFixed(1) : '0.0'

    // Días promedio de pago (notas pagadas, solo dinero): ponderado por monto y simple,
    // y atraso contra el plazo de cada nota. Sin filtro de mes: últimos 12 meses.
    const desdeDiasPago = new Date(hoyKpi); desdeDiasPago.setFullYear(desdeDiasPago.getFullYear() - 1)
    const pagadasVisibles = filtrar(busq.filtros.mes?.length ? diasPagoData
        : diasPagoData.filter(f => new Date(f.v.created_at) >= desdeDiasPago), busq, camposBusqueda)
    const montoPagadas = pagadasVisibles.reduce((s, f) => s + f.monto, 0)
    const pond = (fn) => montoPagadas > 0 ? pagadasVisibles.reduce((s, f) => s + fn(f) * f.monto, 0) / montoPagadas : 0
    const simple = (fn) => pagadasVisibles.length ? pagadasVisibles.reduce((s, f) => s + fn(f), 0) / pagadasVisibles.length : 0
    const diasPagoPond = pond(f => f.dias), diasPagoSimple = simple(f => f.dias)
    const atrasoPond = pond(f => f.dias - f.plazo), atrasoSimple = simple(f => f.dias - f.plazo)
    const plazoPond = pond(f => f.plazo)
    const fmtDias = (n) => `${n.toFixed(1)} d`
    const fmtAtraso = (n) => `${n > 0.05 ? '+' : n < -0.05 ? '−' : ''}${Math.abs(n).toFixed(1)} d`
    const ventanaDiasPago = busq.filtros.mes?.length ? 'meses filtrados' : 'últimos 12 meses'
    const mostrarCheckboxes = ['por_cobrar', 'pendiente', 'parcial'].includes(filtro)
    // En Pendientes no hay pagos todavía: las columnas de pago irían siempre vacías
    const mostrarColsPago = filtro !== 'pendiente'

    // Filas con los valores calculados, para mostrarlas y para ordenar por ellos
    const filasCxc = ventas.map(v => {
        const cob = cobrosPagina[v.id]
        const esPagada = v.estado_cobro === 'pagado'
        // Lo efectivamente cobrado = abonos en `cobros` + pago directo en la
        // venta. Si la factura está 'pagado' pero no hay ningún registro (ventas
        // de contado), se muestra el total: el estado dice que se cobró completa
        // y su saldo es 0.
        const cobradoReg = (cob?.cobrado || 0) + pagoDirectoEnUsd(v)
        // Retenciones del cliente: registradas + por registrar (estimada con el %
        // vigente de la empresa) — docs/plan-retenciones-clientes.md
        const retRegistrada = cob?.retenido || 0
        const retPendiente = esPagada ? 0 : retencionesPorRegistrar(v, perfil?.empresas, cob?.vigentes).total
        // Saldo llevado a pérdida por diferencial cambiario: ni cobrado ni deuda
        const diferencial = cob?.diferencial || 0
        const cobrado = esPagada ? Math.max(cobradoReg, v.total - retRegistrada - diferencial) : cobradoReg
        const saldo = esPagada ? 0 : Math.max(0, v.total - retRegistrada - retPendiente - diferencial - cobrado)
        return {
            v, cob, cobrado, retRegistrada, retPendiente, diferencial,
            // Botón "Diferencial cambiario": cliente que no paga indexado, con pagos
            // en Bs. y saldo. La base revisa lo mismo (registrar_diferencial_cambiario).
            puedeDiferencial: puedeAnular && !esPagada && v.clientes?.paga_indexado === false
                && (cob?.bs || 0) > 0 && v.total - retRegistrada - diferencial - cobradoReg > 0.01,
            retenciones: retRegistrada + retPendiente,
            saldo,
            // El dinero ya cubrió su parte y solo falta registrar la retención
            faltaComprobante: !esPagada && retPendiente > 0 && saldo <= 0.01,
            // Días que tardó en pagarse: emisión → último cobro
            diasPago: diasEntre(v.created_at, cob?.ultimaFecha),
        }
    })
    // La barra filtra las notas de la pestaña; los conteos del panel se hacen sobre todas (filasCxc)
    const filasBusqueda = filtrar(filasCxc, busq, camposBusqueda)
    const filasOrdenadas = ordenarFilas(filasBusqueda, {
        nota: f => f.v.numero_factura,
        factura: f => f.v.nro_referencia,
        cliente: f => f.v.clientes?.nombre,
        emision: f => f.v.created_at,
        ultimo_pago: f => f.cob?.ultimaFecha ? parseFecha(f.cob.ultimaFecha).getTime() : null,
        dias_pago: f => f.diasPago,
        vencimiento: f => f.v.fecha_vencimiento_pago,
        total: f => Number(f.v.total || 0),
        retenciones: f => f.retenciones,
        cobrado: f => f.cobrado,
        saldo: f => f.saldo,
        estado: f => f.v.estado_cobro,
    }, orden)
    const totalRegistros = filasOrdenadas.length
    const filasPagina = filasOrdenadas.slice(pagina * PAGE_SIZE, (pagina + 1) * PAGE_SIZE)

    // Agrupado: árbol de grupos con subtotales, ordenados por saldo (mayor primero). Sin paginación.
    const agrupado = busq.agrupar.length > 0
    const sumarFilas = fs => fs.reduce((s, f) => ({
        total: s.total + Number(f.v.total || 0), retenciones: s.retenciones + f.retenciones,
        cobrado: s.cobrado + f.cobrado, saldo: s.saldo + f.saldo,
    }), { total: 0, retenciones: 0, cobrado: 0, saldo: 0 })
    const arbolGrupos = agrupado
        ? agrupar(filasOrdenadas, busq.agrupar, camposBusqueda, sumarFilas, ordenGruposPor(camposBusqueda, 'saldo'))
        : null
    const alternarGrupo = clave => setGruposAbiertos(s => { const n = new Set(s); n.has(clave) ? n.delete(clave) : n.add(clave); return n })
    // Estado de cuenta: con un solo cliente en la barra
    const clienteUnico = busq.filtros.cliente?.length === 1 ? busq.filtros.cliente[0] : null
    const columnasCxc = [
        { key: 'chk', label: mostrarCheckboxes ? '☑' : '' },
        { key: 'dot', label: '' },
        { key: 'nota', label: 'NE', orden: true, angosta: true },
        { key: 'factura', label: 'Factura', orden: true },
        { key: 'cliente', label: 'Cliente', orden: true },
        { key: 'emision', label: 'Emisión', orden: true, angosta: true },
        ...(mostrarColsPago ? [
            { key: 'ultimo_pago', label: 'Últ. pago', orden: true, angosta: true },
            { key: 'dias_pago', label: 'Días', orden: true, angosta: true },
        ] : []),
        { key: 'vencimiento', label: 'Vence', orden: true, angosta: true },
        { key: 'total', label: 'Total', orden: true },
        // Solo en empresas cuyos clientes retienen (Administración → Configuración)
        ...(hayRetClientes ? [{ key: 'retenciones', label: 'Ret.', orden: true, angosta: true }] : []),
        { key: 'cobrado', label: 'Cobrado', orden: true },
        { key: 'saldo', label: 'Saldo', orden: true },
        { key: 'estado', label: 'Estado', orden: true },
        { key: 'acc', label: '' },
    ]

    // Fila de grupo: nombre, cantidad de notas y subtotales bajo Total / Ret. / Cobrado / Saldo.
    // Se lee, no tiene acciones; clic para abrir o cerrar.
    const idxColTotal = columnasCxc.findIndex(c => c.key === 'total')
    const FONDO_NIVEL = ['#eef2f7', '#f4f6fa', '#f9fafb']
    const renderGrupos = (grupos, nivel) => grupos.flatMap(g => {
        const abierto = gruposAbiertos.has(g.clave)
        const sub = c => !cobrosListos && c !== 'total' ? '—'
            : c === 'total' ? fmt(g.sumas.total)
            : c === 'retenciones' ? (g.sumas.retenciones > 0.005 ? fmt(g.sumas.retenciones) : '—')
            : c === 'cobrado' ? fmt(g.sumas.cobrado)
            : c === 'saldo' ? fmt(g.sumas.saldo) : ''
        const fila = (
            <tr key={g.clave} onClick={() => alternarGrupo(g.clave)} aria-expanded={abierto}
                style={{ cursor: 'pointer', backgroundColor: FONDO_NIVEL[nivel] || FONDO_NIVEL[2], borderBottom: '1px solid #e5e7eb' }}>
                <td colSpan={idxColTotal} style={{ padding: `10px 14px 10px ${14 + nivel * 22}px`, fontSize: '13px', fontWeight: 600, color: '#0F1F3D' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        {abierto ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                        {g.etiqueta}
                        <span style={{ fontWeight: 400, color: '#6b7280', fontSize: '12px' }}>· {g.n} {g.n === 1 ? 'nota' : 'notas'}</span>
                    </span>
                </td>
                {columnasCxc.slice(idxColTotal).map(c => (
                    <td key={c.key} style={{ padding: '10px 14px', fontSize: '13px', fontWeight: 600, whiteSpace: 'nowrap',
                        color: c.key === 'saldo' ? (g.sumas.saldo > 0.01 ? '#ef4444' : '#16a34a') : c.key === 'cobrado' ? '#16a34a' : c.key === 'retenciones' ? '#4338ca' : '#1f2937' }}>
                        {sub(c.key)}
                    </td>
                ))}
            </tr>
        )
        if (!abierto) return [fila]
        return [fila, ...(g.hijos ? renderGrupos(g.hijos, nivel + 1) : g.filas.map(renderFila))]
    })

    // Una nota de la tabla (también dentro de un grupo)
    const renderFila = (fila) => {
        const { v, cob, cobrado, saldo: saldoFila, diasPago, retRegistrada, retPendiente, faltaComprobante, diferencial, puedeDiferencial } = fila
        const sem = semaforo(v.fecha_vencimiento_pago)
        const seleccionada = seleccionadas.includes(v.id)
        const deshabilitada = v.estado_cobro === 'pagado' ||
            (clienteSeleccionado && v.cliente_id !== clienteSeleccionado && !seleccionada)
        return (
            <tr key={v.id} style={{ borderBottom: '1px solid #f3f4f6', backgroundColor: seleccionada ? '#eff6ff' : sem?.bg || 'transparent', opacity: deshabilitada && mostrarCheckboxes ? 0.45 : 1, outline: seleccionada ? '2px solid #1d4ed8' : 'none', outlineOffset: '-2px' }}>
                <td style={{ padding: '12px 8px 12px 14px' }}>
                    {mostrarCheckboxes && v.estado_cobro !== 'pagado' && (
                        <input type="checkbox" checked={seleccionada}
                            disabled={deshabilitada && !seleccionada}
                            onChange={() => toggleSeleccion(v)}
                            style={{ width: '16px', height: '16px', cursor: deshabilitada && !seleccionada ? 'not-allowed' : 'pointer', accentColor: '#1d4ed8' }} />
                    )}
                </td>
                <td style={{ padding: '12px 8px 12px 0', fontSize: '18px' }}>{sem?.dot || '⚪'}</td>
                <td style={{ padding: '12px 8px', fontSize: '12px', fontFamily: 'monospace', color: '#374151', whiteSpace: 'nowrap' }}>{v.numero_factura}</td>
                {/* "Factura" = ventas.nro_referencia, la Ref que se carga en Ventas → ver nota */}
                <td style={{ padding: '12px 14px', fontSize: '13px', fontFamily: 'monospace', color: v.nro_referencia ? '#374151' : '#d1d5db' }}>{v.nro_referencia || '—'}</td>
                <td style={{ padding: '12px 14px', fontSize: '13px', fontWeight: 500, color: '#1f2937' }}>{v.clientes?.nombre || '—'}</td>
                <td style={{ padding: '12px 8px', fontSize: '12px', color: '#6b7280', whiteSpace: 'nowrap' }}>{fmtFechaTabla(new Date(v.created_at))}</td>
                {mostrarColsPago && (
                    <>
                        <td style={{ padding: '12px 8px', fontSize: '12px', whiteSpace: 'nowrap', color: cob?.ultimaFecha ? '#374151' : '#d1d5db' }}>
                            {cob?.ultimaFecha ? fmtFechaTabla(parseFecha(cob.ultimaFecha)) : '—'}
                        </td>
                        <td style={{ padding: '12px 8px', fontSize: '12px', whiteSpace: 'nowrap', color: diasPago != null ? '#374151' : '#d1d5db' }}>
                            {diasPago != null ? `${diasPago} d` : '—'}
                        </td>
                    </>
                )}
                <td style={{ padding: '12px 8px', whiteSpace: 'nowrap' }}
                    title={v.fecha_vencimiento_pago ? `Vence el ${fmtFechaTabla(new Date(v.fecha_vencimiento_pago + 'T00:00:00'))}` : undefined}>
                    {sem ? <span style={{ fontSize: '12px', fontWeight: 500, color: sem.color }}>{sem.label}</span>
                        : <span style={{ fontSize: '12px', color: '#9ca3af' }}>—</span>}
                </td>
                <td style={{ padding: '12px 14px', fontSize: '13px', fontWeight: 600, color: '#1f2937' }}>{fmt(v.total)}</td>
                {hayRetClientes && (
                    <td style={{ padding: '12px 8px', fontSize: '12px', whiteSpace: 'nowrap' }}
                        title={retPendiente > 0
                            ? `${retRegistrada > 0 ? `Registrada ${fmt(retRegistrada)} · ` : ''}Por registrar ${fmt(retPendiente)} (estimada con el % de la empresa)`
                            : retRegistrada > 0 ? 'Registrada' : undefined}>
                        {!cobrosListos ? '—'
                            : retRegistrada + retPendiente < 0.005 ? <span style={{ color: '#d1d5db' }}>—</span>
                            // Gris itálica = todavía por registrar (estimada)
                            : <span style={retPendiente > 0 ? { color: '#818cf8', fontStyle: 'italic' } : { color: '#4338ca' }}>
                                {fmt(retRegistrada + retPendiente)}
                            </span>}
                    </td>
                )}
                <td style={{ padding: '12px 14px', fontSize: '13px', color: '#16a34a' }}>
                    {cobrosListos ? fmt(cobrado) : '—'}
                </td>
                <td style={{ padding: '12px 14px', fontSize: '13px', fontWeight: 600, color: '#ef4444' }}>
                    {!cobrosListos ? '—'
                        : faltaComprobante ? <span style={{ color: '#4338ca', fontSize: '12px', fontWeight: 500, whiteSpace: 'nowrap' }}>Falta comprobante</span>
                        : saldoFila > 0.01 ? fmt(saldoFila)
                        : <span style={{ color: '#16a34a' }}>✓ Pagado</span>}
                    {cobrosListos && diferencial > 0.005 && (
                        <div title="Saldo llevado a pérdida por diferencial cambiario" style={{ fontSize: '11px', fontWeight: 500, color: '#b45309', whiteSpace: 'nowrap' }}>
                            Dif. camb. {fmt(diferencial)}
                        </div>
                    )}
                </td>
                <td style={{ padding: '12px 14px' }}><BadgeCobro estado={v.estado_cobro} /></td>
                <td style={{ padding: '12px 14px' }}>
                    <div style={{ display: 'flex', gap: '6px' }}>
                        <button onClick={() => setModalDocumento(fila)} disabled={!cobrosListos}
                            title="Estado de cuenta de la nota (imprimible / PDF)"
                            style={{ display: 'flex', alignItems: 'center', gap: '4px', backgroundColor: '#fff', color: '#374151', border: '1px solid #d1d5db', borderRadius: '6px', padding: '5px 10px', fontSize: '12px', fontWeight: 500, cursor: cobrosListos ? 'pointer' : 'wait', whiteSpace: 'nowrap' }}>
                            <Eye size={12} /> Ver
                        </button>
                        {v.estado_cobro !== 'pagado' && (
                            <button onClick={() => setModalVenta(v)}
                                style={{ display: 'flex', alignItems: 'center', gap: '4px', backgroundColor: '#16a34a', color: '#fff', border: 'none', borderRadius: '6px', padding: '5px 10px', fontSize: '12px', fontWeight: 500, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                                <DollarSign size={12} /> Cobrar
                            </button>
                        )}
                        {cobrosListos && puedeDiferencial && (
                            <button onClick={() => setModalDiferencial(v)}
                                title="Llevar el saldo a pérdida por diferencial cambiario"
                                style={{ backgroundColor: '#fff', color: '#b45309', border: '1px solid #fcd34d', borderRadius: '6px', padding: '5px 10px', fontSize: '12px', fontWeight: 500, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                                Dif. cambiario
                            </button>
                        )}
                    </div>
                </td>
            </tr>
        )
    }

    return (
        <div style={{ padding: '24px' }}>
            {/* Header con tabs de vista */}
            <div style={{ marginBottom: '24px', display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between' }}>
                <div>
                    <h1 style={{ fontSize: '20px', fontWeight: 600, color: '#1f2937', margin: 0 }}>Cuentas por cobrar</h1>
                    <p style={{ fontSize: '13px', color: '#6b7280', margin: '4px 0 0' }}>
                        {vista === 'cxc' ? 'Seguimiento de facturas a crédito'
                            : vista === 'nc' ? 'Historial de notas de crédito emitidas'
                            : vista === 'retenciones' ? 'Retenciones de IVA e ISLR que nos hicieron los clientes'
                            : vista === 'diferencial' ? 'Saldos llevados a pérdida porque el cliente pagó los bolívares sin indexar'
                            : 'Anular notas de entrega facturadas que no serán despachadas'}
                    </p>
                </div>
                <div style={{ display: 'flex', gap: '4px', backgroundColor: '#f3f4f6', borderRadius: '10px', padding: '4px' }}>
                    {[['cxc', 'Facturas CxC'], ['nc', 'Notas de Crédito'],
                      // Retenciones de clientes: solo si la empresa configuró el %
                      ...(hayRetClientes ? [['retenciones', 'Retenciones']] : []),
                      ...(hayNoIndexados ? [['diferencial', 'Dif. cambiario']] : []),
                      ...(puedeAnular ? [['anular', 'Anular NE']] : [])].map(([v, lbl]) => (
                        <button key={v} onClick={() => setVista(v)}
                            style={{ padding: '7px 18px', borderRadius: '8px', fontSize: '13px', fontWeight: 500, border: 'none', cursor: 'pointer', transition: 'all 0.15s', backgroundColor: vista === v ? '#fff' : 'transparent', color: vista === v ? '#1f2937' : '#6b7280', boxShadow: vista === v ? '0 1px 3px rgba(0,0,0,0.1)' : 'none' }}>
                            {lbl}
                        </button>
                    ))}
                </div>
            </div>

            {/* ─── Vista CxC ─── */}
            {vista === 'cxc' && (<>
                {/* KPI */}
                {/* Fila 1: montos de la cartera. Fila 2: cantidades y días. */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: '16px', marginBottom: '24px' }}>
                    {[
                        { label: 'Total pendiente', valor: fmt(totalPendiente), sub: fmtBs(totalPendiente * tasas.tasa_bcv), color: '#1f2937' },
                        { label: 'Saldo a favor (NC)', valor: fmt(saldoFavor), sub: saldoFavor > 0.01 ? 'crédito del cliente sin aplicar' : 'sin notas de crédito vivas', color: '#d97706' },
                        { label: 'Deuda neta', valor: fmt(deudaNeta), sub: 'pendiente menos crédito', color: deudaNeta > 0 ? '#1f2937' : '#16a34a' },
                        { label: 'Valor vencido', valor: fmt(valorVencido), pct: `${pctVencido.toFixed(0)}%`, sub: fmtBs(valorVencido * tasas.tasa_bcv), color: '#ef4444' },
                        { label: 'Valor por vencer', valor: fmt(valorPorVencer), pct: `${pctPorVencer.toFixed(0)}%`, sub: fmtBs(valorPorVencer * tasas.tasa_bcv), color: '#16a34a' },
                        { label: 'Facturas vencidas', valor: kpiVisibles.filter(esVencidaKpi).length, sub: 'requieren atención', color: '#ef4444' },
                        { label: 'Facturas al día', valor: kpiVisibles.filter(v => !esVencidaKpi(v)).length, sub: 'dentro del plazo', color: '#16a34a' },
                        { label: 'Días calle ponderado', valor: `${diasCalle} días`, sub: 'promedio ponderado por saldo', color: '#d97706' },
                        { label: 'Días promedio de pago', valor: pagadasVisibles.length ? fmtDias(diasPagoPond) : '—',
                            sub: pagadasVisibles.length ? `simple ${fmtDias(diasPagoSimple)} · ${pagadasVisibles.length} notas` : `sin notas pagadas (${ventanaDiasPago})`,
                            title: `Notas pagadas (${ventanaDiasPago}), emisión → cobro, solo dinero (sin retenciones, NC ni diferencial cambiario). `
                                + 'La cifra grande pondera cada abono por su monto; "simple" promedia las notas por igual.',
                            color: '#1d4ed8' },
                        { label: 'Atraso vs plazo', valor: pagadasVisibles.length ? fmtAtraso(atrasoPond) : '—',
                            sub: pagadasVisibles.length ? `simple ${fmtAtraso(atrasoSimple)} · plazo prom. ${fmtDias(plazoPond)}` : '—',
                            title: 'Días de pago menos el plazo de cada nota (vencimiento − emisión). Positivo = pagó después de vencer; negativo = antes. '
                                + 'La cifra grande pondera por monto; el plazo promedio también.',
                            color: atrasoPond > 0.05 ? '#ef4444' : '#16a34a' },
                    ].map(k => (
                        <div key={k.label} title={k.title} style={{ backgroundColor: '#fff', borderRadius: '12px', border: '1px solid #e5e7eb', padding: '16px 20px', cursor: k.title ? 'help' : undefined }}>
                            <p style={{ fontSize: '12px', color: '#6b7280', margin: '0 0 4px' }}>{k.label}</p>
                            <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
                                <p style={{ fontSize: '22px', fontWeight: 700, color: k.color, margin: 0 }}>{k.valor}</p>
                                {k.pct != null && <span style={{ fontSize: '20px', fontWeight: 700, color: k.color }}>({k.pct})</span>}
                            </div>
                            <p style={{ fontSize: '12px', color: '#9ca3af', margin: '2px 0 0' }}>{k.sub}</p>
                        </div>
                    ))}
                </div>

                {/* Filtros + barra de cobro múltiple: fijos al hacer scroll. El fondo
                    es el de la página para que la tabla no se vea por detrás. */}
                <div ref={barraRef} style={{ position: 'sticky', top: 0, zIndex: 20, backgroundColor: '#f9fafb', margin: '0 -24px', padding: '12px 24px 4px' }}>
                <div style={{ display: 'flex', gap: '8px', marginBottom: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
                    {[['por_cobrar', 'Por cobrar'], ['pendiente', 'Pendientes'], ['parcial', 'Parciales'], ['pagado', 'Pagadas'], ['todos', 'Todas']].map(([val, lbl]) => (
                        <button key={val} onClick={() => { setFiltro(val); setFavAplicado(null) }}
                            style={{ padding: '7px 16px', borderRadius: '8px', fontSize: '13px', border: '1px solid', cursor: 'pointer', borderColor: filtro === val ? '#16a34a' : '#e5e7eb', backgroundColor: filtro === val ? '#16a34a' : '#fff', color: filtro === val ? '#fff' : '#6b7280' }}>
                            {lbl}
                        </button>
                    ))}
                    <BarraBusqueda campos={camposBusqueda} filas={filasCxc} busqueda={busq} onCambio={cambiarBusqueda} unidad="notas"
                        placeholder="Buscar cliente, N° de nota, factura, O/C o RIF…"
                        favoritos={favoritos} favoritoAplicado={favAplicado}
                        onAplicarFavorito={aplicarFavorito} onGuardarFavorito={guardarFavorito}
                        onBorrarFavorito={borrarFavorito} onQuitarFavorito={quitarFavorito} />
                    {clienteUnico && (
                        <button onClick={() => setModalEstadoCuenta(true)}
                            style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '7px 16px', borderRadius: '8px', fontSize: '13px', fontWeight: 500, border: 'none', backgroundColor: '#1d4ed8', color: '#fff', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                            <FileText size={14} /> Estado de cuenta
                        </button>
                    )}
                </div>

                {/* Barra de cobro múltiple */}
                {seleccionadas.length > 1 && (
                    <div style={{ backgroundColor: '#1d4ed8', borderRadius: '10px', padding: '12px 20px', marginBottom: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div style={{ color: '#fff' }}>
                            <span style={{ fontWeight: 700, fontSize: '15px' }}>{seleccionadas.length} facturas seleccionadas</span>
                            <span style={{ fontSize: '13px', marginLeft: '12px', opacity: 0.85 }}>
                                {ventasSeleccionadasObj[0]?.clientes?.nombre} · A cobrar: {fmt(totalSeleccionadoDe(filasCxc))}
                            </span>
                        </div>
                        <div style={{ display: 'flex', gap: '8px' }}>
                            <button onClick={() => setSeleccionadas([])}
                                style={{ padding: '7px 14px', borderRadius: '8px', fontSize: '13px', border: '1px solid rgba(255,255,255,0.3)', backgroundColor: 'transparent', color: '#fff', cursor: 'pointer' }}>
                                Cancelar
                            </button>
                            <button onClick={() => setModalMultiple(true)}
                                style={{ padding: '7px 16px', borderRadius: '8px', fontSize: '13px', fontWeight: 600, border: 'none', backgroundColor: '#fff', color: '#1d4ed8', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                <DollarSign size={14} /> Cobrar {fmt(totalSeleccionadoDe(filasCxc))}
                            </button>
                        </div>
                    </div>
                )}
                </div>

                {/* Agrupado: cuántos grupos y abrir/cerrar todos */}
                {agrupado && !loading && filasOrdenadas.length > 0 && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', fontSize: '12px', color: '#6b7280', margin: '0 0 8px 2px' }}>
                        <span>{arbolGrupos.length} {arbolGrupos.length === 1 ? 'grupo' : 'grupos'} · {filasOrdenadas.length} notas</span>
                        <button onClick={() => setGruposAbiertos(new Set(clavesDe(arbolGrupos)))}
                            style={{ background: 'none', border: 'none', padding: 0, color: '#0E7F70', fontWeight: 600, fontSize: '12px', cursor: 'pointer' }}>Abrir todo</button>
                        <button onClick={() => setGruposAbiertos(new Set())}
                            style={{ background: 'none', border: 'none', padding: 0, color: '#0E7F70', fontWeight: 600, fontSize: '12px', cursor: 'pointer' }}>Cerrar todo</button>
                    </div>
                )}

                {/* Tabla facturas. overflow 'clip' (no 'hidden') para que los títulos
                    puedan quedar fijos: 'hidden' crea su propio contenedor de scroll. */}
                <div style={{ backgroundColor: '#fff', borderRadius: '12px', border: '1px solid #e5e7eb', overflow: 'clip' }}>
                    {loading ? <div style={{ padding: '48px', textAlign: 'center', color: '#9ca3af', fontSize: '14px' }}>Cargando...</div>
                        : ventas.length === 0 ? <div style={{ padding: '48px', textAlign: 'center', color: '#9ca3af', fontSize: '14px' }}>No hay facturas en este estado</div>
                        : filasOrdenadas.length === 0 ? <div style={{ padding: '48px', textAlign: 'center', color: '#9ca3af', fontSize: '14px' }}>Ninguna nota coincide con la búsqueda</div>
                            : (
                                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                    <thead>
                                        <tr>
                                            {columnasCxc.map(c => (
                                                <ThOrden key={c.key} col={c.orden ? c.key : null} orden={orden} onOrdenar={ordenarPor} top={altoBarra}
                                                    style={c.angosta ? { padding: '10px 8px' } : undefined}>
                                                    {c.label}
                                                </ThOrden>
                                            ))}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {agrupado ? renderGrupos(arbolGrupos, 0) : filasPagina.map(renderFila)}
                                    </tbody>
                                </table>
                            )}
                </div>

                {!agrupado && totalRegistros > PAGE_SIZE && (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', marginTop: '8px' }}>
                        <span style={{ fontSize: '13px', color: '#6b7280' }}>
                            Mostrando {pagina * PAGE_SIZE + 1}–{Math.min((pagina + 1) * PAGE_SIZE, totalRegistros)} de {totalRegistros}
                        </span>
                        <div style={{ display: 'flex', gap: '8px' }}>
                            <button onClick={() => setPagina(p => p - 1)} disabled={pagina === 0}
                                style={{ padding: '6px 14px', borderRadius: '8px', fontSize: '13px', border: '1px solid #e5e7eb', backgroundColor: '#fff', color: pagina === 0 ? '#d1d5db' : '#374151', cursor: pagina === 0 ? 'default' : 'pointer' }}>
                                ← Anterior
                            </button>
                            <button onClick={() => setPagina(p => p + 1)} disabled={(pagina + 1) * PAGE_SIZE >= totalRegistros}
                                style={{ padding: '6px 14px', borderRadius: '8px', fontSize: '13px', border: '1px solid #e5e7eb', backgroundColor: '#fff', color: (pagina + 1) * PAGE_SIZE >= totalRegistros ? '#d1d5db' : '#374151', cursor: (pagina + 1) * PAGE_SIZE >= totalRegistros ? 'default' : 'pointer' }}>
                                Siguiente →
                            </button>
                        </div>
                    </div>
                )}
            </>)}

            {/* ─── Vista NC ─── */}
            {vista === 'nc' && (<>
                {/* Filtro estado + emisión: fijos al hacer scroll (la barra de NC usa el mismo ref que la de CxC) */}
                <BarraFija ref={barraRef}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
                    {[['todas', 'Todas'], ['en_revision', 'Por aprobar'], ['disponible', 'Disponibles'], ['aplicada', 'Aplicadas'], ['liquidada', 'Liquidadas'], ['sin_credito', 'Sin crédito']].map(([val, lbl]) => (
                        <button key={val} onClick={() => setFiltroNcEstado(val)}
                            style={{ padding: '7px 16px', borderRadius: '8px', fontSize: '13px', border: '1px solid', cursor: 'pointer', borderColor: filtroNcEstado === val ? '#d97706' : '#e5e7eb', backgroundColor: filtroNcEstado === val ? '#d97706' : '#fff', color: filtroNcEstado === val ? '#fff' : '#6b7280' }}>
                            {lbl}
                        </button>
                    ))}
                    <button onClick={() => setModalMotivosNc(true)}
                        style={{ marginLeft: 'auto', padding: '7px 16px', borderRadius: '8px', fontSize: '13px', border: '1px solid #e5e7eb', backgroundColor: '#fff', color: '#374151', cursor: 'pointer' }}>
                        Motivos
                    </button>
                    <button onClick={() => setModalEmitirNc(true)}
                        style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '7px 16px', borderRadius: '8px', fontSize: '13px', fontWeight: 500, border: 'none', backgroundColor: '#d97706', color: '#fff', cursor: 'pointer' }}>
                        <FileText size={14} /> Nueva NC
                    </button>
                </div>
                </BarraFija>

                {/* Tabla NC */}
                <div style={estiloTarjetaTabla}>
                    {loadingNcs ? <div style={{ padding: '48px', textAlign: 'center', color: '#9ca3af', fontSize: '14px' }}>Cargando...</div>
                        : ncs.length === 0 ? <div style={{ padding: '48px', textAlign: 'center', color: '#9ca3af', fontSize: '14px' }}>No hay notas de crédito</div>
                            : (
                                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                    <thead>
                                        <tr>
                                            {[['N° NC', 'numero'], ['Cliente', 'cliente'], ['Nota de Entrega origen', 'nota'], ['Factura', 'factura'], ['Origen', 'origen'],
                                              ['Fecha', 'fecha'], ['Monto', 'monto'], ['Estado', 'estado'], ['', null]].map(([h, col], i) => (
                                                <ThOrden key={i} col={col} orden={ordenNc} onOrdenar={ordenarNc} top={altoBarra} align={i === 6 ? 'right' : 'left'}>{h}</ThOrden>
                                            ))}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {ordenarFilas(ncs, {
                                            numero: nc => nc.numero_nc,
                                            cliente: nc => nc.clientes?.nombre,
                                            nota: nc => nc.ventas?.numero_factura,
                                            factura: nc => nc.ventas?.nro_referencia,
                                            origen: nc => nc.origen === 'manual' ? 'Manual' : 'Devolución',
                                            fecha: nc => nc.fecha_emision || nc.created_at,
                                            monto: nc => Number(nc.monto_devuelto || 0),
                                            estado: nc => nc.genera_credito === false && nc.estado_nc !== 'anulada' ? 'sin_credito' : nc.estado_nc,
                                        }, ordenNc).map(nc => (
                                            <tr key={nc.id} style={{ borderBottom: '1px solid #f3f4f6' }}>
                                                <td style={{ padding: '12px 14px', fontSize: '13px', fontFamily: 'monospace', fontWeight: 600, color: '#374151' }}>{nc.numero_nc || '—'}</td>
                                                <td style={{ padding: '12px 14px', fontSize: '13px', color: '#1f2937' }}>{nc.clientes?.nombre || '—'}</td>
                                                <td style={{ padding: '12px 14px', fontSize: '13px', fontFamily: 'monospace', color: '#6b7280' }}>{nc.ventas?.numero_factura || '—'}</td>
                                                <td style={{ padding: '12px 14px', fontSize: '13px', fontFamily: 'monospace', color: nc.ventas?.nro_referencia ? '#6b7280' : '#d1d5db' }}>{nc.ventas?.nro_referencia || '—'}</td>
                                                <td style={{ padding: '12px 14px', fontSize: '12px', color: '#6b7280' }}>{nc.origen === 'manual' ? 'Manual' : 'Devolución'}</td>
                                                <td style={{ padding: '12px 14px', fontSize: '13px', color: '#6b7280' }}>{new Date(nc.fecha_emision || nc.created_at).toLocaleDateString('es-VE')}</td>
                                                <td style={{ padding: '12px 14px', fontSize: '13px', fontWeight: 700, color: '#1f2937', textAlign: 'right' }}>{fmt(nc.monto_devuelto)}</td>
                                                <td style={{ padding: '12px 14px' }}><BadgeNC estado={nc.estado_nc} sinCredito={nc.genera_credito === false} /></td>
                                                <td style={{ padding: '12px 14px' }}>
                                                    <div style={{ display: 'flex', gap: '6px' }}>
                                                        <button onClick={() => setModalNc(nc)}
                                                            style={{ padding: '5px 14px', borderRadius: '6px', fontSize: '12px', fontWeight: 500, border: '1px solid #e5e7eb', backgroundColor: '#fff', color: '#374151', cursor: 'pointer' }}>
                                                            Ver
                                                        </button>
                                                        {nc.estado_nc === 'en_revision' && puedeAnular && (<>
                                                            <button onClick={() => aprobarNc(nc)} disabled={aprobando === nc.id}
                                                                style={{ padding: '5px 14px', borderRadius: '6px', fontSize: '12px', fontWeight: 500, border: 'none', backgroundColor: '#16a34a', color: '#fff', cursor: 'pointer', whiteSpace: 'nowrap', opacity: aprobando === nc.id ? 0.6 : 1 }}>
                                                                {aprobando === nc.id ? '…' : 'Aprobar'}
                                                            </button>
                                                            <button onClick={() => setModalAnularNc({ nc, esRechazo: true })}
                                                                style={{ padding: '5px 14px', borderRadius: '6px', fontSize: '12px', fontWeight: 500, border: '1px solid #fecaca', backgroundColor: '#fff', color: '#dc2626', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                                                                Rechazar
                                                            </button>
                                                        </>)}
                                                        {nc.genera_credito !== false && ['pendiente', 'parcial'].includes(nc.estado_nc) && (
                                                            <button onClick={() => setModalLiquidar(nc)}
                                                                style={{ padding: '5px 14px', borderRadius: '6px', fontSize: '12px', fontWeight: 500, border: '1px solid #bfdbfe', backgroundColor: '#eff6ff', color: '#1d4ed8', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                                                                Liquidar
                                                            </button>
                                                        )}
                                                        {puedeAnular && !['anulada', 'en_revision'].includes(nc.estado_nc) && (
                                                            <button onClick={() => setModalAnularNc({ nc, esRechazo: false })}
                                                                style={{ padding: '5px 14px', borderRadius: '6px', fontSize: '12px', fontWeight: 500, border: '1px solid #fecaca', backgroundColor: '#fff', color: '#dc2626', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                                                                Anular
                                                            </button>
                                                        )}
                                                    </div>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            )}
                </div>
            </>)}

            {/* ─── Vista Retenciones de clientes ─── */}
            {vista === 'retenciones' && <PanelRetenciones lado="clientes" />}

            {/* ─── Vista Diferencial cambiario (solo finanzas/admin) ─── */}
            {vista === 'diferencial' && hayNoIndexados && <PanelDiferencialCambiario onCambio={cargar} />}

            {/* ─── Vista Anular NE (solo finanzas/admin) ─── */}
            {vista === 'anular' && puedeAnular && <TabAnularNE />}

            {/* Modals */}
            {modalVenta && (
                <ModalCobro venta={modalVenta}
                    onCerrar={() => setModalVenta(null)}
                    onCobrado={() => { setModalVenta(null); cargar() }} />
            )}
            {modalMultiple && (
                <ModalCobroMultiple
                    ventas={ventasSeleccionadasObj}
                    onCerrar={() => setModalMultiple(false)}
                    onCobrado={() => { setModalMultiple(false); setSeleccionadas([]); cargar() }} />
            )}
            {modalEstadoCuenta && clienteUnico && (
                <ModalEstadoCuenta clienteId={clienteUnico} tasaBcv={tasas.tasa_bcv}
                    onCerrar={() => setModalEstadoCuenta(false)} />
            )}
            {modalDocumento && (
                <ModalDocumentoCxC fila={modalDocumento} tasaBcv={tasas.tasa_bcv}
                    onCerrar={() => setModalDocumento(null)} />
            )}
            {modalDiferencial && (
                <ModalDiferencialCambiario venta={modalDiferencial}
                    onCerrar={() => setModalDiferencial(null)}
                    onRegistrado={() => { setModalDiferencial(null); cargar() }} />
            )}
            {modalNc && <DetalleNC nc={modalNc} onCerrar={() => setModalNc(null)} />}
            {modalLiquidar && (
                <ModalLiquidarNC nc={modalLiquidar} onCerrar={() => setModalLiquidar(null)}
                    onLiquidado={() => { setModalLiquidar(null); cargarNcs() }} />
            )}
            {modalEmitirNc && (
                <ModalEmitirNC onCerrar={() => setModalEmitirNc(false)}
                    onEmitida={() => { setModalEmitirNc(false); cargarNcs() }} />
            )}
            {modalMotivosNc && <ModalMotivosNC onCerrar={() => setModalMotivosNc(false)} />}
            {modalAnularNc && (
                <ModalAnularNC nc={modalAnularNc.nc} esRechazo={modalAnularNc.esRechazo}
                    onCerrar={() => setModalAnularNc(null)}
                    onAnulada={() => { setModalAnularNc(null); cargarNcs(); cargarSaldoFavor(); cargar() }} />
            )}
        </div>
    )
}

// Cobrado y saldo por fila salen de `cobrosPagina` (una query por página),
// antes eran dos componentes que consultaban `cobros` fila por fila.

// ── Modal cobro individual ─────────────────────────────────────
function ModalCobro({ venta, onCerrar, onCobrado }) {
    const { perfil } = useAuth()
    const METODOS_USD = ['Efectivo', 'Zelle', 'Transferencia USD', 'Otros']
    const METODOS_BS = ['Pago Móvil', 'Transferencia', 'Punto de Venta', 'Efectivo Bs.']

    const [cobradoPrev, setCobradoPrev] = useState(0)
    const [fechaPago, setFechaPago] = useState(hoyYMD())
    const [tipoTasa, setTipoTasa] = useState('tasa_bcv')
    const [pagoUsd, setPagoUsd] = useState(venta.total)
    const [pagoBs, setPagoBs] = useState(0)
    const [metodoUsd, setMetodoUsd] = useState('Efectivo')
    const [metodoBs, setMetodoBs] = useState('Pago Móvil')
    const [nota, setNota] = useState('')
    const [guardando, setGuardando] = useState(false)
    const [error, setError] = useState('')
    const [cuentasBancarias, setCuentasBancarias] = useState([])
    const [cuentaBancariaId, setCuentaBancariaId] = useState('')
    // Cada NC lleva su saldo disponible, no su monto original: una NC puede
    // haberse aplicado parcialmente a otra factura y conservar un remanente.
    const [ncsDisponibles, setNcsDisponibles] = useState([])
    const [ncsAplicadas, setNcsAplicadas] = useState({})   // { ncId: monto a aplicar ahora }
    // Retenciones del cliente contribuyente especial (docs/plan-retenciones-clientes.md)
    const [cobrosPrev, setCobrosPrev] = useState(null)      // filas de cobros de la nota (null = cargando)
    const [aplicarRet, setAplicarRet] = useState({ iva: true, islr: true })
    const [comprobante, setComprobante] = useState('')

    useEffect(() => {
        if (perfil?.empresa_id) {
            supabase.from('cuentas_bancarias').select('id, nombre, banco, moneda')
                .eq('empresa_id', perfil.empresa_id).eq('activa', true)
                .then(({ data }) => setCuentasBancarias(data || []))
        }
    }, [perfil?.empresa_id])

    useEffect(() => {
        supabase.from('cobros').select('monto_usd, monto_bs, tasa_cambio, retencion_id, metodo_usd').eq('venta_id', venta.id)
            .then(({ data }) => {
                if (data) {
                    const prev = data.reduce((s, c) => s + cobroEnUsd(c), 0)
                    setCobradoPrev(prev)
                    setCobrosPrev(data)
                    // El efectivo propuesto ya descuenta la retención por registrar
                    const r = retencionesPorRegistrar(venta, perfil?.empresas, vigentesDe(data))
                    setPagoUsd(Math.max(0, redondear2(venta.total - prev - r.total)))
                }
            })
    }, [venta.id])

    useEffect(() => {
        if (!venta.cliente_id || !perfil?.empresa_id) return
        async function cargarNcs() {
            const { data: ncs } = await supabase.from('devoluciones')
                .select('id, numero_nc, monto_devuelto, created_at')
                .eq('empresa_id', perfil.empresa_id)
                .eq('cliente_id', venta.cliente_id)
                // 'parcial' = ya se aplicó a otra factura pero le queda remanente.
                .in('estado_nc', ['pendiente', 'parcial'])
                // Una devolución resuelta con reposición de mercancía NO es crédito:
                // al cliente ya se le compensó en producto. Sin este filtro se le
                // ofrecía además el descuento, regalando la compensación dos veces.
                .eq('genera_credito', true)
                .order('created_at', { ascending: false })

            if (!ncs?.length) { setNcsDisponibles([]); return }

            // El saldo de una NC se deriva de sus aplicaciones, igual que el saldo
            // de una factura se deriva de sus cobros. Aplicar una NC es insertar un
            // cobro con su devolucion_id, así que `cobros` es el libro de ambos.
            const { data: aplicaciones } = await supabase.from('cobros')
                .select('devolucion_id, monto_usd')
                .in('devolucion_id', ncs.map(n => n.id))

            const aplicado = {}
            for (const a of aplicaciones || []) {
                aplicado[a.devolucion_id] = (aplicado[a.devolucion_id] || 0) + Number(a.monto_usd || 0)
            }

            setNcsDisponibles(
                ncs.map(nc => ({
                    ...nc,
                    aplicado: aplicado[nc.id] || 0,
                    saldo: Number(nc.monto_devuelto || 0) - (aplicado[nc.id] || 0),
                })).filter(nc => nc.saldo > 0.01)
            )
        }
        cargarNcs()
    }, [venta.cliente_id, perfil?.empresa_id])

    const { tasasFecha, cargandoTasas } = useTasasFecha(perfil?.empresa_id, fechaPago)
    const tasaDia = Number(tasasFecha?.[tipoTasa]) || 0
    const tasa = tasaDia > 0 ? tasaDia : 1   // evita dividir entre 0 mientras no hay tasa
    const sinTasa = !cargandoTasas && tasaDia <= 0

    // Retenciones: registradas (ya están en cobradoPrev) y por registrar ahora
    const regs = retencionesRegistradas(cobrosPrev)
    const ret = cobrosPrev ? retencionesPorRegistrar(venta, perfil?.empresas, vigentesDe(cobrosPrev)) : { iva: null, islr: null, total: 0 }
    const montoRetDe = (ap) => redondear2((ap.iva && ret.iva ? ret.iva.monto : 0) + (ap.islr && ret.islr ? ret.islr.monto : 0))
    const montoRet = montoRetDe(aplicarRet)
    const saldoBruto = venta.total - cobradoPrev
    // `saldo` es lo que queda por cubrir con dinero y NCs: el saldo menos la retención
    const saldo = Math.max(0, saldoBruto - montoRet)
    const montoNCs = Object.values(ncsAplicadas).reduce((s, m) => s + Number(m || 0), 0)
    const saldoEfectivo = Math.max(0, saldo - montoNCs)
    const abonoEnUsd = pagoUsd + (pagoBs / tasa) + montoNCs
    const excede = abonoEnUsd > saldo + 0.01
    // Factura sin nada que cobrar (muestra en $0, o ya cubierta por NCs): se
    // cierra sin dinero. Sin esta excepción quedaba atrapada entre `sinAbono`
    // (rechaza el 0) y `excede` (rechaza todo lo demás).
    const saldoCero = sinSaldoQueCobrar(saldo)
    // Registrar solo la retención (el comprobante llegó antes que el pago) es válido
    const sinAbono = !saldoCero && abonoEnUsd < 0.01 && montoRet <= 0
    // Sin saldo no se mueve dinero: ni la tasa del día ni el monto lo bloquean,
    // salvo que haya retención que registrar (se guarda con la tasa del día).
    const necesitaTasa = !saldoCero || montoRet > 0
    const bloqueado = sinAbono || excede || (necesitaTasa && (sinTasa || cargandoTasas))
    // Abono parcial: el aviso se pinta en ámbar para que no pase por pago total
    const quedaPendiente = !saldoCero && !sinAbono && saldo - abonoEnUsd > 0.01

    // Desmarcar una retención = registrarla después (el comprobante no llegó):
    // el cliente igual pagó el neto, así que el efectivo propuesto no cambia y
    // la nota queda parcial con la retención como saldo. Si en cambio pagó el
    // total sin retener, se sube el monto a mano (el tope es el saldo sin ella).
    const cambiarAplicarRet = setAplicarRet

    // Tras cambiar lo aplicado en NCs, el efectivo se reajusta al resto del saldo.
    function aplicarNcs(next) {
        const nuevoMontoNCs = Object.values(next).reduce((s, m) => s + Number(m || 0), 0)
        setNcsAplicadas(next)
        setPagoUsd(parseFloat(Math.max(0, Math.min(saldo, saldoBruto - ret.total) - nuevoMontoNCs).toFixed(2)))
        setPagoBs(0)
    }

    // Marcar una NC aplica lo máximo que sirve aquí: ni más de lo que le queda a
    // la NC, ni más de lo que falta por cubrir en esta factura. El remanente
    // queda vivo en la NC para la próxima.
    function toggleNc(ncId) {
        const nc = ncsDisponibles.find(n => n.id === ncId)
        if (!nc) return
        const next = { ...ncsAplicadas }
        if (ncId in next) {
            delete next[ncId]
        } else {
            const yaAplicado = Object.entries(next).reduce((s, [, m]) => s + Number(m || 0), 0)
            const cabe = Math.max(0, saldo - yaAplicado)
            const monto = Math.min(nc.saldo, cabe)
            if (monto <= 0.01) return
            next[ncId] = parseFloat(monto.toFixed(2))
        }
        aplicarNcs(next)
    }

    // Monto editable: el tope real es el menor entre el saldo de la NC y lo que
    // falta por cubrir de la factura sin contar esta misma NC.
    function setMontoNc(ncId, valor) {
        const nc = ncsDisponibles.find(n => n.id === ncId)
        if (!nc) return
        const otras = Object.entries(ncsAplicadas)
            .filter(([id]) => id !== ncId)
            .reduce((s, [, m]) => s + Number(m || 0), 0)
        const tope = Math.min(nc.saldo, Math.max(0, saldo - otras))
        const n = Math.max(0, Math.min(Number(valor) || 0, tope))
        aplicarNcs({ ...ncsAplicadas, [ncId]: parseFloat(n.toFixed(2)) })
    }

    // El Bs. NUNCA se completa solo: un cobro de $821,73 en USD se guardó como
    // pago total porque el Bs. se llenó con el resto sin que el usuario lo viera
    // (NE-000122, 2026-11-06). Completar el resto es una decisión: "Saldar resto".
    function handleUsdChange(val) {
        setPagoUsd(Math.max(0, Number(val)))
    }

    function handleTasaChange(nuevaTasa) {
        setTipoTasa(nuevaTasa)
    }

    // Rellena Bs con lo que falte para cubrir el saldo efectivo, dado el USD ingresado.
    function saldarRestoEnBs() {
        setPagoBs(parseFloat((Math.max(0, saldoEfectivo - pagoUsd) * tasa).toFixed(2)))
    }

    async function confirmar() {
        // Cerrar una factura sin saldo no mueve dinero: no necesita tasa del día.
        if (sinTasa && necesitaTasa) { setError('No hay tasa registrada para la fecha del pago'); return }
        if (sinAbono) { setError('Ingresa un monto a cobrar'); return }
        if (excede) { setError('El abono supera el saldo pendiente'); return }
        setGuardando(true); setError('')

        const { data: { user } } = await supabase.auth.getUser()
        // Mediodía para que la fecha no se corra de día al guardarse con zona horaria
        const fechaCobro = fechaAtimestamp(fechaPago)
        // Estatus del cliente al momento del pago (puede cambiar con el tiempo)
        const contribEspecial = venta.clientes?.contribuyente_especial ?? null

        // Primero la retención: la calcula y valida la base (registrar_retenciones_venta).
        // Si falla, no se registra nada más.
        if (montoRet > 0) {
            const { error: errRet } = await supabase.rpc('registrar_retenciones_venta', {
                p_venta_id: venta.id, p_fecha: fechaPago, p_tasa: tasaDia, p_tipo_tasa: tipoTasa,
                p_aplicar_iva: !!(aplicarRet.iva && ret.iva), p_aplicar_islr: !!(aplicarRet.islr && ret.islr),
                p_numero_comprobante: comprobante.trim() || null,
            })
            if (errRet) { setError('No se pudo registrar la retención: ' + errRet.message); setGuardando(false); return }
        }

        // Aplicar NCs como cobros, por el monto elegido en cada una.
        for (const [ncId, montoStr] of Object.entries(ncsAplicadas)) {
            const monto = Number(montoStr || 0)
            if (monto <= 0.001) continue
            const nc = ncsDisponibles.find(n => n.id === ncId)
            if (!nc) continue

            await supabase.from('cobros').insert({
                venta_id: venta.id,
                monto_usd: monto,
                monto_bs: 0,
                tasa_cambio: tasa,
                tipo_tasa: tipoTasa,
                fecha_cobro: fechaCobro,
                metodo_usd: 'Nota de Crédito',
                metodo_bs: null,
                nota: `NC ${nc.numero_nc || nc.id.slice(0, 8)}`,
                devolucion_id: ncId,
                contribuyente_especial: contribEspecial,
                usuario_id: user.id,
                empresa_id: perfil.empresa_id,
            })

            // La NC solo se agota cuando el remanente llega a cero; si sobra,
            // queda 'parcial' y vuelve a ofrecerse en la próxima cobranza.
            const remanente = nc.saldo - monto
            await supabase.from('devoluciones')
                .update({ estado_nc: remanente > 0.01 ? 'parcial' : 'aplicada' })
                .eq('id', ncId)
        }

        // Cobro en efectivo/transferencia (si hay monto)
        if (pagoUsd > 0.001 || pagoBs > 0.001) {
            await supabase.from('cobros').insert({
                venta_id: venta.id,
                monto_usd: pagoUsd,
                monto_bs: pagoBs,
                tasa_cambio: tasa,
                tipo_tasa: tipoTasa,
                fecha_cobro: fechaCobro,
                metodo_usd: metodoUsd,
                metodo_bs: metodoBs,
                nota: nota || null,
                cuenta_bancaria_id: cuentaBancariaId || null,
                contribuyente_especial: contribEspecial,
                usuario_id: user.id,
                empresa_id: perfil.empresa_id,
            })
        }

        const nuevoCobrado = cobradoPrev + abonoEnUsd + montoRet
        const nuevoEstado = nuevoCobrado >= venta.total - 0.01 ? 'pagado' : 'parcial'
        await supabase.from('ventas').update({ estado_cobro: nuevoEstado }).eq('id', venta.id)

        setGuardando(false)
        onCobrado()
    }

    return (
        <>
            <div onClick={onCerrar} style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.4)', zIndex: 40 }} />
            <div style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', backgroundColor: '#fff', borderRadius: '16px', padding: '28px', width: '460px', zIndex: 50, boxShadow: '0 20px 60px rgba(0,0,0,0.2)', maxHeight: '90vh', overflowY: 'auto' }}>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
                    <h2 style={{ fontSize: '17px', fontWeight: 700, color: '#1f2937', margin: 0 }}>Registrar cobro</h2>
                    <button onClick={onCerrar} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af' }}><X size={20} /></button>
                </div>

                {/* Resumen de factura */}
                <div style={{ backgroundColor: '#f9fafb', borderRadius: '10px', padding: '12px 16px', marginBottom: '20px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: '4px' }}>
                        <span style={{ color: '#6b7280' }}>Nota de Entrega</span>
                        <span style={{ fontFamily: 'monospace', fontWeight: 600, color: '#1f2937' }}>{venta.numero_factura}</span>
                    </div>
                    {venta.nro_referencia && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: '4px' }}>
                            <span style={{ color: '#6b7280' }}>Factura</span>
                            <span style={{ fontFamily: 'monospace', fontWeight: 600, color: '#1f2937' }}>{venta.nro_referencia}</span>
                        </div>
                    )}
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: '4px' }}>
                        <span style={{ color: '#6b7280' }}>Total factura</span>
                        <span style={{ fontWeight: 600, color: '#1f2937' }}>{fmt(venta.total)}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: '4px' }}>
                        <span style={{ color: '#6b7280' }}>Ya cobrado</span>
                        <span style={{ color: '#16a34a' }}>{fmt(cobradoPrev - regs.total)}</span>
                    </div>
                    {regs.total > 0 && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: '4px' }}>
                            <span style={{ color: '#6b7280' }}>Retenciones registradas</span>
                            <span style={{ color: '#4338ca' }}>{fmt(regs.total)}</span>
                        </div>
                    )}
                    <div style={{ height: '1px', backgroundColor: '#e5e7eb', margin: '8px 0' }} />
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: montoRet > 0 ? '13px' : '15px', fontWeight: montoRet > 0 ? 500 : 700 }}>
                        <span style={{ color: '#6b7280' }}>Saldo pendiente</span>
                        <span style={{ color: montoRet > 0 ? '#374151' : saldoCero ? '#16a34a' : '#ef4444' }}>{fmt(saldoBruto)}</span>
                    </div>
                    {montoRet > 0 && (<>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', margin: '4px 0' }}>
                            <span style={{ color: '#6b7280' }}>Retención a registrar</span>
                            <span style={{ color: '#4338ca' }}>−{fmt(montoRet)}</span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '15px', fontWeight: 700 }}>
                            <span style={{ color: '#6b7280' }}>A cobrar al cliente</span>
                            <span style={{ color: saldoCero ? '#16a34a' : '#ef4444' }}>{fmt(saldo)}</span>
                        </div>
                    </>)}
                </div>

                {/* Sin saldo: no hay dinero que registrar, solo cerrar la factura */}
                {saldoCero && (
                    <div style={{ backgroundColor: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '10px', padding: '12px 16px', marginBottom: '20px', fontSize: '13px', color: '#166534', lineHeight: 1.5 }}>
                        {montoRet > 0
                            ? <>Solo falta la retención. Al confirmar se registra y la nota queda <strong>pagada</strong>.</>
                            : <>Esta factura no tiene saldo por cobrar{venta.total <= 0.01 ? ' (nota en $0: muestra, reposición o cortesía)' : ''}.
                                Al confirmar se marca como <strong>pagada</strong> y sale de Cuentas por Cobrar, sin registrar ningún cobro.</>}
                    </div>
                )}

                {/* Fecha del pago + tasas de esa fecha */}
                <SelectorFechaTasa
                    fecha={fechaPago} onFecha={setFechaPago}
                    tasasFecha={tasasFecha} cargandoTasas={cargandoTasas}
                    tipoTasa={tipoTasa} onTipoTasa={handleTasaChange}
                    opciones={OPCIONES_TASA}
                />

                {/* Retenciones del cliente contribuyente especial */}
                <BloqueRetencionesCobro lineas={ret} aplicar={aplicarRet} onAplicar={cambiarAplicarRet}
                    comprobante={comprobante} onComprobante={setComprobante} registradas={regs.total}
                    clienteRetiene={!!cobrosPrev && clienteRetiene(perfil?.empresas, venta.clientes)} />

                {/* Notas de crédito disponibles */}
                {ncsDisponibles.length > 0 && (
                    <div style={{ backgroundColor: '#fffbeb', border: '1px solid #fcd34d', borderRadius: '10px', padding: '12px 16px', marginBottom: '16px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px' }}>
                            <FileText size={14} color="#d97706" />
                            <span style={{ fontSize: '12px', fontWeight: 600, color: '#d97706', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                Notas de crédito disponibles
                            </span>
                        </div>
                        {ncsDisponibles.map((nc, i) => {
                            const activa = nc.id in ncsAplicadas
                            const aplicandoTodo = activa && Number(ncsAplicadas[nc.id]) >= nc.saldo - 0.01
                            return (
                                <div key={nc.id} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '7px 0', borderBottom: i < ncsDisponibles.length - 1 ? '1px solid #fde68a' : 'none' }}>
                                    <input type="checkbox" checked={activa} onChange={() => toggleNc(nc.id)}
                                        style={{ width: '15px', height: '15px', accentColor: '#d97706', cursor: 'pointer', flexShrink: 0 }} />
                                    <div style={{ minWidth: 0 }}>
                                        <div style={{ fontSize: '13px', color: '#92400e', fontFamily: 'monospace' }}>
                                            {nc.numero_nc || `NC-${nc.id.slice(0, 8)}`}
                                        </div>
                                        <div style={{ fontSize: '11px', color: '#b45309' }}>
                                            {nc.aplicado > 0.01
                                                ? `Disponible ${fmt(nc.saldo)} de ${fmt(nc.monto_devuelto)}`
                                                : `Disponible ${fmt(nc.saldo)}`}
                                        </div>
                                    </div>
                                    <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                        {activa ? (
                                            <>
                                                <span style={{ fontSize: '12px', color: '#b45309' }}>Aplicar</span>
                                                <input type="number" min="0" step="0.01" max={nc.saldo}
                                                    value={ncsAplicadas[nc.id]}
                                                    onChange={e => setMontoNc(nc.id, e.target.value)}
                                                    style={{ width: '92px', padding: '5px 8px', border: '1px solid #fcd34d', borderRadius: '6px', fontSize: '13px', fontWeight: 700, color: '#92400e', textAlign: 'right', backgroundColor: '#fff', boxSizing: 'border-box' }} />
                                            </>
                                        ) : (
                                            <span style={{ fontSize: '13px', fontWeight: 700, color: '#92400e' }}>{fmt(nc.saldo)}</span>
                                        )}
                                    </div>
                                    {activa && !aplicandoTodo && (
                                        <span title="Queda remanente en la NC" style={{ fontSize: '11px', color: '#b45309', whiteSpace: 'nowrap' }}>
                                            resto {fmt(nc.saldo - Number(ncsAplicadas[nc.id] || 0))}
                                        </span>
                                    )}
                                </div>
                            )
                        })}
                        {Object.keys(ncsAplicadas).length > 0 && (
                            <div style={{ display: 'flex', justifyContent: 'space-between', paddingTop: '8px', marginTop: '4px', fontSize: '13px', fontWeight: 700, borderTop: '1px solid #fcd34d' }}>
                                <span style={{ color: '#d97706' }}>Total NCs aplicadas</span>
                                <span style={{ color: '#d97706' }}>{fmt(montoNCs)}</span>
                            </div>
                        )}
                    </div>
                )}

                {/* Sección de pago en efectivo/transferencia — ocultar si NCs cubren todo */}
                {saldoEfectivo > 0.001 ? (
                    <>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '12px' }}>
                            <div>
                                <label style={{ fontSize: '12px', fontWeight: 500, color: '#374151', display: 'block', marginBottom: '6px' }}>Pago en USD ($)</label>
                                <input type="number" min="0" step="0.01" value={pagoUsd} onChange={e => handleUsdChange(e.target.value)}
                                    style={{ width: '100%', padding: '9px 12px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '15px', fontWeight: 600, boxSizing: 'border-box' }} />
                            </div>
                            <div>
                                <label style={{ fontSize: '12px', fontWeight: 500, color: '#374151', display: 'block', marginBottom: '6px' }}>Vía USD</label>
                                <select value={metodoUsd} onChange={e => setMetodoUsd(e.target.value)}
                                    style={{ width: '100%', padding: '9px 12px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '14px', backgroundColor: '#fff' }}>
                                    {METODOS_USD.map(m => <option key={m}>{m}</option>)}
                                </select>
                            </div>
                            <div>
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                                    <label style={{ fontSize: '12px', fontWeight: 500, color: '#374151' }}>Pago en Bs.</label>
                                    <button type="button" onClick={saldarRestoEnBs}
                                        style={{ fontSize: '11px', color: '#16a34a', background: 'none', border: 'none', cursor: 'pointer', padding: 0, fontWeight: 500 }}>
                                        Saldar resto
                                    </button>
                                </div>
                                <input type="number" min="0" step="1" value={pagoBs} onChange={e => setPagoBs(Math.max(0, Number(e.target.value)))}
                                    style={{ width: '100%', padding: '9px 12px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '15px', fontWeight: 600, boxSizing: 'border-box' }} />
                            </div>
                            <div>
                                <label style={{ fontSize: '12px', fontWeight: 500, color: '#374151', display: 'block', marginBottom: '6px' }}>Vía Bs.</label>
                                <select value={metodoBs} onChange={e => setMetodoBs(e.target.value)}
                                    style={{ width: '100%', padding: '9px 12px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '14px', backgroundColor: '#fff' }}>
                                    {METODOS_BS.map(m => <option key={m}>{m}</option>)}
                                </select>
                            </div>
                        </div>

                        {pagoUsd > 0 && (
                            <div style={{ backgroundColor: '#f9fafb', borderRadius: '8px', padding: '8px 12px', marginBottom: '12px', fontSize: '12px', color: '#6b7280' }}>
                                ${pagoUsd.toFixed(2)} × {tasa.toLocaleString('es-VE', { minimumFractionDigits: 2 })} = <strong style={{ color: '#374151' }}>{(pagoUsd * tasa).toLocaleString('es-VE', { minimumFractionDigits: 2 })} Bs.</strong>
                            </div>
                        )}

                        {cuentasBancarias.length > 0 && (
                            <div style={{ marginBottom: '16px' }}>
                                <label style={{ fontSize: '12px', fontWeight: 500, color: '#374151', display: 'block', marginBottom: '6px' }}>Cuenta bancaria (opcional)</label>
                                <select value={cuentaBancariaId} onChange={e => setCuentaBancariaId(e.target.value)}
                                    style={{ width: '100%', padding: '8px 12px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '14px', backgroundColor: '#fff' }}>
                                    <option value="">— Efectivo / sin cuenta —</option>
                                    {cuentasBancarias
                                        .filter(c => pagoUsd > 0 && pagoBs > 0 ? true : pagoUsd > 0 ? c.moneda !== 'Bs' : c.moneda === 'Bs')
                                        .map(c => <option key={c.id} value={c.id}>{c.nombre} ({c.banco} · {c.moneda})</option>)}
                                </select>
                            </div>
                        )}

                        <div style={{ marginBottom: '16px' }}>
                            <label style={{ fontSize: '12px', fontWeight: 500, color: '#374151', display: 'block', marginBottom: '6px' }}>Nota (opcional)</label>
                            <input value={nota} onChange={e => setNota(e.target.value)} placeholder="Ej: Transferencia ref. 12345"
                                style={{ width: '100%', padding: '8px 12px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '14px', boxSizing: 'border-box' }} />
                        </div>
                    </>
                ) : Object.keys(ncsAplicadas).length > 0 && (
                    <div style={{ backgroundColor: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', padding: '12px', marginBottom: '16px', fontSize: '13px', textAlign: 'center', color: '#166534', fontWeight: 500 }}>
                        Las notas de crédito aplicadas cubren el saldo completo
                    </div>
                )}

                <div style={{ borderRadius: '8px', padding: '10px 14px', marginBottom: '16px', fontSize: '13px', textAlign: 'center', fontWeight: 500, backgroundColor: necesitaTasa && (sinTasa || excede) ? '#fef2f2' : sinAbono ? '#f9fafb' : quedaPendiente ? '#fffbeb' : '#f0fdf4', color: necesitaTasa && (sinTasa || excede) ? '#dc2626' : sinAbono ? '#9ca3af' : quedaPendiente ? '#92400e' : '#166534', border: `1px solid ${necesitaTasa && (sinTasa || excede) ? '#fecaca' : sinAbono ? '#e5e7eb' : quedaPendiente ? '#fde68a' : '#bbf7d0'}` }}>
                    {necesitaTasa && sinTasa ? `⛔ Sin tasa registrada para el ${fmtFechaCorta(fechaPago)}`
                        : saldoCero ? (montoRet > 0 ? `✓ Retención ${fmt(montoRet)} — la nota quedará pagada` : '✓ Sin saldo — se marcará como pagada')
                        : sinTasa ? `⛔ Sin tasa registrada para el ${fmtFechaCorta(fechaPago)}`
                        : excede ? '⚠️ El abono supera el saldo pendiente'
                        : sinAbono ? 'Ingresa el monto a cobrar'
                        : montoNCs > 0 && saldoEfectivo <= 0.001
                        ? `NC: ${fmt(montoNCs)} · Saldo cubierto completamente`
                        : abonoEnUsd < 0.01 && montoRet > 0
                        ? `Solo retención: ${fmt(montoRet)} · Quedará pendiente: ${fmt(saldo)}`
                        : `Abono: ${fmt(abonoEnUsd)}${montoRet > 0 ? ` + retención ${fmt(montoRet)}` : ''} · Quedará pendiente: ${fmt(Math.max(0, saldo - abonoEnUsd))}`}
                </div>

                {error && <div style={{ backgroundColor: '#fef2f2', border: '1px solid #fecaca', borderRadius: '8px', padding: '10px', fontSize: '13px', color: '#dc2626', marginBottom: '12px' }}>{error}</div>}

                <button onClick={confirmar} disabled={guardando || bloqueado}
                    style={{ width: '100%', backgroundColor: bloqueado ? '#d1d5db' : '#16a34a', color: '#fff', border: 'none', borderRadius: '10px', padding: '13px', fontSize: '15px', fontWeight: 700, cursor: bloqueado ? 'default' : 'pointer' }}>
                    {guardando ? 'Registrando...' : saldoCero ? (montoRet > 0 ? 'Registrar retención' : 'Marcar como pagada') : 'Confirmar cobro'}
                </button>
            </div>
        </>
    )
}

// ── Modal cobro múltiple ───────────────────────────────────────
function ModalCobroMultiple({ ventas, onCerrar, onCobrado }) {
    const { perfil } = useAuth()
    const METODOS_USD = ['Efectivo', 'Zelle', 'Transferencia USD', 'Otros']
    const METODOS_BS = ['Pago Móvil', 'Transferencia', 'Punto de Venta', 'Efectivo Bs.']

    // Saldo real de cada nota (una parcial ya tiene abonos) y su retención
    // estimada si el cliente es contribuyente especial (docs/plan-retenciones-clientes.md).
    // El cliente paga el neto: lo que se exige cubrir excluye la retención
    // estimada, se registre ahora o cuando llegue el comprobante.
    const [cobrosPorVenta, setCobrosPorVenta] = useState(null)
    const [aplicarRet, setAplicarRet] = useState({ iva: true, islr: true })
    const [comprobante, setComprobante] = useState('')
    const filasNotas = ventas.map(v => {
        const cs = cobrosPorVenta?.[v.id] || []
        const saldoBruto = Math.max(0, redondear2(Number(v.total || 0) - cs.reduce((s, c) => s + cobroEnUsd(c), 0) - pagoDirectoEnUsd(v)))
        const r = cobrosPorVenta ? retencionesPorRegistrar(v, perfil?.empresas, vigentesDe(cs)) : { iva: null, islr: null, total: 0 }
        const retAhora = redondear2((aplicarRet.iva && r.iva ? r.iva.monto : 0) + (aplicarRet.islr && r.islr ? r.islr.monto : 0))
        return { v, saldoBruto, r, retAhora, neto: Math.max(0, redondear2(saldoBruto - r.total)) }
    })
    const totalGeneral = redondear2(filasNotas.reduce((s, f) => s + f.neto, 0))
    const totalRetAhora = redondear2(filasNotas.reduce((s, f) => s + f.retAhora, 0))
    // Líneas del bloque: suma de las retenciones de todas las notas, por tipo
    const lineasRet = ['iva', 'islr'].reduce((acc, t) => {
        const ls = filasNotas.map(f => f.r[t]).filter(Boolean)
        acc[t] = ls.length ? { pct: ls[0].pct, base: redondear2(ls.reduce((s, l) => s + l.base, 0)), monto: redondear2(ls.reduce((s, l) => s + l.monto, 0)) } : null
        return acc
    }, {})

    const [fechaPago, setFechaPago] = useState(hoyYMD())
    const [tipoTasa, setTipoTasa] = useState('tasa_bcv')
    const [pagoUsd, setPagoUsd] = useState(0)
    const [pagoBs, setPagoBs] = useState(0)
    const [metodoUsd, setMetodoUsd] = useState('Efectivo')
    const [metodoBs, setMetodoBs] = useState('Pago Móvil')
    const [nota, setNota] = useState('')
    const [guardando, setGuardando] = useState(false)
    const [error, setError] = useState('')
    const [cuentasBancarias, setCuentasBancarias] = useState([])
    const [cuentaBancariaId, setCuentaBancariaId] = useState('')

    useEffect(() => {
        if (perfil?.empresa_id) {
            supabase.from('cuentas_bancarias').select('id, nombre, banco, moneda').eq('empresa_id', perfil.empresa_id).eq('activa', true)
                .then(({ data }) => setCuentasBancarias(data || []))
        }
    }, [perfil?.empresa_id])

    useEffect(() => {
        supabase.from('cobros').select('venta_id, monto_usd, monto_bs, tasa_cambio, retencion_id, metodo_usd')
            .in('venta_id', ventas.map(v => v.id))
            .then(({ data }) => {
                const m = {}
                ;(data || []).forEach(c => { (m[c.venta_id] = m[c.venta_id] || []).push(c) })
                setCobrosPorVenta(m)
            })
    }, [])
    // Al conocer los saldos se propone el neto completo en USD
    useEffect(() => { if (cobrosPorVenta) { setPagoUsd(totalGeneral); setPagoBs(0) } }, [cobrosPorVenta])

    const { tasasFecha, cargandoTasas } = useTasasFecha(perfil?.empresa_id, fechaPago)
    const tasaDia = Number(tasasFecha?.[tipoTasa]) || 0
    const tasa = tasaDia > 0 ? tasaDia : 1
    const sinTasa = !cargandoTasas && tasaDia <= 0

    const abonoEnUsd = pagoUsd + (pagoBs / tasa)
    const cubre = Math.abs(abonoEnUsd - totalGeneral) <= 0.01
    const excede = abonoEnUsd > totalGeneral + 0.01
    // Igual que en el cobro individual: si lo seleccionado suma $0 (muestras)
    // no hay monto que exigir, solo cerrar las facturas.
    const saldoCero = sinSaldoQueCobrar(totalGeneral)
    const sinAbono = !saldoCero && abonoEnUsd < 0.01
    const necesitaTasa = !saldoCero || totalRetAhora > 0
    const bloqueado = !cobrosPorVenta || !cubre || excede || (necesitaTasa && (sinTasa || cargandoTasas))

    // Igual que en el cobro individual: el Bs. no se completa solo (NE-000122).
    function handleUsdChange(val) {
        setPagoUsd(Math.max(0, Number(val)))
    }

    function handleTasaChange(nuevaTasa) {
        setTipoTasa(nuevaTasa)
    }

    function saldarRestoEnBs() {
        setPagoBs(parseFloat((Math.max(0, totalGeneral - pagoUsd) * tasa).toFixed(2)))
    }

    async function confirmar() {
        if (sinTasa && necesitaTasa) { setError('No hay tasa registrada para la fecha del pago'); return }
        if (sinAbono) { setError('Ingresa un monto a cobrar'); return }
        if (excede) { setError('El monto supera el total de las facturas'); return }
        if (!cubre) { setError('El monto debe cubrir exactamente el total — no se aceptan pagos parciales en cobro múltiple'); return }
        setGuardando(true); setError('')

        const { data: { user } } = await supabase.auth.getUser()

        // Retenciones primero: si alguna falla no se registra ningún cobro
        for (const f of filasNotas) {
            if (f.retAhora <= 0) continue
            const { error: errRet } = await supabase.rpc('registrar_retenciones_venta', {
                p_venta_id: f.v.id, p_fecha: fechaPago, p_tasa: tasaDia, p_tipo_tasa: tipoTasa,
                p_aplicar_iva: !!(aplicarRet.iva && f.r.iva), p_aplicar_islr: !!(aplicarRet.islr && f.r.islr),
                p_numero_comprobante: comprobante.trim() || null,
            })
            if (errRet) {
                setError(`No se pudo registrar la retención de ${f.v.numero_factura}: ${errRet.message}` +
                    (filasNotas.indexOf(f) > 0 ? ' (las de las notas anteriores sí quedaron registradas)' : ''))
                setGuardando(false); return
            }
        }

        // Insertar un cobro por cada factura con su proporción del neto
        for (const f of filasNotas) {
            const venta = f.v
            // Guarda: todas las seleccionadas en $0 daría 0/0 = NaN y se
            // intentaría insertar NaN en el cobro.
            const proporcion = totalGeneral > 0.001 ? f.neto / totalGeneral : 0
            const montoUsdVenta = parseFloat((pagoUsd * proporcion).toFixed(2))
            const montoBsVenta = parseFloat((pagoBs * proporcion).toFixed(2))

            // Una factura en $0 no genera cobro: se marca pagada y ya. Insertar
            // una fila en $0 ensucia `cobros`, que es el libro de la cobranza.
            if (montoUsdVenta > 0.001 || montoBsVenta > 0.001) {
                await supabase.from('cobros').insert({
                    venta_id: venta.id,
                    monto_usd: montoUsdVenta,
                    monto_bs: montoBsVenta,
                    tasa_cambio: tasa,
                    tipo_tasa: tipoTasa,
                    fecha_cobro: fechaAtimestamp(fechaPago),
                    metodo_usd: metodoUsd,
                    metodo_bs: metodoBs,
                    nota: nota || null,
                    cuenta_bancaria_id: cuentaBancariaId || null,
                    // Estatus del cliente al momento del pago
                    contribuyente_especial: venta.clientes?.contribuyente_especial ?? null,
                    usuario_id: user.id,
                    empresa_id: perfil.empresa_id,
                })
            }
            // Pagada si el dinero + la retención cubren su saldo; si la retención
            // quedó por registrar, la nota sigue parcial con ella como saldo
            const cubierta = f.neto + f.retAhora >= f.saldoBruto - 0.01
            const huboAbono = montoUsdVenta > 0.001 || montoBsVenta > 0.001 || f.retAhora > 0
            if (cubierta || huboAbono)
                await supabase.from('ventas').update({ estado_cobro: cubierta ? 'pagado' : 'parcial' }).eq('id', venta.id)
        }

        setGuardando(false)
        onCobrado()
    }

    return (
        <>
            <div onClick={onCerrar} style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.4)', zIndex: 40 }} />
            <div style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', backgroundColor: '#fff', borderRadius: '16px', padding: '28px', width: '480px', zIndex: 50, boxShadow: '0 20px 60px rgba(0,0,0,0.2)', maxHeight: '90vh', overflowY: 'auto' }}>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
                    <div>
                        <h2 style={{ fontSize: '17px', fontWeight: 700, color: '#1f2937', margin: '0 0 2px' }}>Cobro múltiple</h2>
                        <p style={{ fontSize: '12px', color: '#6b7280', margin: 0 }}>{ventas[0]?.clientes?.nombre} · {ventas.length} facturas</p>
                    </div>
                    <button onClick={onCerrar} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af' }}><X size={20} /></button>
                </div>

                {/* Lista de facturas incluidas */}
                <div style={{ backgroundColor: '#f9fafb', borderRadius: '10px', padding: '12px 16px', marginBottom: '20px' }}>
                    {filasNotas.map((f, i) => (
                        <div key={f.v.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: i < filasNotas.length - 1 ? '6px' : 0 }}>
                            <span style={{ fontFamily: 'monospace', color: '#374151' }}>{f.v.numero_factura}</span>
                            <span style={{ fontWeight: 600, color: '#1f2937' }}>
                                {f.r.total > 0 && <span style={{ fontWeight: 400, fontSize: '11px', color: '#4338ca', marginRight: '6px' }}>ret. −{fmt(f.r.total)}</span>}
                                {cobrosPorVenta ? fmt(f.neto) : '…'}
                            </span>
                        </div>
                    ))}
                    <div style={{ height: '1px', backgroundColor: '#e5e7eb', margin: '10px 0' }} />
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '16px', fontWeight: 700 }}>
                        <span style={{ color: '#6b7280' }}>Total a cobrar</span>
                        <span style={{ color: '#1d4ed8' }}>{fmt(totalGeneral)}</span>
                    </div>
                </div>

                {/* Aviso pago exacto */}
                <div style={{ backgroundColor: '#fffbeb', border: '1px solid #fde68a', borderRadius: '8px', padding: '10px 14px', marginBottom: '16px', fontSize: '12px', color: '#854d0e' }}>
                    ⚠️ El monto debe coincidir exactamente con el total. No se aceptan pagos parciales en cobro múltiple.
                </div>

                {/* Fecha del pago + tasas de esa fecha */}
                <SelectorFechaTasa
                    fecha={fechaPago} onFecha={setFechaPago}
                    tasasFecha={tasasFecha} cargandoTasas={cargandoTasas}
                    tipoTasa={tipoTasa} onTipoTasa={handleTasaChange}
                    opciones={OPCIONES_TASA}
                />

                {/* Retenciones del cliente contribuyente especial */}
                <BloqueRetencionesCobro lineas={lineasRet} aplicar={aplicarRet} onAplicar={setAplicarRet}
                    comprobante={comprobante} onComprobante={setComprobante} varias={ventas.length > 1}
                    clienteRetiene={!!cobrosPorVenta && clienteRetiene(perfil?.empresas, ventas[0]?.clientes)} />

                {/* Montos */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '12px' }}>
                    <div>
                        <label style={{ fontSize: '12px', fontWeight: 500, color: '#374151', display: 'block', marginBottom: '6px' }}>Pago en USD ($)</label>
                        <input type="number" min="0" step="0.01" value={pagoUsd} onChange={e => handleUsdChange(e.target.value)}
                            style={{ width: '100%', padding: '9px 12px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '15px', fontWeight: 600, boxSizing: 'border-box' }} />
                    </div>
                    <div>
                        <label style={{ fontSize: '12px', fontWeight: 500, color: '#374151', display: 'block', marginBottom: '6px' }}>Vía USD</label>
                        <select value={metodoUsd} onChange={e => setMetodoUsd(e.target.value)}
                            style={{ width: '100%', padding: '9px 12px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '14px', backgroundColor: '#fff' }}>
                            {METODOS_USD.map(m => <option key={m}>{m}</option>)}
                        </select>
                    </div>
                    <div>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                            <label style={{ fontSize: '12px', fontWeight: 500, color: '#374151' }}>Pago en Bs.</label>
                            <button type="button" onClick={saldarRestoEnBs}
                                style={{ fontSize: '11px', color: '#16a34a', background: 'none', border: 'none', cursor: 'pointer', padding: 0, fontWeight: 500 }}>
                                Saldar resto
                            </button>
                        </div>
                        <input type="number" min="0" step="1" value={pagoBs} onChange={e => setPagoBs(Math.max(0, Number(e.target.value)))}
                            style={{ width: '100%', padding: '9px 12px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '15px', fontWeight: 600, boxSizing: 'border-box' }} />
                    </div>
                    <div>
                        <label style={{ fontSize: '12px', fontWeight: 500, color: '#374151', display: 'block', marginBottom: '6px' }}>Vía Bs.</label>
                        <select value={metodoBs} onChange={e => setMetodoBs(e.target.value)}
                            style={{ width: '100%', padding: '9px 12px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '14px', backgroundColor: '#fff' }}>
                            {METODOS_BS.map(m => <option key={m}>{m}</option>)}
                        </select>
                    </div>
                </div>

                {pagoUsd > 0 && (
                    <div style={{ backgroundColor: '#f9fafb', borderRadius: '8px', padding: '8px 12px', marginBottom: '12px', fontSize: '12px', color: '#6b7280' }}>
                        ${pagoUsd.toFixed(2)} × {tasa.toLocaleString('es-VE', { minimumFractionDigits: 2 })} = <strong style={{ color: '#374151' }}>{(pagoUsd * tasa).toLocaleString('es-VE', { minimumFractionDigits: 2 })} Bs.</strong>
                    </div>
                )}

                {cuentasBancarias.length > 0 && (
                    <div style={{ marginBottom: '16px' }}>
                        <label style={{ fontSize: '12px', fontWeight: 500, color: '#374151', display: 'block', marginBottom: '6px' }}>Cuenta bancaria (opcional)</label>
                        <select value={cuentaBancariaId} onChange={e => setCuentaBancariaId(e.target.value)}
                            style={{ width: '100%', padding: '8px 12px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '14px', backgroundColor: '#fff' }}>
                            <option value="">— Efectivo / sin cuenta —</option>
                            {cuentasBancarias
                                .filter(c => pagoUsd > 0 && pagoBs > 0 ? true : pagoUsd > 0 ? c.moneda !== 'Bs' : c.moneda === 'Bs')
                                .map(c => <option key={c.id} value={c.id}>{c.nombre} ({c.banco} · {c.moneda})</option>)}
                        </select>
                    </div>
                )}

                <div style={{ marginBottom: '16px' }}>
                    <label style={{ fontSize: '12px', fontWeight: 500, color: '#374151', display: 'block', marginBottom: '6px' }}>Nota (opcional)</label>
                    <input value={nota} onChange={e => setNota(e.target.value)} placeholder="Ej: Transferencia ref. 12345"
                        style={{ width: '100%', padding: '8px 12px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '14px', boxSizing: 'border-box' }} />
                </div>

                {/* Resumen */}
                <div style={{ borderRadius: '8px', padding: '10px 14px', marginBottom: '16px', fontSize: '13px', textAlign: 'center', fontWeight: 500, backgroundColor: sinTasa || excede ? '#fef2f2' : sinAbono ? '#f9fafb' : cubre ? '#f0fdf4' : '#fffbeb', color: sinTasa || excede ? '#dc2626' : sinAbono ? '#9ca3af' : cubre ? '#166534' : '#854d0e', border: `1px solid ${sinTasa || excede ? '#fecaca' : sinAbono ? '#e5e7eb' : cubre ? '#bbf7d0' : '#fde68a'}` }}>
                    {sinTasa ? `⛔ Sin tasa registrada para el ${fmtFechaCorta(fechaPago)}`
                        : excede ? '⚠️ El monto supera el total de las facturas'
                        : sinAbono ? 'Ingresa el monto a cobrar'
                        : cubre ? (lineasRet.iva || lineasRet.islr) && totalRetAhora < redondear2(filasNotas.reduce((s, f) => s + f.r.total, 0)) - 0.001
                            ? `✓ Monto exacto — las retenciones sin marcar quedan por registrar`
                            : `✓ Monto exacto — ${ventas.length} facturas quedarán pagadas`
                        : `Faltan ${fmt(totalGeneral - abonoEnUsd)} para cubrir el total`}
                </div>

                {error && <div style={{ backgroundColor: '#fef2f2', border: '1px solid #fecaca', borderRadius: '8px', padding: '10px', fontSize: '13px', color: '#dc2626', marginBottom: '12px' }}>{error}</div>}

                <button onClick={confirmar} disabled={guardando || bloqueado}
                    style={{ width: '100%', backgroundColor: bloqueado ? '#d1d5db' : '#1d4ed8', color: '#fff', border: 'none', borderRadius: '10px', padding: '13px', fontSize: '15px', fontWeight: 700, cursor: bloqueado ? 'default' : 'pointer' }}>
                    {guardando ? 'Registrando...'
                        : saldoCero ? `Marcar ${ventas.length} facturas como pagadas`
                        : `Confirmar cobro de ${ventas.length} facturas`}
                </button>
            </div>
        </>
    )
}

// ── Estado de cuenta del cliente ───────────────────────────────
// Documento para enviarle al cliente todo lo que debe: facturas pendientes y
// parciales con su saldo, NC disponibles y deuda neta. Carga sus propios datos
// sin paginar, para que el total no dependa de la página visible en la tabla.
// Se monta en un portal sobre <body> para que al imprimir se pueda ocultar #root
// completo y el documento fluya en varias páginas.
const TRAMOS_MORA = [
    ['Por vencer', d => d <= 0],
    ['1–30 días', d => d >= 1 && d <= 30],
    ['31–60 días', d => d >= 31 && d <= 60],
    ['61–90 días', d => d >= 61 && d <= 90],
    ['+90 días', d => d > 90],
]

// Trocea un .in() para no armar URLs gigantes con cientos de UUIDs.
async function enLotes(ids, consulta) {
    const out = []
    for (let i = 0; i < ids.length; i += 100) {
        const { data, error } = await consulta(ids.slice(i, i + 100))
        if (error) throw error
        out.push(...(data || []))
    }
    return out
}

function ModalEstadoCuenta({ clienteId, tasaBcv, onCerrar }) {
    const { perfil } = useAuth()
    const [cliente, setCliente] = useState(null)
    const [facturas, setFacturas] = useState([])
    const [notas, setNotas] = useState([])
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState('')

    useEffect(() => {
        async function cargar() {
            try {
                const [{ data: cli, error: e0 }, { data: vts, error: e1 }, { data: ncs, error: e2 }] = await Promise.all([
                    supabase.from('clientes')
                        .select('nombre, rif, direccion_fiscal, telefono, telefono_administrativo, email, email_administrativo, condicion_pago, dias_credito')
                        .eq('empresa_id', perfil.empresa_id).eq('id', clienteId).maybeSingle(),
                    supabase.from('ventas')
                        .select('id, numero_factura, nro_referencia, created_at, fecha_vencimiento_pago, total, estado_cobro, pago_usd, pago_bs, tasa_cambio')
                        .eq('empresa_id', perfil.empresa_id).eq('cliente_id', clienteId)
                        .in('estado_cobro', ['pendiente', 'parcial'])
                        .order('created_at', { ascending: true }),
                    supabase.from('devoluciones')
                        .select('id, numero_nc, fecha_emision, created_at, monto_devuelto, estado_nc')
                        .eq('empresa_id', perfil.empresa_id).eq('cliente_id', clienteId)
                        .eq('genera_credito', true).in('estado_nc', ['pendiente', 'parcial'])
                        .order('created_at', { ascending: true }),
                ])
                if (e0 || e1 || e2) throw e0 || e1 || e2

                // Mismo cálculo de "cobrado" que la tabla: abonos en `cobros` +
                // pago directo registrado en la venta (ventas migradas).
                const cobros = await enLotes((vts || []).map(v => v.id), ids =>
                    supabase.from('cobros').select('venta_id, monto_usd, monto_bs, tasa_cambio').in('venta_id', ids))
                const cobrado = {}
                cobros.forEach(c => { cobrado[c.venta_id] = (cobrado[c.venta_id] || 0) + cobroEnUsd(c) })

                const hoy = hoyYMD()
                setFacturas((vts || []).map(v => {
                    const abonado = (cobrado[v.id] || 0) + pagoDirectoEnUsd(v)
                    return {
                        ...v,
                        abonado,
                        saldo: Math.max(0, Number(v.total || 0) - abonado),
                        diasVencida: v.fecha_vencimiento_pago ? diasEntre(v.fecha_vencimiento_pago, hoy) : 0,
                    }
                }).filter(f => f.saldo > 0.01))

                // Saldo vivo de cada NC = monto menos lo ya aplicado a facturas.
                const parciales = (ncs || []).filter(n => n.estado_nc === 'parcial').map(n => n.id)
                const aplic = await enLotes(parciales, ids =>
                    supabase.from('cobros').select('devolucion_id, monto_usd').in('devolucion_id', ids))
                const aplicado = {}
                aplic.forEach(a => { aplicado[a.devolucion_id] = (aplicado[a.devolucion_id] || 0) + Number(a.monto_usd || 0) })
                setNotas((ncs || []).map(n => ({
                    ...n,
                    disponible: Math.max(0, Number(n.monto_devuelto || 0) - (aplicado[n.id] || 0)),
                })).filter(n => n.disponible > 0.01))

                setCliente(cli)
            } catch (e) {
                console.error('Error cargando estado de cuenta:', e)
                setError('No se pudo cargar el estado de cuenta')
            } finally {
                setLoading(false)
            }
        }
        cargar()
    }, [clienteId])

    const totalFacturado = facturas.reduce((s, f) => s + Number(f.total || 0), 0)
    const totalAbonado = facturas.reduce((s, f) => s + f.abonado, 0)
    const totalSaldo = facturas.reduce((s, f) => s + f.saldo, 0)
    const totalNc = notas.reduce((s, n) => s + n.disponible, 0)
    const deudaNeta = totalSaldo - totalNc
    const tramos = TRAMOS_MORA.map(([label, cumple]) => ({
        label, monto: facturas.filter(f => cumple(f.diasVencida)).reduce((s, f) => s + f.saldo, 0),
    }))
    const conBs = tasaBcv > 1
    const fechaDoc = new Date().toLocaleDateString('es-VE')
    const fechaCorta = s => s ? parseFecha(s).toLocaleDateString('es-VE') : '—'
    const telefono = cliente?.telefono_administrativo || cliente?.telefono
    const email = cliente?.email_administrativo || cliente?.email

    function exportarExcel() {
        const r2 = n => Math.round(n * 100) / 100
        const filas = [
            [perfil?.empresas?.nombre || ''],
            [`RIF: ${perfil?.empresas?.rif || ''}`],
            [],
            ['ESTADO DE CUENTA'],
            ['Cliente', cliente?.nombre || ''],
            ['RIF', cliente?.rif || ''],
            ['Fecha', fechaDoc],
            [],
            ['Nota de Entrega', 'Factura', 'Emisión', 'Vencimiento', 'Días vencida', 'Total USD', 'Abonado USD', 'Saldo USD'],
            ...facturas.map(f => [
                f.numero_factura, f.nro_referencia || '', fechaCorta(f.created_at), fechaCorta(f.fecha_vencimiento_pago),
                f.diasVencida > 0 ? f.diasVencida : 0, r2(Number(f.total || 0)), r2(f.abonado), r2(f.saldo),
            ]),
            ['TOTAL', '', '', '', '', r2(totalFacturado), r2(totalAbonado), r2(totalSaldo)],
            [],
            ['Antigüedad del saldo'],
            ...tramos.map(t => [t.label, r2(t.monto)]),
        ]
        if (notas.length) {
            filas.push([], ['Notas de crédito a favor'], ['N° NC', 'Fecha', 'Monto USD', 'Disponible USD'])
            notas.forEach(n => filas.push([n.numero_nc, fechaCorta(n.fecha_emision || n.created_at), r2(Number(n.monto_devuelto || 0)), r2(n.disponible)]))
        }
        filas.push([], ['Saldo facturas', r2(totalSaldo)])
        if (notas.length) filas.push(['Crédito a favor (NC)', r2(-totalNc)])
        filas.push([deudaNeta >= 0 ? 'TOTAL A PAGAR USD' : 'SALDO A FAVOR USD', r2(Math.abs(deudaNeta))])
        if (conBs) filas.push([`Equivalente Bs. (tasa BCV ${tasaBcv})`, r2(Math.abs(deudaNeta) * tasaBcv)])

        const ws = XLSX.utils.aoa_to_sheet(filas)
        ws['!cols'] = [{ wch: 26 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 13 }, { wch: 13 }, { wch: 14 }, { wch: 13 }]
        const wb = XLSX.utils.book_new()
        XLSX.utils.book_append_sheet(wb, ws, 'Estado de cuenta')
        const nombre = (cliente?.nombre || 'cliente').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '_')
        XLSX.writeFile(wb, `estado_cuenta_${nombre}_${hoyYMD()}.xlsx`)
    }

    const th = { padding: '8px 10px', fontSize: '11px', fontWeight: 600, color: '#6b7280', textAlign: 'left', borderBottom: '1px solid #e5e7eb', whiteSpace: 'nowrap' }
    const td = { padding: '8px 10px', fontSize: '12px', color: '#374151', borderBottom: '1px solid #f3f4f6', whiteSpace: 'nowrap' }
    const num = { textAlign: 'right', fontVariantNumeric: 'tabular-nums' }
    const Linea = ({ label, valor, fuerte, color }) => (
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '24px', fontSize: fuerte ? '15px' : '13px', fontWeight: fuerte ? 700 : 500, color: color || '#1f2937' }}>
            <span style={{ color: fuerte ? '#1f2937' : '#6b7280' }}>{label}</span><span>{valor}</span>
        </div>
    )

    return createPortal(
        <>
            <style>{`@media print {
                #root { display: none !important; }
                .ec-no-print { display: none !important; }
                .ec-doc { position: static !important; transform: none !important; width: auto !important; max-height: none !important; overflow: visible !important; box-shadow: none !important; border-radius: 0 !important; padding: 0 !important; }
                .ec-doc tr { break-inside: avoid; }
                @page { margin: 14mm; }
            }`}</style>
            <div className="ec-no-print" onClick={onCerrar} style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.4)', zIndex: 40 }} />
            <div className="ec-doc" style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', backgroundColor: '#fff', borderRadius: '16px', padding: '28px', width: 'min(820px, calc(100vw - 32px))', zIndex: 50, boxShadow: '0 20px 60px rgba(0,0,0,0.2)', maxHeight: '90vh', overflowY: 'auto', boxSizing: 'border-box' }}>

                <div className="ec-no-print" style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '20px' }}>
                    <h2 style={{ fontSize: '17px', fontWeight: 700, color: '#1f2937', margin: 0 }}>Estado de cuenta</h2>
                    <button onClick={exportarExcel} disabled={loading || !!error}
                        style={{ marginLeft: 'auto', padding: '6px 14px', borderRadius: '8px', fontSize: '13px', border: '1px solid #e5e7eb', backgroundColor: '#fff', color: '#374151', cursor: 'pointer' }}>
                        📊 Excel
                    </button>
                    <button onClick={() => window.print()} disabled={loading || !!error}
                        style={{ padding: '6px 14px', borderRadius: '8px', fontSize: '13px', border: '1px solid #e5e7eb', backgroundColor: '#fff', color: '#374151', cursor: 'pointer' }}>
                        🖨️ Imprimir / PDF
                    </button>
                    <button onClick={onCerrar} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af' }}><X size={20} /></button>
                </div>

                {loading ? <div style={{ padding: '48px', textAlign: 'center', color: '#9ca3af', fontSize: '14px' }}>Cargando...</div>
                    : error ? <div style={{ padding: '48px', textAlign: 'center', color: '#dc2626', fontSize: '14px' }}>{error}</div>
                    : (<>
                        {/* Membrete */}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '16px', marginBottom: '20px', paddingBottom: '16px', borderBottom: '2px solid #1f2937' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                                {perfil?.empresas?.logo_url && <img src={perfil.empresas.logo_url} alt="" style={{ height: '44px', objectFit: 'contain' }} />}
                                <div>
                                    <div style={{ fontSize: '16px', fontWeight: 700, color: '#1f2937' }}>{perfil?.empresas?.nombre || ''}</div>
                                    <div style={{ fontSize: '12px', color: '#6b7280' }}>RIF: {perfil?.empresas?.rif || ''}</div>
                                </div>
                            </div>
                            <div style={{ textAlign: 'right' }}>
                                <div style={{ fontSize: '18px', fontWeight: 700, color: '#1f2937' }}>Estado de cuenta</div>
                                <div style={{ fontSize: '12px', color: '#6b7280' }}>Al {fechaDoc}</div>
                            </div>
                        </div>

                        {/* Cliente */}
                        <div style={{ backgroundColor: '#f9fafb', borderRadius: '10px', padding: '12px 16px', marginBottom: '20px', fontSize: '13px', color: '#374151', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '4px 24px' }}>
                            <div><span style={{ color: '#6b7280' }}>Cliente: </span><strong>{cliente?.nombre || '—'}</strong></div>
                            <div><span style={{ color: '#6b7280' }}>RIF: </span>{cliente?.rif || '—'}</div>
                            {cliente?.direccion_fiscal && <div style={{ gridColumn: '1 / -1' }}><span style={{ color: '#6b7280' }}>Dirección: </span>{cliente.direccion_fiscal}</div>}
                            {telefono && <div><span style={{ color: '#6b7280' }}>Teléfono: </span>{telefono}</div>}
                            {email && <div><span style={{ color: '#6b7280' }}>Email: </span>{email}</div>}
                            {cliente?.condicion_pago && <div><span style={{ color: '#6b7280' }}>Condición: </span>{cliente.condicion_pago}{cliente.dias_credito ? ` · ${cliente.dias_credito} días` : ''}</div>}
                        </div>

                        {/* Facturas */}
                        {facturas.length === 0
                            ? <div style={{ padding: '24px', textAlign: 'center', color: '#16a34a', fontSize: '14px' }}>El cliente no tiene facturas pendientes de pago.</div>
                            : (
                                <div style={{ overflowX: 'auto', marginBottom: '20px' }}>
                                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                        <thead>
                                            <tr>
                                                <th style={th}>Nota de Entrega</th><th style={th}>Factura</th><th style={th}>Emisión</th><th style={th}>Vencimiento</th>
                                                <th style={{ ...th, ...num }}>Días venc.</th><th style={{ ...th, ...num }}>Total</th>
                                                <th style={{ ...th, ...num }}>Abonado</th><th style={{ ...th, ...num }}>Saldo</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {facturas.map(f => (
                                                <tr key={f.id}>
                                                    <td style={{ ...td, fontFamily: 'monospace' }}>{f.numero_factura}</td>
                                                    <td style={{ ...td, fontFamily: 'monospace', color: f.nro_referencia ? '#374151' : '#d1d5db' }}>{f.nro_referencia || '—'}</td>
                                                    <td style={td}>{fechaCorta(f.created_at)}</td>
                                                    <td style={td}>{fechaCorta(f.fecha_vencimiento_pago)}</td>
                                                    <td style={{ ...td, ...num, color: f.diasVencida > 0 ? '#dc2626' : '#9ca3af', fontWeight: f.diasVencida > 0 ? 600 : 400 }}>
                                                        {f.diasVencida > 0 ? f.diasVencida : '—'}
                                                    </td>
                                                    <td style={{ ...td, ...num }}>{fmt(f.total)}</td>
                                                    <td style={{ ...td, ...num, color: f.abonado > 0.01 ? '#16a34a' : '#9ca3af' }}>{f.abonado > 0.01 ? fmt(f.abonado) : '—'}</td>
                                                    <td style={{ ...td, ...num, fontWeight: 600, color: '#1f2937' }}>{fmt(f.saldo)}</td>
                                                </tr>
                                            ))}
                                            <tr>
                                                <td colSpan={5} style={{ ...td, fontWeight: 700, color: '#1f2937', borderBottom: 'none' }}>Total ({facturas.length} {facturas.length === 1 ? 'factura' : 'facturas'})</td>
                                                <td style={{ ...td, ...num, fontWeight: 700, borderBottom: 'none' }}>{fmt(totalFacturado)}</td>
                                                <td style={{ ...td, ...num, fontWeight: 700, borderBottom: 'none' }}>{fmt(totalAbonado)}</td>
                                                <td style={{ ...td, ...num, fontWeight: 700, color: '#1f2937', borderBottom: 'none' }}>{fmt(totalSaldo)}</td>
                                            </tr>
                                        </tbody>
                                    </table>
                                </div>
                            )}

                        {/* Antigüedad del saldo */}
                        {facturas.length > 0 && (
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', border: '1px solid #e5e7eb', borderRadius: '10px', overflow: 'hidden', marginBottom: '20px' }}>
                                {tramos.map((t, i) => (
                                    <div key={t.label} style={{ padding: '10px 12px', borderLeft: i ? '1px solid #e5e7eb' : 'none' }}>
                                        <div style={{ fontSize: '11px', color: '#6b7280' }}>{t.label}</div>
                                        <div style={{ fontSize: '13px', fontWeight: 600, color: t.monto > 0.01 ? (i === 0 ? '#1f2937' : '#dc2626') : '#d1d5db', fontVariantNumeric: 'tabular-nums' }}>{fmt(t.monto)}</div>
                                    </div>
                                ))}
                            </div>
                        )}

                        {/* NC con saldo a favor del cliente */}
                        {notas.length > 0 && (<>
                            <div style={{ fontSize: '13px', fontWeight: 600, color: '#1f2937', marginBottom: '6px' }}>Notas de crédito a favor del cliente</div>
                            <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '20px' }}>
                                <thead>
                                    <tr><th style={th}>N° NC</th><th style={th}>Fecha</th><th style={{ ...th, ...num }}>Monto</th><th style={{ ...th, ...num }}>Disponible</th></tr>
                                </thead>
                                <tbody>
                                    {notas.map(n => (
                                        <tr key={n.id}>
                                            <td style={{ ...td, fontFamily: 'monospace' }}>{n.numero_nc || '—'}</td>
                                            <td style={td}>{fechaCorta(n.fecha_emision || n.created_at)}</td>
                                            <td style={{ ...td, ...num }}>{fmt(n.monto_devuelto)}</td>
                                            <td style={{ ...td, ...num, fontWeight: 600, color: '#d97706' }}>{fmt(n.disponible)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </>)}

                        {/* Resumen */}
                        <div style={{ marginLeft: 'auto', width: 'min(340px, 100%)', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                            <Linea label="Saldo de facturas" valor={fmt(totalSaldo)} />
                            {notas.length > 0 && <Linea label="Crédito a favor (NC)" valor={`− ${fmt(totalNc)}`} color="#d97706" />}
                            <div style={{ height: '1px', backgroundColor: '#1f2937', margin: '2px 0' }} />
                            <Linea label={deudaNeta >= 0 ? 'Total a pagar' : 'Saldo a favor del cliente'} valor={fmt(Math.abs(deudaNeta))} fuerte />
                            {conBs && <Linea label={`Equivalente (BCV ${Number(tasaBcv).toLocaleString('es-VE')})`} valor={fmtBs(Math.abs(deudaNeta) * tasaBcv)} />}
                        </div>
                    </>)}
            </div>
        </>,
        document.body
    )
}

// ── Estado de cuenta de UNA nota ("Ver" en la tabla de CxC) ────
// Documento imprimible con el formato de una factura: productos, base, IVA y
// total de la nota, los abonos recibidos y el saldo por pagar. Los montos del
// resumen vienen de la fila de la tabla (mismo cálculo que la columna Saldo);
// aquí solo se cargan las líneas, los abonos y los datos del cliente.
function ModalDocumentoCxC({ fila, tasaBcv, onCerrar }) {
    const { perfil } = useAuth()
    const { v, cobrado, retRegistrada, retPendiente, diferencial, saldo } = fila
    const [cliente, setCliente] = useState(null)
    const [empresa, setEmpresa] = useState(null)
    const [items, setItems] = useState([])
    const [abonos, setAbonos] = useState([])
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState('')

    useEffect(() => {
        async function cargar() {
            try {
                const [{ data: cli, error: e0 }, { data: its, error: e1 }, { data: cbs, error: e2 }] = await Promise.all([
                    supabase.from('clientes')
                        .select('nombre, rif, direccion_fiscal, telefono, telefono_administrativo, email, email_administrativo, condicion_pago, dias_credito')
                        .eq('empresa_id', perfil.empresa_id).eq('id', v.cliente_id).maybeSingle(),
                    supabase.from('venta_items')
                        .select('id, cantidad, precio_unitario, aplica_iva, precio_incluye_iva, iva_pct, base_linea, unidad_venta, iva_exonerado, productos_terminados(nombre, sku, unidad_medida, unidad_venta_2)')
                        .eq('venta_id', v.id).order('created_at').order('id'),
                    supabase.from('cobros')
                        .select('id, fecha_cobro, created_at, monto_usd, monto_bs, tasa_cambio, metodo_usd, metodo_bs, devolucion_id, retencion_id, diferencial_id')
                        .eq('venta_id', v.id),
                ])
                if (e0 || e1 || e2) throw e0 || e1 || e2
                // Datos de contacto de la empresa para el membrete (el perfil no los trae)
                supabase.from('empresas').select('direccion, telefono, email').eq('id', perfil.empresa_id).maybeSingle()
                    .then(({ data }) => setEmpresa(data))
                // N° de las NC aplicadas como abono (consulta aparte: sin embed ambiguo)
                const idsNc = [...new Set((cbs || []).filter(c => c.devolucion_id).map(c => c.devolucion_id))]
                let numNc = {}
                if (idsNc.length) {
                    const { data: ncs } = await supabase.from('devoluciones').select('id, numero_nc').in('id', idsNc)
                    numNc = Object.fromEntries((ncs || []).map(n => [n.id, n.numero_nc]))
                }
                setAbonos((cbs || []).map(c => ({
                    ...c,
                    fecha: c.fecha_cobro || c.created_at,
                    usd: c.retencion_id || c.diferencial_id ? Number(c.monto_usd || 0) : cobroEnUsd(c),
                    concepto: c.diferencial_id ? 'Diferencial cambiario'
                        : c.retencion_id ? (c.metodo_usd === 'retencion_islr' ? 'Retención ISLR' : 'Retención IVA')
                        : c.devolucion_id ? `Nota de crédito ${numNc[c.devolucion_id] || ''}`.trim()
                        : 'Pago',
                })).sort((a, b) => parseFecha(a.fecha) - parseFecha(b.fecha)))
                setItems(its || [])
                setCliente(cli)
            } catch (e) {
                console.error('Error cargando documento CxC:', e)
                setError('No se pudo cargar el documento')
            } finally {
                setLoading(false)
            }
        }
        cargar()
    }, [v.id])

    const montos = totalesGuardados(v)
    const pagoDirecto = pagoDirectoEnUsd(v)
    const numeroDoc = (v.numero_factura || '').replace('FAC-', 'NE-')
    const fechaCorta = s => s ? parseFecha(s).toLocaleDateString('es-VE') : '—'
    const telefono = cliente?.telefono_administrativo || cliente?.telefono
    const email = cliente?.email_administrativo || cliente?.email
    // Equivalente en Bs. del saldo: oculto por ahora (pedido de Meraki). Si vuelve,
    // debe usar la tasa del día de la impresión.
    const conBs = false && tasaBcv > 1
    const pagada = v.estado_cobro === 'pagado'
    const diasVencida = v.fecha_vencimiento_pago && !pagada ? diasEntre(v.fecha_vencimiento_pago, hoyYMD()) : 0
    // Unidad de la línea: NuevoPedido guarda '2' y Ventas el nombre de la UM2
    const unidad = it => {
        const p = it.productos_terminados || {}
        if (it.unidad_venta === '2' && p.unidad_venta_2) return p.unidad_venta_2
        return it.unidad_venta && it.unidad_venta !== '1' ? it.unidad_venta : (p.unidad_medida || '')
    }
    const baseDe = it => it.base_linea != null ? Number(it.base_linea) : redondear2(Number(it.cantidad || 0) * precioBaseItem(it))
    const metodo = c => [c.metodo_usd && Number(c.monto_usd) > 0 ? c.metodo_usd : null, c.metodo_bs && Number(c.monto_bs) > 0 ? c.metodo_bs : null]
        .filter(Boolean).join(' + ').replace(/_/g, ' ')

    const th = { padding: '8px 8px', fontSize: '11px', fontWeight: 600, color: '#6b7280', textAlign: 'left', borderBottom: '1px solid #1f2937', whiteSpace: 'nowrap' }
    const td = { padding: '7px 8px', fontSize: '12px', color: '#374151', borderBottom: '1px solid #f3f4f6', verticalAlign: 'top' }
    const num = { textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }
    const Linea = ({ label, valor, fuerte, color }) => (
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '24px', fontSize: fuerte ? '15px' : '13px', fontWeight: fuerte ? 700 : 500, color: color || '#1f2937' }}>
            <span style={{ color: fuerte ? '#1f2937' : '#6b7280' }}>{label}</span><span style={{ fontVariantNumeric: 'tabular-nums' }}>{valor}</span>
        </div>
    )
    const Dato = ({ label, children }) => (
        <div><span style={{ color: '#6b7280' }}>{label}: </span>{children}</div>
    )

    return createPortal(
        <>
            <style>{`@media print {
                #root { display: none !important; }
                .dc-no-print { display: none !important; }
                .dc-doc { position: static !important; transform: none !important; width: auto !important; max-height: none !important; overflow: visible !important; box-shadow: none !important; border-radius: 0 !important; padding: 0 !important; }
                .dc-doc tr { break-inside: avoid; }
                @page { margin: 14mm; }
            }`}</style>
            <div className="dc-no-print" onClick={onCerrar} style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.4)', zIndex: 40 }} />
            <div className="dc-doc" style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', backgroundColor: '#fff', borderRadius: '16px', padding: '28px', width: 'min(820px, calc(100vw - 32px))', zIndex: 50, boxShadow: '0 20px 60px rgba(0,0,0,0.2)', maxHeight: '90vh', overflowY: 'auto', boxSizing: 'border-box' }}>

                <div className="dc-no-print" style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '20px' }}>
                    <h2 style={{ fontSize: '17px', fontWeight: 700, color: '#1f2937', margin: 0 }}>Estado de cuenta · {numeroDoc}</h2>
                    <button onClick={() => window.print()} disabled={loading || !!error}
                        style={{ marginLeft: 'auto', padding: '6px 14px', borderRadius: '8px', fontSize: '13px', border: '1px solid #e5e7eb', backgroundColor: '#fff', color: '#374151', cursor: 'pointer' }}>
                        🖨️ Imprimir / PDF
                    </button>
                    <button onClick={onCerrar} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af' }}><X size={20} /></button>
                </div>

                {loading ? <div style={{ padding: '48px', textAlign: 'center', color: '#9ca3af', fontSize: '14px' }}>Cargando...</div>
                    : error ? <div style={{ padding: '48px', textAlign: 'center', color: '#dc2626', fontSize: '14px' }}>{error}</div>
                    : (<>
                        {/* Membrete */}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '16px', marginBottom: '20px', paddingBottom: '16px', borderBottom: '2px solid #1f2937' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                                {perfil?.empresas?.logo_url && <img src={perfil.empresas.logo_url} alt="" style={{ height: '44px', objectFit: 'contain' }} />}
                                <div>
                                    <div style={{ fontSize: '16px', fontWeight: 700, color: '#1f2937' }}>{perfil?.empresas?.nombre || ''}</div>
                                    <div style={{ fontSize: '12px', color: '#6b7280' }}>RIF: {perfil?.empresas?.rif || ''}</div>
                                    {empresa?.direccion && <div style={{ fontSize: '11px', color: '#6b7280', maxWidth: '320px' }}>{empresa.direccion}</div>}
                                    {(empresa?.telefono || empresa?.email) && (
                                        <div style={{ fontSize: '11px', color: '#6b7280' }}>{[empresa.telefono, empresa.email].filter(Boolean).join(' · ')}</div>
                                    )}
                                </div>
                            </div>
                            <div style={{ textAlign: 'right' }}>
                                <div style={{ fontSize: '18px', fontWeight: 700, color: '#1f2937' }}>Estado de cuenta</div>
                                <div style={{ fontSize: '12px', color: '#6b7280' }}>Cuenta por pagar · al {new Date().toLocaleDateString('es-VE')}</div>
                                <div style={{ marginTop: '6px', fontSize: '12px', color: '#374151', lineHeight: 1.6 }}>
                                    <div>Nota de entrega: <strong style={{ fontFamily: 'monospace', fontSize: '14px' }}>{numeroDoc}</strong></div>
                                    {v.nro_referencia && <div>Factura: <strong style={{ fontFamily: 'monospace' }}>{v.nro_referencia}</strong></div>}
                                    {v.oc_cliente && <div>O/C cliente: <span style={{ fontFamily: 'monospace' }}>{v.oc_cliente}</span></div>}
                                </div>
                            </div>
                        </div>

                        {/* Cliente y fechas */}
                        <div style={{ backgroundColor: '#f9fafb', borderRadius: '10px', padding: '12px 16px', marginBottom: '20px', fontSize: '13px', color: '#374151', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '4px 24px' }}>
                            <Dato label="Cliente"><strong>{cliente?.nombre || v.clientes?.nombre || '—'}</strong></Dato>
                            <Dato label="RIF">{cliente?.rif || '—'}</Dato>
                            {cliente?.direccion_fiscal && <div style={{ gridColumn: '1 / -1' }}><span style={{ color: '#6b7280' }}>Dirección fiscal: </span>{cliente.direccion_fiscal}</div>}
                            {v.direccion_entrega_texto && <div style={{ gridColumn: '1 / -1' }}><span style={{ color: '#6b7280' }}>Entrega: </span>{v.direccion_entrega_texto}</div>}
                            {telefono && <Dato label="Teléfono">{telefono}</Dato>}
                            {email && <Dato label="Email">{email}</Dato>}
                            <Dato label="Emisión">{fechaCorta(v.created_at)}</Dato>
                            <Dato label="Vencimiento">
                                {fechaCorta(v.fecha_vencimiento_pago)}
                                {diasVencida > 0 && <span style={{ color: '#dc2626', fontWeight: 600 }}> · vencida hace {diasVencida} {diasVencida === 1 ? 'día' : 'días'}</span>}
                            </Dato>
                            {cliente?.condicion_pago && <Dato label="Condición">{cliente.condicion_pago}{cliente.dias_credito ? ` · ${cliente.dias_credito} días` : ''}</Dato>}
                        </div>

                        {v.exoneracion_id && (
                            <div className="dc-no-print" style={{ backgroundColor: '#eef2ff', border: '1px solid #c7d2fe', borderRadius: '10px', padding: '8px 14px', fontSize: '12px', color: '#312e81', marginBottom: '16px' }}>
                                <strong>Nota exonerada de IVA</strong>
                            </div>
                        )}

                        {/* Productos */}
                        <div style={{ overflowX: 'auto', marginBottom: '16px' }}>
                            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                <thead>
                                    <tr>
                                        <th style={th}>Código</th><th style={th}>Producto</th>
                                        <th style={{ ...th, ...num }}>Cant.</th><th style={th}>Unidad</th>
                                        <th style={{ ...th, ...num }}>Precio unit.</th><th style={{ ...th, ...num }}>Total</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {items.length === 0 && (
                                        <tr><td colSpan={6} style={{ ...td, textAlign: 'center', color: '#9ca3af' }}>La nota no tiene líneas registradas.</td></tr>
                                    )}
                                    {items.map(it => (
                                        <tr key={it.id}>
                                            <td style={{ ...td, fontFamily: 'monospace', whiteSpace: 'nowrap' }}>{it.productos_terminados?.sku || ''}</td>
                                            <td style={td}>
                                                {it.productos_terminados?.nombre || '—'}
                                                {!itemAplicaIva(it) && <span style={{ fontSize: '10px', color: '#6b7280', marginLeft: '6px' }}>{it.iva_exonerado ? '(exonerado)' : '(E)'}</span>}
                                            </td>
                                            <td style={{ ...td, ...num }}>{Number(it.cantidad).toLocaleString('es-VE')}</td>
                                            <td style={{ ...td, whiteSpace: 'nowrap' }}>{unidad(it)}</td>
                                            <td style={{ ...td, ...num }}>{fmt(precioBaseItem(it))}</td>
                                            <td style={{ ...td, ...num, fontWeight: 600, color: '#1f2937' }}>{fmt(baseDe(it))}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                            {items.some(it => !itemAplicaIva(it) && !it.iva_exonerado) && (
                                <div style={{ fontSize: '10px', color: '#9ca3af', marginTop: '4px' }}>(E) Exento de IVA</div>
                            )}
                        </div>

                        {/* Totales de la nota */}
                        <div style={{ marginLeft: 'auto', width: 'min(340px, 100%)', display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '24px' }}>
                            <Linea label="Base imponible" valor={fmt(montos.base_gravada)} />
                            {montos.base_exenta > 0.005 && <Linea label="Exento" valor={fmt(montos.base_exenta)} />}
                            <Linea label="IVA (16%)" valor={fmt(montos.iva)} />
                            <div style={{ height: '1px', backgroundColor: '#e5e7eb', margin: '2px 0' }} />
                            <Linea label="Total del documento" valor={fmt(montos.total)} fuerte />
                        </div>

                        {/* Abonos recibidos */}
                        {(abonos.length > 0 || pagoDirecto > 0.005) && (<>
                            <div style={{ fontSize: '13px', fontWeight: 600, color: '#1f2937', marginBottom: '6px' }}>Abonos recibidos</div>
                            <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '20px' }}>
                                <thead>
                                    <tr>
                                        <th style={th}>Fecha</th><th style={th}>Concepto</th>
                                        <th style={{ ...th, ...num }}>Bs.</th><th style={{ ...th, ...num }}>Monto USD</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {pagoDirecto > 0.005 && (
                                        <tr>
                                            <td style={td}>{fechaCorta(v.created_at)}</td><td style={td}>Pago registrado en la venta</td>
                                            <td style={{ ...td, ...num }}>{Number(v.pago_bs) > 0 ? fmtBs(v.pago_bs) : '—'}</td>
                                            <td style={{ ...td, ...num }}>{fmt(pagoDirecto)}</td>
                                        </tr>
                                    )}
                                    {abonos.map(a => (
                                        <tr key={a.id}>
                                            <td style={{ ...td, whiteSpace: 'nowrap' }}>{fechaCorta(a.fecha)}</td>
                                            <td style={td}>{a.concepto}{a.concepto === 'Pago' && metodo(a) ? <span style={{ color: '#6b7280' }}> · {metodo(a)}</span> : null}</td>
                                            <td style={{ ...td, ...num }}>{!a.retencion_id && !a.diferencial_id && Number(a.monto_bs) > 0 ? fmtBs(a.monto_bs) : '—'}</td>
                                            <td style={{ ...td, ...num }}>{fmt(a.usd)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </>)}

                        {/* Saldo */}
                        <div style={{ marginLeft: 'auto', width: 'min(340px, 100%)', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                            <Linea label="Total del documento" valor={fmt(montos.total)} />
                            {cobrado > 0.005 && <Linea label="Pagos y notas de crédito" valor={`− ${fmt(cobrado)}`} color="#16a34a" />}
                            {retRegistrada > 0.005 && <Linea label="Retenciones registradas" valor={`− ${fmt(retRegistrada)}`} color="#4338ca" />}
                            {retPendiente > 0.005 && <Linea label="Retención por recibir (estimada)" valor={`− ${fmt(retPendiente)}`} color="#4338ca" />}
                            {diferencial > 0.005 && <Linea label="Diferencial cambiario" valor={`− ${fmt(diferencial)}`} color="#b45309" />}
                            <div style={{ height: '1px', backgroundColor: '#1f2937', margin: '2px 0' }} />
                            <Linea label={pagada || saldo <= 0.01 ? 'Saldo' : 'Saldo por pagar'} valor={pagada || saldo <= 0.01 ? `${fmt(0)} · Pagada` : fmt(saldo)} fuerte />
                            {conBs && saldo > 0.01 && <Linea label={`Equivalente (BCV ${Number(tasaBcv).toLocaleString('es-VE')})`} valor={fmtBs(saldo * tasaBcv)} />}
                            {retPendiente > 0.005 && (
                                <div style={{ fontSize: '11px', color: '#6b7280', lineHeight: 1.4 }}>
                                    El saldo descuenta la retención que le corresponde aplicar; se da por pagada al recibir el comprobante.
                                </div>
                            )}
                        </div>

                        <div style={{ marginTop: '28px', paddingTop: '10px', borderTop: '1px solid #e5e7eb', fontSize: '10px', color: '#9ca3af', textAlign: 'center' }}>
                            Documento informativo de cuenta por cobrar. No sustituye la factura fiscal.
                        </div>
                    </>)}
            </div>
        </>,
        document.body
    )
}

function BadgeCobro({ estado }) {
    const e = { pendiente: ['#fef9c3', '#854d0e'], parcial: ['#dbeafe', '#1e40af'], pagado: ['#dcfce7', '#166534'], anulado: ['#f3f4f6', '#6b7280'] }
    const [bg, color] = e[estado] || e.pendiente
    return <span style={{ backgroundColor: bg, color, padding: '2px 10px', borderRadius: '20px', fontSize: '12px', fontWeight: 500 }}>{estado}</span>
}

function BadgeNC({ estado, sinCredito }) {
    const cfg = {
        sin_credito: { bg: '#f3f4f6', color: '#374151', label: 'Sin crédito' },
        en_revision: { bg: '#eff6ff', color: '#1e40af', label: 'Por aprobar' },
        pendiente:   { bg: '#fffbeb', color: '#854d0e', label: 'Pendiente' },
        parcial:     { bg: '#fef3c7', color: '#92400e', label: 'Parcial' },
        aplicada:    { bg: '#dcfce7', color: '#166534', label: 'Aplicada' },
        reembolsada: { bg: '#dbeafe', color: '#1e40af', label: 'Reembolsada' },
        anulada:     { bg: '#f3f4f6', color: '#6b7280', label: 'Anulada' },
    }
    const { bg, color, label } = (sinCredito && estado !== 'anulada' ? cfg.sin_credito : cfg[estado]) || cfg.pendiente
    return <span style={{ backgroundColor: bg, color, padding: '2px 10px', borderRadius: '20px', fontSize: '12px', fontWeight: 500 }}>{label}</span>
}

// ── Detalle de Nota de Crédito ─────────────────────────────────
function DetalleNC({ nc, onCerrar }) {
    const { perfil } = useAuth()
    const [items, setItems] = useState([])
    const [facturaAplicada, setFacturaAplicada] = useState(null)
    const [aplicado, setAplicado] = useState(0)
    const [loading, setLoading] = useState(true)

    useEffect(() => {
        async function cargar() {
            const [{ data: itemsData }, { data: cobroData }] = await Promise.all([
                supabase.from('devolucion_items')
                    .select('cantidad_devuelta, precio_unitario, tipo_linea, concepto, aplica_iva, precio_incluye_iva, productos_terminados(nombre, sku)')
                    .eq('devolucion_id', nc.id),
                // Una NC aplicada puede tener varios cobros si se repartió entre
                // facturas: se muestra a cuál se aplicó cuando fue una sola.
                nc.estado_nc === 'aplicada' || nc.estado_nc === 'parcial'
                    ? supabase.from('cobros').select('venta_id, monto_usd, ventas(numero_factura)').eq('devolucion_id', nc.id)
                    : Promise.resolve({ data: null }),
            ])
            setItems(itemsData || [])
            const facturas = [...new Set((cobroData || []).map(c => c.ventas?.numero_factura).filter(Boolean))]
            if (facturas.length) setFacturaAplicada(facturas.join(', '))
            setAplicado((cobroData || []).reduce((s, c) => s + Number(c.monto_usd || 0), 0))
            setLoading(false)
        }
        cargar()
    }, [nc.id])

    // Documento emitido: mandan los montos guardados (las NC anteriores a la Fase 0
    // se completaron en iva_base_imponible_fase1.sql).
    const { total, subtotal, iva } = totalesGuardados(nc, 'monto_devuelto')
    // Saldo derivado de las aplicaciones, igual que el saldo de una factura.
    const disponible = Math.max(0, total - aplicado)

    const Row = ({ label, value, mono, bold }) => (
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
            <span style={{ color: '#6b7280' }}>{label}</span>
            <span style={{ color: '#1f2937', fontWeight: bold ? 700 : 500, fontFamily: mono ? 'monospace' : 'inherit' }}>{value}</span>
        </div>
    )

    return (
        <>
            <style>{`@media print { .no-print { display: none !important; } .solo-print { display: flex !important; } .print-target { max-width: none !important; box-shadow: none !important; position: static !important; transform: none !important; border-radius: 0 !important; max-height: none !important; overflow: visible !important; } }`}</style>
            <div className="no-print" onClick={onCerrar} style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.4)', zIndex: 40 }} />
            <div className="print-target" style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', backgroundColor: '#fff', borderRadius: '16px', padding: '28px', width: '540px', zIndex: 50, boxShadow: '0 20px 60px rgba(0,0,0,0.2)', maxHeight: '90vh', overflowY: 'auto' }}>

                {/* Header */}
                <div className="no-print" style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '20px' }}>
                    <h2 style={{ fontSize: '17px', fontWeight: 700, color: '#1f2937', margin: 0 }}>{nc.numero_nc || 'Nota de Crédito'}</h2>
                    <BadgeNC estado={nc.estado_nc} sinCredito={nc.genera_credito === false} />
                    <button onClick={() => window.print()}
                        style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '6px', padding: '6px 14px', borderRadius: '8px', fontSize: '13px', border: '1px solid #e5e7eb', backgroundColor: '#fff', color: '#374151', cursor: 'pointer' }}>
                        🖨️ Imprimir
                    </button>
                    <button onClick={onCerrar} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af' }}><X size={20} /></button>
                </div>

                {/* Membrete — solo al imprimir, para que el papel sea un documento */}
                <div className="solo-print" style={{ display: 'none', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '24px' }}>
                    <div>
                        <div style={{ fontSize: '16px', fontWeight: 700, color: '#1f2937' }}>{perfil?.empresas?.nombre || 'Mi Empresa'}</div>
                        <div style={{ fontSize: '12px', color: '#6b7280' }}>RIF: {perfil?.empresas?.rif || ''}</div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                        <div style={{ fontSize: '14px', fontWeight: 600, color: '#6b7280' }}>Nota de Crédito</div>
                        <div style={{ fontSize: '20px', fontWeight: 700, color: '#d97706', fontFamily: 'monospace' }}>{nc.numero_nc || '—'}</div>
                    </div>
                </div>

                {/* Info general */}
                <div style={{ backgroundColor: '#f9fafb', borderRadius: '10px', padding: '14px 16px', marginBottom: '20px', display: 'flex', flexDirection: 'column', gap: '7px' }}>
                    <Row label="N° Nota de Crédito" value={nc.numero_nc || '—'} mono />
                    <Row label="Cliente" value={nc.clientes?.nombre || '—'} />
                    <Row label="Nota de Entrega origen" value={nc.ventas?.numero_factura || '—'} mono />
                    {nc.ventas?.nro_referencia && <Row label="Factura" value={nc.ventas.nro_referencia} mono />}
                    {nc.referencia_fiscal && <Row label="Referencia fiscal" value={nc.referencia_fiscal} mono />}
                    <Row label="Fecha emisión" value={new Date(nc.fecha_emision || nc.created_at).toLocaleDateString('es-VE')} />
                    <Row label="Origen" value={nc.origen === 'manual' ? 'Emisión manual' : 'Devolución de mercancía'} />
                    <Row label="Alcance" value={nc.es_total ? 'Total' : 'Parcial'} />
                    {nc.genera_credito === false && <Row label="Crédito" value="No rebaja la deuda del cliente (reposición de mercancía)" />}
                    {nc.motivo && <Row label="Motivo" value={nc.motivo} />}
                    <div style={{ height: '1px', backgroundColor: '#e5e7eb', margin: '2px 0' }} />
                    <Row label="Base imponible" value={fmt(subtotal)} />
                    <Row label="IVA" value={fmt(iva)} />
                    <Row label="Monto NC" value={fmt(total)} bold />
                    {aplicado > 0.01 && <>
                        <Row label="Aplicado" value={`− ${fmt(aplicado)}`} />
                        <Row label="Disponible" value={fmt(disponible)} bold />
                    </>}
                    {facturaAplicada && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginTop: '2px' }}>
                            <span style={{ color: '#6b7280' }}>Aplicada a factura</span>
                            <span style={{ color: '#16a34a', fontWeight: 600, fontFamily: 'monospace' }}>{facturaAplicada}</span>
                        </div>
                    )}
                    {(nc.estado_nc === 'reembolsada' || nc.estado_nc === 'anulada') && nc.fecha_liquidacion && (
                        <Row label="Fecha liquidación" value={new Date(nc.fecha_liquidacion).toLocaleDateString('es-VE')} />
                    )}
                    {(nc.estado_nc === 'reembolsada' || nc.estado_nc === 'anulada') && nc.nota_liquidacion && (
                        <Row label="Detalle" value={nc.nota_liquidacion} />
                    )}
                    {nc.motivo_anulacion && <Row label="Motivo de anulación" value={nc.motivo_anulacion} />}
                </div>

                {/* Productos incluidos */}
                {loading
                    ? <div style={{ textAlign: 'center', color: '#9ca3af', padding: '20px', fontSize: '13px' }}>Cargando...</div>
                    : items.length > 0 && (
                        <div>
                            <p style={{ fontSize: '12px', fontWeight: 600, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 10px' }}>Detalle</p>
                            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                                <thead>
                                    <tr style={{ backgroundColor: '#f9fafb', borderBottom: '1px solid #e5e7eb' }}>
                                        <th style={{ padding: '8px 12px', textAlign: 'left', color: '#6b7280', fontWeight: 500 }}>Concepto</th>
                                        <th style={{ padding: '8px 12px', textAlign: 'right', color: '#6b7280', fontWeight: 500 }}>Cant.</th>
                                        <th style={{ padding: '8px 12px', textAlign: 'right', color: '#6b7280', fontWeight: 500 }}>P. Unit.</th>
                                        <th style={{ padding: '8px 12px', textAlign: 'center', color: '#6b7280', fontWeight: 500 }}>IVA</th>
                                        <th style={{ padding: '8px 12px', textAlign: 'right', color: '#6b7280', fontWeight: 500 }}>Subtotal</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {items.map((it, i) => (
                                        <tr key={i} style={{ borderBottom: '1px solid #f3f4f6' }}>
                                            <td style={{ padding: '10px 12px', color: '#1f2937' }}>
                                                {it.tipo_linea === 'valor'
                                                    ? it.concepto || '—'
                                                    : it.productos_terminados?.nombre || '—'}
                                                {it.tipo_linea !== 'valor' && it.productos_terminados?.sku && (
                                                    <span style={{ display: 'block', fontSize: '11px', color: '#9ca3af', fontFamily: 'monospace' }}>{it.productos_terminados.sku}</span>
                                                )}
                                            </td>
                                            <td style={{ padding: '10px 12px', textAlign: 'right', color: '#374151' }}>{it.cantidad_devuelta}</td>
                                            <td style={{ padding: '10px 12px', textAlign: 'right', color: '#374151' }}>{fmt(precioBaseItem(it))}</td>
                                            <td style={{ padding: '10px 12px', textAlign: 'center', color: '#6b7280', fontSize: '12px' }}>{(it.aplica_iva ?? true) ? '16%' : 'Exento'}</td>
                                            <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 600, color: '#1f2937' }}>{fmt((it.cantidad_devuelta || 0) * precioBaseItem(it))}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}

                {['pendiente', 'parcial'].includes(nc.estado_nc) && (
                    <div style={{ marginTop: '16px', backgroundColor: '#fffbeb', border: '1px solid #fcd34d', borderRadius: '8px', padding: '10px 14px', fontSize: '13px', color: '#854d0e' }}>
                        {nc.estado_nc === 'parcial'
                            ? `Esta NC se aplicó en parte y le quedan ${fmt(disponible)} disponibles. Vuelve a ofrecerse al cobrar otra factura del cliente, o puede liquidarse desde la lista.`
                            : 'Esta NC está pendiente. Aparecerá disponible al cobrar cualquier factura del cliente, o puede liquidarse directamente desde la lista.'}
                    </div>
                )}
                {nc.estado_nc === 'reembolsada' && (
                    <div style={{ marginTop: '16px', backgroundColor: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '8px', padding: '10px 14px', fontSize: '13px', color: '#1e40af' }}>
                        Se reembolsó el monto directamente al cliente sin aplicarse a una factura.
                    </div>
                )}
                {nc.estado_nc === 'anulada' && (
                    <div style={{ marginTop: '16px', backgroundColor: '#f9fafb', border: '1px solid #e5e7eb', borderRadius: '8px', padding: '10px 14px', fontSize: '13px', color: '#6b7280' }}>
                        Esta NC fue anulada sin reembolso.
                    </div>
                )}
            </div>
        </>
    )
}

// ── Modal liquidar NC ──────────────────────────────────────────
function ModalLiquidarNC({ nc, onCerrar, onLiquidado }) {
    const METODOS = ['Efectivo', 'Transferencia', 'Pago Móvil', 'Zelle', 'Otros']
    const [tipo, setTipo] = useState('reembolso')
    const [metodo, setMetodo] = useState('Efectivo')
    const [nota, setNota] = useState('')
    const [guardando, setGuardando] = useState(false)
    const [error, setError] = useState('')

    async function confirmar() {
        setGuardando(true); setError('')
        const nuevoEstado = tipo === 'reembolso' ? 'reembolsada' : 'anulada'
        const notaFinal = tipo === 'reembolso'
            ? `Reembolso vía ${metodo}${nota ? ' — ' + nota : ''}`
            : (nota || 'Anulada sin reembolso')
        const { error: err } = await supabase.from('devoluciones').update({
            estado_nc: nuevoEstado,
            nota_liquidacion: notaFinal,
            fecha_liquidacion: new Date().toISOString(),
        }).eq('id', nc.id)
        setGuardando(false)
        if (err) { setError(err.message); return }
        onLiquidado()
    }

    return (
        <>
            <div onClick={onCerrar} style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.4)', zIndex: 40 }} />
            <div style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', backgroundColor: '#fff', borderRadius: '16px', padding: '28px', width: '420px', zIndex: 50, boxShadow: '0 20px 60px rgba(0,0,0,0.2)' }}>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
                    <h2 style={{ fontSize: '17px', fontWeight: 700, color: '#1f2937', margin: 0 }}>Liquidar nota de crédito</h2>
                    <button onClick={onCerrar} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af' }}><X size={20} /></button>
                </div>

                {/* Resumen NC */}
                <div style={{ backgroundColor: '#f9fafb', borderRadius: '10px', padding: '12px 16px', marginBottom: '20px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: '4px' }}>
                        <span style={{ color: '#6b7280' }}>N° NC</span>
                        <span style={{ fontFamily: 'monospace', fontWeight: 600, color: '#1f2937' }}>{nc.numero_nc}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: '4px' }}>
                        <span style={{ color: '#6b7280' }}>Cliente</span>
                        <span style={{ fontWeight: 500, color: '#1f2937' }}>{nc.clientes?.nombre || '—'}</span>
                    </div>
                    <div style={{ height: '1px', backgroundColor: '#e5e7eb', margin: '8px 0' }} />
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '15px', fontWeight: 700 }}>
                        <span style={{ color: '#6b7280' }}>Monto</span>
                        <span style={{ color: '#1f2937' }}>{fmt(nc.monto_devuelto)}</span>
                    </div>
                </div>

                {/* Tipo */}
                <div style={{ marginBottom: '16px' }}>
                    <label style={{ fontSize: '12px', fontWeight: 500, color: '#6b7280', display: 'block', marginBottom: '8px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Tipo de liquidación</label>
                    <div style={{ display: 'flex', gap: '10px' }}>
                        <button onClick={() => setTipo('reembolso')}
                            style={{ flex: 1, padding: '12px 8px', borderRadius: '10px', fontSize: '13px', fontWeight: 500, border: '2px solid', cursor: 'pointer', textAlign: 'center', borderColor: tipo === 'reembolso' ? '#1d4ed8' : '#e5e7eb', backgroundColor: tipo === 'reembolso' ? '#eff6ff' : '#fff', color: tipo === 'reembolso' ? '#1d4ed8' : '#6b7280' }}>
                            <div style={{ fontSize: '20px', marginBottom: '4px' }}>💸</div>
                            <div style={{ fontWeight: 600 }}>Reembolso</div>
                            <div style={{ fontSize: '11px', opacity: 0.75, marginTop: '2px' }}>Se devuelve el dinero</div>
                        </button>
                        <button onClick={() => setTipo('anular')}
                            style={{ flex: 1, padding: '12px 8px', borderRadius: '10px', fontSize: '13px', fontWeight: 500, border: '2px solid', cursor: 'pointer', textAlign: 'center', borderColor: tipo === 'anular' ? '#6b7280' : '#e5e7eb', backgroundColor: tipo === 'anular' ? '#f9fafb' : '#fff', color: tipo === 'anular' ? '#374151' : '#6b7280' }}>
                            <div style={{ fontSize: '20px', marginBottom: '4px' }}>✕</div>
                            <div style={{ fontWeight: 600 }}>Anular</div>
                            <div style={{ fontSize: '11px', opacity: 0.75, marginTop: '2px' }}>Sin reembolso</div>
                        </button>
                    </div>
                </div>

                {/* Método (solo reembolso) */}
                {tipo === 'reembolso' && (
                    <div style={{ marginBottom: '16px' }}>
                        <label style={{ fontSize: '12px', fontWeight: 500, color: '#374151', display: 'block', marginBottom: '8px' }}>Método de reembolso</label>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                            {METODOS.map(m => (
                                <button key={m} onClick={() => setMetodo(m)}
                                    style={{ padding: '6px 14px', borderRadius: '8px', fontSize: '13px', border: '1px solid', cursor: 'pointer', borderColor: metodo === m ? '#16a34a' : '#e5e7eb', backgroundColor: metodo === m ? '#f0fdf4' : '#fff', color: metodo === m ? '#16a34a' : '#6b7280', fontWeight: metodo === m ? 600 : 400 }}>
                                    {m}
                                </button>
                            ))}
                        </div>
                    </div>
                )}

                {/* Nota */}
                <div style={{ marginBottom: '20px' }}>
                    <label style={{ fontSize: '12px', fontWeight: 500, color: '#374151', display: 'block', marginBottom: '6px' }}>Nota (opcional)</label>
                    <input value={nota} onChange={e => setNota(e.target.value)}
                        placeholder={tipo === 'reembolso' ? 'Ej: Transferencia ref. 12345' : 'Ej: Cliente no reclamará el crédito'}
                        style={{ width: '100%', padding: '8px 12px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '14px', boxSizing: 'border-box' }} />
                </div>

                {error && <div style={{ backgroundColor: '#fef2f2', border: '1px solid #fecaca', borderRadius: '8px', padding: '10px', fontSize: '13px', color: '#dc2626', marginBottom: '12px' }}>{error}</div>}

                <button onClick={confirmar} disabled={guardando}
                    style={{ width: '100%', backgroundColor: tipo === 'reembolso' ? '#1d4ed8' : '#6b7280', color: '#fff', border: 'none', borderRadius: '10px', padding: '13px', fontSize: '15px', fontWeight: 700, cursor: guardando ? 'default' : 'pointer', opacity: guardando ? 0.7 : 1 }}>
                    {guardando ? 'Guardando...' : tipo === 'reembolso' ? `Confirmar reembolso de ${fmt(nc.monto_devuelto)}` : 'Confirmar anulación'}
                </button>
            </div>
        </>
    )
}

// ══════════════════════════════════════════════════════════════
// Tab Anular NE — anular notas de entrega facturadas NO despachadas
// (solo finanzas/administración; el gate de rol está en el componente raíz)
// ══════════════════════════════════════════════════════════════
function TabAnularNE() {
    const { perfil } = useAuth()
    const [rows, setRows] = useState([])
    const [loading, setLoading] = useState(true)
    const [modal, setModal] = useState(null) // fila a anular
    const [orden, ordenarPor] = useOrden({ col: 'emision', dir: 'desc' }, ['nota', 'pedido', 'emision', 'total'])

    async function cargar() {
        setLoading(true)
        // Candidatos = pedidos facturados (aún no despachados) y su venta/NE
        const { data: peds } = await conTodas(() => supabase.from('pedidos')
            .select('id, numero_pedido, venta_id, cliente_id, clientes(nombre)')
            .eq('empresa_id', perfil.empresa_id)
            .eq('estado', 'facturado')
            .not('venta_id', 'is', null)
            .order('created_at', { ascending: false }).order('id'))
        const ventaIds = [...new Set((peds || []).map(p => p.venta_id).filter(Boolean))]
        let ventasMap = {}
        if (ventaIds.length > 0) {
            const { data: vts } = await supabase.from('ventas')
                .select('id, numero_factura, nro_referencia, total, estado_cobro, created_at')
                .in('id', ventaIds)
            vts?.forEach(v => { ventasMap[v.id] = v })
        }
        const filas = (peds || []).map(p => {
            const v = ventasMap[p.venta_id]
            return v ? {
                pedidoId: p.id, numeroPedido: p.numero_pedido,
                clienteNombre: p.clientes?.nombre || '—',
                ventaId: v.id, numeroFactura: v.numero_factura, referencia: v.nro_referencia,
                total: v.total, estadoCobro: v.estado_cobro, fecha: v.created_at,
            } : null
        }).filter(Boolean)
        setRows(filas)
        setLoading(false)
    }
    useEffect(() => { cargar() }, [])

    return (
        <>
            <div style={{ backgroundColor: '#fffbeb', border: '1px solid #fde68a', borderRadius: '10px', padding: '12px 16px', marginBottom: '16px', fontSize: '13px', color: '#92400e' }}>
                Notas de entrega ya <strong>facturadas</strong> (contabilizadas en CxC e inventario) que <strong>no serán despachadas</strong>.
                Al anular se revierte el inventario al almacén que elijas, se eliminan los cobros y la nota sale de CxC.
            </div>

            <div style={estiloTarjetaTabla}>
                {loading ? <div style={{ padding: '48px', textAlign: 'center', color: '#9ca3af', fontSize: '14px' }}>Cargando...</div>
                    : rows.length === 0 ? <div style={{ padding: '48px', textAlign: 'center', color: '#9ca3af', fontSize: '14px' }}>No hay notas facturadas pendientes de despacho</div>
                        : (
                            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                <thead>
                                    <tr>
                                        {[['Nota de Entrega', 'nota'], ['Factura', 'factura'], ['N° Pedido', 'pedido'], ['Cliente', 'cliente'],
                                          ['Emisión', 'emision'], ['Total', 'total'], ['Estado', 'estado'], ['', null]].map(([h, col], i) => (
                                            <ThOrden key={i} col={col} orden={orden} onOrdenar={ordenarPor} top={0} align={i === 5 ? 'right' : 'left'}>{h}</ThOrden>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {ordenarFilas(rows, {
                                        nota: r => r.numeroFactura,
                                        factura: r => r.referencia,
                                        pedido: r => r.numeroPedido,
                                        cliente: r => r.clienteNombre,
                                        emision: r => r.fecha,
                                        total: r => Number(r.total || 0),
                                        estado: r => r.estadoCobro,
                                    }, orden).map(r => (
                                        <tr key={r.ventaId} style={{ borderBottom: '1px solid #f3f4f6' }}>
                                            <td style={{ padding: '12px 14px', fontSize: '13px', fontFamily: 'monospace', color: '#374151' }}>{r.numeroFactura}</td>
                                            <td style={{ padding: '12px 14px', fontSize: '13px', fontFamily: 'monospace', color: r.referencia ? '#374151' : '#d1d5db' }}>{r.referencia || '—'}</td>
                                            <td style={{ padding: '12px 14px', fontSize: '13px', fontFamily: 'monospace', color: '#374151' }}>{r.numeroPedido || '—'}</td>
                                            <td style={{ padding: '12px 14px', fontSize: '13px', color: '#1f2937' }}>{r.clienteNombre}</td>
                                            <td style={{ padding: '12px 14px', fontSize: '13px', color: '#6b7280' }}>{new Date(r.fecha).toLocaleDateString('es-VE')}</td>
                                            <td style={{ padding: '12px 14px', fontSize: '13px', fontWeight: 600, color: '#1f2937', textAlign: 'right' }}>{fmt(r.total)}</td>
                                            <td style={{ padding: '12px 14px' }}><BadgeCobro estado={r.estadoCobro} /></td>
                                            <td style={{ padding: '12px 14px' }}>
                                                <button onClick={() => setModal(r)}
                                                    style={{ display: 'flex', alignItems: 'center', gap: '4px', backgroundColor: '#dc2626', color: '#fff', border: 'none', borderRadius: '6px', padding: '5px 12px', fontSize: '12px', fontWeight: 500, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                                                    <Ban size={12} /> Anular
                                                </button>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        )}
            </div>

            {modal && <ModalAnularNE fila={modal} onCerrar={() => setModal(null)} onAnulada={() => { setModal(null); cargar() }} />}
        </>
    )
}

function ModalAnularNE({ fila, onCerrar, onAnulada }) {
    const { perfil } = useAuth()
    const [almacenes, setAlmacenes] = useState([])
    const [almacenId, setAlmacenId] = useState('')
    const [motivo, setMotivo] = useState('')
    const [guardando, setGuardando] = useState(false)
    const [error, setError] = useState('')

    useEffect(() => {
        supabase.from('almacenes').select('id, nombre, es_default')
            .eq('empresa_id', perfil.empresa_id).eq('activo', true).order('nombre')
            .then(({ data }) => {
                setAlmacenes(data || [])
                const def = (data || []).find(a => a.es_default) || (data || [])[0]
                if (def) setAlmacenId(def.id)
            })
    }, [])

    async function confirmar() {
        if (!almacenId) { setError('Selecciona el almacén destino'); return }
        if (!motivo.trim()) { setError('El motivo es obligatorio'); return }
        setGuardando(true); setError('')
        const { error: err } = await supabase.rpc('anular_nota_no_despachada', {
            p_venta_id: fila.ventaId,
            p_almacen_destino_id: almacenId,
            p_motivo: motivo.trim(),
        })
        setGuardando(false)
        if (err) { setError('Error: ' + err.message); return }
        onAnulada()
    }

    return (
        <>
            <div onClick={onCerrar} style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.4)', zIndex: 40 }} />
            <div style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', backgroundColor: '#fff', borderRadius: '16px', padding: '28px', width: '440px', zIndex: 50, boxShadow: '0 20px 60px rgba(0,0,0,0.2)', maxHeight: '90vh', overflowY: 'auto' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                    <h2 style={{ fontSize: '17px', fontWeight: 700, color: '#1f2937', margin: 0 }}>Anular nota de entrega</h2>
                    <button onClick={onCerrar} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af' }}><X size={20} /></button>
                </div>

                <div style={{ backgroundColor: '#f9fafb', borderRadius: '10px', padding: '12px 16px', marginBottom: '16px', fontSize: '13px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                        <span style={{ color: '#6b7280' }}>Nota / Pedido</span>
                        <span style={{ fontFamily: 'monospace', fontWeight: 600, color: '#1f2937' }}>{fila.numeroFactura} · {fila.numeroPedido || '—'}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: '#6b7280' }}>Cliente</span>
                        <span style={{ color: '#1f2937' }}>{fila.clienteNombre}</span>
                    </div>
                </div>

                <div style={{ backgroundColor: '#fef2f2', border: '1px solid #fecaca', borderRadius: '8px', padding: '10px 14px', marginBottom: '16px', fontSize: '12px', color: '#991b1b' }}>
                    Se reintegrará el inventario al almacén elegido, se eliminarán los cobros de esta nota y la nota + el pedido quedarán <strong>anulados</strong>. Esta acción no se puede deshacer.
                </div>

                <div style={{ marginBottom: '14px' }}>
                    <label style={{ fontSize: '12px', fontWeight: 500, color: '#374151', display: 'block', marginBottom: '6px' }}>Almacén destino del inventario</label>
                    <select value={almacenId} onChange={e => setAlmacenId(e.target.value)}
                        style={{ width: '100%', padding: '9px 12px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '14px', backgroundColor: '#fff' }}>
                        <option value="">— Selecciona almacén —</option>
                        {almacenes.map(a => <option key={a.id} value={a.id}>{a.nombre}</option>)}
                    </select>
                </div>

                <div style={{ marginBottom: '16px' }}>
                    <label style={{ fontSize: '12px', fontWeight: 500, color: '#374151', display: 'block', marginBottom: '6px' }}>Motivo de anulación</label>
                    <textarea value={motivo} onChange={e => setMotivo(e.target.value)} rows={3}
                        placeholder="Ej: pedido cancelado por el cliente, error de facturación..."
                        style={{ width: '100%', padding: '9px 12px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '14px', resize: 'vertical', boxSizing: 'border-box', fontFamily: 'inherit' }} />
                </div>

                {error && <div style={{ backgroundColor: '#fef2f2', border: '1px solid #fecaca', borderRadius: '8px', padding: '10px', fontSize: '13px', color: '#dc2626', marginBottom: '12px' }}>{error}</div>}

                <button onClick={confirmar} disabled={guardando}
                    style={{ width: '100%', backgroundColor: '#dc2626', color: '#fff', border: 'none', borderRadius: '10px', padding: '13px', fontSize: '15px', fontWeight: 700, cursor: guardando ? 'default' : 'pointer', opacity: guardando ? 0.7 : 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                    <Ban size={16} /> {guardando ? 'Anulando...' : 'Confirmar anulación'}
                </button>
            </div>
        </>
    )
}
