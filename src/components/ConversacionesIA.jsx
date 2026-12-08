// Super Admin → empresa → IA: conversaciones del Asistente IA de los usuarios,
// para revisar el uso que se le da y mejorarlo. Solo lectura. La RLS de
// ia_conversaciones / ia_mensajes ya deja leer todo al superadmin.
import { useEffect, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { X } from 'lucide-react'
import { supabase } from '../lib/supabaseClient'
import { traerTodas } from '../lib/traerTodas'
import FiltroCombo from './FiltroCombo'
import { estiloMd } from './estiloMdAsistente'

const usd = (n, dec = 4) => `$${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })}`
const ymdCcs = (ts) => new Date(ts).toLocaleDateString('en-CA', { timeZone: 'America/Caracas' })
const fechaHora = (ts) => new Date(ts).toLocaleString('es-VE', { timeZone: 'America/Caracas', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']
const etiquetaMes = (m) => { const [a, n] = m.split('-'); return `${MESES[Number(n) - 1]} ${a}` }

const th = { textAlign: 'left', padding: '8px 12px', fontSize: '11px', fontWeight: 600, color: '#6b7280', textTransform: 'uppercase', borderBottom: '1px solid #e5e7eb' }
const td = { padding: '8px 12px', fontSize: '13px', color: '#374151', borderBottom: '1px solid #f3f4f6', verticalAlign: 'top' }

export default function ConversacionesIA({ empresaId, usuarios }) {
    const [convs, setConvs] = useState([])
    const [mensajes, setMensajes] = useState([])     // solo metadatos: para contar por mes
    const [cargando, setCargando] = useState(true)
    const [error, setError] = useState('')
    const [mes, setMes] = useState('')
    const [usuario, setUsuario] = useState('')
    const [abierta, setAbierta] = useState(null)

    useEffect(() => {
        let vivo = true
        async function cargar() {
            setCargando(true); setError('')
            try {
                const [c, m] = await Promise.all([
                    traerTodas(() => supabase.from('ia_conversaciones').select('id, usuario_id, titulo, created_at')
                        .eq('empresa_id', empresaId).order('id')),
                    traerTodas(() => supabase.from('ia_mensajes').select('conversacion_id, rol, costo_usd, created_at, ia_conversaciones!inner(empresa_id)')
                        .eq('ia_conversaciones.empresa_id', empresaId).order('id')),
                ])
                if (!vivo) return
                setConvs(c); setMensajes(m)
                // Por defecto, el mes más reciente con actividad
                const meses = [...new Set(m.map(x => ymdCcs(x.created_at).slice(0, 7)))].sort()
                setMes(meses.at(-1) || '')
            } catch (e) {
                console.error('Error cargando conversaciones IA:', e)
                if (vivo) setError('No se pudieron cargar las conversaciones')
            } finally {
                if (vivo) setCargando(false)
            }
        }
        cargar()
        return () => { vivo = false }
    }, [empresaId])

    const meses = [...new Set(mensajes.map(x => ymdCcs(x.created_at).slice(0, 7)))].sort().reverse()
    const nombre = (id) => usuarios[id] || 'Superadmin / otro'

    // Actividad de cada conversación dentro del mes elegido
    const act = {}
    mensajes.forEach(x => {
        if (mes && ymdCcs(x.created_at).slice(0, 7) !== mes) return
        const a = act[x.conversacion_id] || (act[x.conversacion_id] = { preguntas: 0, costo: 0, ultimo: x.created_at })
        if (x.rol === 'usuario') a.preguntas++
        a.costo += Number(x.costo_usd || 0)
        if (x.created_at > a.ultimo) a.ultimo = x.created_at
    })
    const filas = convs
        .filter(c => act[c.id] && (!usuario || c.usuario_id === usuario))
        .map(c => ({ ...c, ...act[c.id] }))
        .sort((a, b) => b.ultimo.localeCompare(a.ultimo))
    const totPreguntas = filas.reduce((s, f) => s + f.preguntas, 0)
    const totCosto = filas.reduce((s, f) => s + f.costo, 0)
    const opcionesUsuario = [...new Set(convs.map(c => c.usuario_id))].map(id => ({ value: id, label: nombre(id) }))
        .sort((a, b) => a.label.localeCompare(b.label))

    return (
        <div style={{ backgroundColor: '#fff', borderRadius: '12px', border: '1px solid #e5e7eb', overflow: 'clip' }}>
            <div style={{ padding: '14px 20px', display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                <div style={{ fontSize: '14px', fontWeight: 600, color: '#1f2937' }}>Conversaciones del asistente</div>
                <div style={{ marginLeft: 'auto', display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <FiltroCombo label="Mes" value={mes} onChange={setMes} placeholder="Todos los meses" width="160px"
                        options={meses.map(m => ({ value: m, label: etiquetaMes(m) }))} />
                    <FiltroCombo label="Usuario" value={usuario} onChange={setUsuario} placeholder="Todos los usuarios" width="200px"
                        options={opcionesUsuario} />
                </div>
            </div>

            {cargando ? <div style={{ padding: '0 20px 20px', fontSize: '13px', color: '#9ca3af' }}>Cargando…</div>
                : error ? <div style={{ padding: '0 20px 20px', fontSize: '13px', color: '#dc2626' }}>{error}</div>
                : filas.length === 0 ? <div style={{ padding: '0 20px 20px', fontSize: '13px', color: '#9ca3af' }}>Sin conversaciones en este período.</div>
                : (
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                        <thead><tr>
                            <th style={th}>Última actividad</th><th style={th}>Usuario</th><th style={th}>Conversación</th>
                            <th style={th}>Preguntas</th><th style={th}>Costo</th><th style={th}></th>
                        </tr></thead>
                        <tbody>
                            {filas.map(f => (
                                <tr key={f.id}>
                                    <td style={{ ...td, whiteSpace: 'nowrap' }}>{fechaHora(f.ultimo)}</td>
                                    <td style={{ ...td, whiteSpace: 'nowrap' }}>{nombre(f.usuario_id)}</td>
                                    <td style={td}>{f.titulo || '—'}</td>
                                    <td style={td}>{f.preguntas}</td>
                                    <td style={{ ...td, whiteSpace: 'nowrap' }}>{usd(f.costo)}</td>
                                    <td style={td}>
                                        <button onClick={() => setAbierta(f)}
                                            style={{ padding: '4px 12px', borderRadius: '6px', fontSize: '12px', border: '1px solid #d1d5db', backgroundColor: '#fff', color: '#374151', cursor: 'pointer' }}>
                                            Ver
                                        </button>
                                    </td>
                                </tr>
                            ))}
                            <tr>
                                <td colSpan={3} style={{ ...td, fontWeight: 600, borderBottom: 'none' }}>{filas.length} {filas.length === 1 ? 'conversación' : 'conversaciones'}</td>
                                <td style={{ ...td, fontWeight: 600, borderBottom: 'none' }}>{totPreguntas}</td>
                                <td style={{ ...td, fontWeight: 600, borderBottom: 'none' }}>{usd(totCosto)}</td>
                                <td style={{ ...td, borderBottom: 'none' }}></td>
                            </tr>
                        </tbody>
                    </table>
                )}

            {abierta && <ModalConversacion conv={abierta} usuarioNombre={nombre(abierta.usuario_id)} onCerrar={() => setAbierta(null)} />}
        </div>
    )
}

// La conversación completa, como la vio el usuario, más lo que consultó el
// asistente (herramientas, filas devueltas), el modelo y el costo de cada respuesta.
function ModalConversacion({ conv, usuarioNombre, onCerrar }) {
    const [msgs, setMsgs] = useState(null)
    const [error, setError] = useState('')

    useEffect(() => {
        supabase.from('ia_mensajes').select('id, rol, contenido, herramientas, modelo, costo_usd, created_at')
            .eq('conversacion_id', conv.id).order('created_at').order('id')
            .then(({ data, error: e }) => { if (e) setError('No se pudo cargar la conversación'); else setMsgs(data || []) })
    }, [conv.id])

    return (
        <>
            <style>{estiloMd}</style>
            <div onClick={onCerrar} style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.4)', zIndex: 40 }} />
            <div style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', backgroundColor: '#fff', borderRadius: '16px', width: 'min(820px, calc(100vw - 32px))', maxHeight: '90vh', zIndex: 50, boxShadow: '0 20px 60px rgba(0,0,0,0.2)', display: 'flex', flexDirection: 'column', boxSizing: 'border-box' }}>
                <div style={{ padding: '18px 24px', borderBottom: '1px solid #e5e7eb', display: 'flex', alignItems: 'flex-start', gap: '12px' }}>
                    <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: '16px', fontWeight: 700, color: '#1f2937' }}>{conv.titulo || 'Conversación'}</div>
                        <div style={{ fontSize: '12px', color: '#6b7280', marginTop: '2px' }}>{usuarioNombre} · iniciada el {fechaHora(conv.created_at)}</div>
                    </div>
                    <button onClick={onCerrar} style={{ marginLeft: 'auto', background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af' }}><X size={20} /></button>
                </div>
                <div style={{ padding: '20px 24px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '14px' }}>
                    {error ? <div style={{ color: '#dc2626', fontSize: '13px' }}>{error}</div>
                        : !msgs ? <div style={{ color: '#9ca3af', fontSize: '13px' }}>Cargando…</div>
                        : msgs.map(m => m.rol === 'usuario' ? (
                            <div key={m.id} style={{ alignSelf: 'flex-end', maxWidth: '80%' }}>
                                <div style={{ backgroundColor: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '12px', padding: '8px 12px', fontSize: '14px', color: '#1e3a8a', whiteSpace: 'pre-wrap' }}>{m.contenido}</div>
                                <div style={{ fontSize: '11px', color: '#9ca3af', textAlign: 'right', marginTop: '2px' }}>{fechaHora(m.created_at)}</div>
                            </div>
                        ) : (
                            <div key={m.id} style={{ alignSelf: 'flex-start', maxWidth: '92%' }}>
                                <div style={{ backgroundColor: '#f9fafb', border: '1px solid #e5e7eb', borderRadius: '12px', padding: '10px 14px' }}>
                                    <div className="md-asistente"><ReactMarkdown remarkPlugins={[remarkGfm]}>{m.contenido || ''}</ReactMarkdown></div>
                                </div>
                                {(m.herramientas || []).length > 0 && (
                                    <div style={{ fontSize: '11px', color: '#6b7280', marginTop: '4px', lineHeight: 1.5 }}>
                                        Consultó: {m.herramientas.map((h, i) => (
                                            <span key={i} title={h.argumentos ? JSON.stringify(h.argumentos) : undefined}
                                                style={{ display: 'inline-block', backgroundColor: '#f3f4f6', borderRadius: '6px', padding: '0 6px', margin: '0 4px 2px 0', cursor: h.argumentos ? 'help' : 'default' }}>
                                                {h.etiqueta || h.nombre}{h.filas != null ? ` · ${h.filas} filas` : ''}{h.recortado ? ' (recortado)' : ''}
                                            </span>
                                        ))}
                                    </div>
                                )}
                                <div style={{ fontSize: '11px', color: '#9ca3af', marginTop: '2px' }}>
                                    {fechaHora(m.created_at)}{m.modelo ? ` · ${String(m.modelo).replace(/^.*\//, '')}` : ''}{m.costo_usd != null ? ` · ${usd(m.costo_usd)}` : ''}
                                </div>
                            </div>
                        ))}
                </div>
            </div>
        </>
    )
}
