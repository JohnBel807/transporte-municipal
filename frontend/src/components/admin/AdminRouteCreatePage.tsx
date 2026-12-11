import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../../services/apiClient'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MapContainer, TileLayer, Marker, Popup, useMapEvents } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'

delete (L.Icon.Default.prototype as any)._getIconUrl
L.Icon.Default.mergeOptions({
  iconRetinaUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon-2x.png',
  iconUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon.png',
  shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png',
})

interface Waypoint {
  sequence_order: number
  place_name: string
  latitude: number
  longitude: number
  is_terminal: boolean
  estimated_wait_min: number
}
interface RouteForm {
  route_name: string
  description: string
  base_fare: number
  estimated_duration_min: number
  tolerance_m: number
  waypoints: Waypoint[]
}

const EMPTY_WAYPOINT = (): Waypoint => ({
  sequence_order: 0, place_name: '', latitude: 0, longitude: 0, is_terminal: false, estimated_wait_min: 0,
})

const inputCls = `w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-teal-500 transition`

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-xs font-medium text-slate-400 mb-1.5">{label}</label>
      {children}
    </div>
  )
}

async function reverseGeocode(lat: number, lng: number): Promise<string> {
  try {
    const r = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&accept-language=es&zoom=17`,
      { headers: { Accept: 'application/json' } },
    )
    if (!r.ok) return ''
    const d = await r.json()
    const a = d.address || {}
    const main = d.name || a.road || a.pedestrian || a.neighbourhood || a.suburb || a.hamlet || a.village || ''
    const town = a.town || a.city || a.village || a.municipality || a.county || ''
    const label = [main, town].filter(Boolean).join(', ')
    if (label) return label
    return (d.display_name as string | undefined)?.split(',').slice(0, 2).join(',').trim() || ''
  } catch {
    return ''
  }
}

function MapClickHandler({ onSelectLocation }: { onSelectLocation: (lat: number, lng: number) => void }) {
  useMapEvents({ click(e) { onSelectLocation(e.latlng.lat, e.latlng.lng) } })
  return null
}

interface DriverRow {
  id?: string
  driver_id?: string
  driverId?: string
  full_name?: string
  name?: string
  driver_type?: string
  plate?: string
  taxi_municipality?: string
}

export function AdminRouteCreatePage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [selectedWpIdx, setSelectedWpIdx] = useState<number>(0)
  const [geocoding, setGeocoding] = useState(false)
  const [driverId, setDriverId] = useState('')

  // Conductores para asignar la ruta
  const { data: drivers = [], isLoading: loadingDrivers } = useQuery<DriverRow[]>({
    queryKey: ['admin-drivers-for-route'],
    queryFn: async () => {
      const raw = (await api.get('/admin/drivers')).data
      const list: DriverRow[] = Array.isArray(raw) ? raw : (raw?.drivers ?? [])
      // El id del conductor puede venir como id / driver_id / driverId.
      // Solo se aceptan ids con forma de UUID (evita mandar el texto de la opción).
      const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      return list
        .map(d => ({ ...d, id: d.id ?? d.driver_id ?? d.driverId }))
        .filter(d => typeof d.id === 'string' && uuidRe.test(d.id))
    },
  })

  const [form, setForm] = useState<RouteForm>({
    route_name: '',
    description: '',
    base_fare: 3500,
    estimated_duration_min: 30,
    tolerance_m: 300,
    waypoints: [
      { ...EMPTY_WAYPOINT(), sequence_order: 0, is_terminal: true },
      { ...EMPTY_WAYPOINT(), sequence_order: 1, is_terminal: true },
    ],
  })

  const setField = (k: keyof RouteForm, v: any) => setForm(prev => ({ ...prev, [k]: v }))
  const setWaypoint = (idx: number, k: keyof Waypoint, v: any) =>
    setForm(prev => {
      const wps = [...prev.waypoints]
      wps[idx] = { ...wps[idx], [k]: v }
      return { ...prev, waypoints: wps }
    })

  const addWaypoint = () =>
    setForm(prev => ({
      ...prev,
      waypoints: [
        ...prev.waypoints.slice(0, -1),
        { ...EMPTY_WAYPOINT(), sequence_order: prev.waypoints.length - 1 },
        { ...prev.waypoints[prev.waypoints.length - 1], sequence_order: prev.waypoints.length },
      ],
    }))

  const removeWaypoint = (idx: number) => {
    if (form.waypoints.length <= 2) return
    setForm(prev => {
      const wps = prev.waypoints.filter((_, i) => i !== idx).map((w, i) => ({ ...w, sequence_order: i }))
      return { ...prev, waypoints: wps }
    })
  }

  const handleMapClick = async (lat: number, lng: number) => {
    const idx = selectedWpIdx
    const rlat = Number(lat.toFixed(6))
    const rlng = Number(lng.toFixed(6))
    setWaypoint(idx, 'latitude', rlat)
    setWaypoint(idx, 'longitude', rlng)
    setGeocoding(true)
    const name = await reverseGeocode(rlat, rlng)
    setGeocoding(false)
    if (name) setWaypoint(idx, 'place_name', name)
  }

  const mutation = useMutation({
    mutationFn: (data: RouteForm) => api.post('/routes/admin/create', { driver_id: driverId, ...data }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['driver-routes'] })
      alert('Ruta creada y asignada al conductor. El conductor debe activarla desde su app.')
      navigate('/routes')
    },
    onError: (err: any) => alert(err?.response?.data?.detail ?? 'Error al crear la ruta'),
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!driverId) { alert('Elige a qué conductor se asigna la ruta.'); return }
    const sinUbicar = form.waypoints.findIndex(w => !w.latitude || !w.longitude)
    if (sinUbicar !== -1) {
      alert(`Falta ubicar en el mapa la parada #${sinUbicar + 1}. Selecciónala y toca el mapa.`)
      setSelectedWpIdx(sinUbicar)
      return
    }
    const sinNombre = form.waypoints.findIndex(w => !w.place_name.trim())
    if (sinNombre !== -1) {
      alert(`Falta el nombre de la parada #${sinNombre + 1}.`)
      setSelectedWpIdx(sinNombre)
      return
    }
    mutation.mutate({
      ...form,
      base_fare: Number(form.base_fare),
      estimated_duration_min: Number(form.estimated_duration_min),
      tolerance_m: Number(form.tolerance_m),
      waypoints: form.waypoints.map(w => ({
        ...w,
        latitude: Number(w.latitude),
        longitude: Number(w.longitude),
        estimated_wait_min: Number(w.estimated_wait_min),
      })),
    })
  }

  const mapCenter: [number, number] = [
    form.waypoints[selectedWpIdx]?.latitude || 5.9333,
    form.waypoints[selectedWpIdx]?.longitude || -73.6167,
  ]

  const driverLabel = (d: DriverRow) =>
    [d.full_name || d.name || 'Conductor', d.driver_type, d.plate].filter(Boolean).join(' · ')

  return (
    <div className="min-h-screen bg-slate-950 text-white pb-12">
      <header className="border-b border-slate-800 px-4 py-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <button onClick={() => navigate('/dashboard')} className="text-slate-400 hover:text-white transition text-lg">
            ←
          </button>
          <h1 className="font-semibold text-base">Crear Ruta (Admin)</h1>
        </div>
      </header>

      <div className="max-w-2xl mx-auto px-4 py-6 space-y-6">
        <form onSubmit={handleSubmit} className="space-y-6">
          {/* Conductor asignado */}
          <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
            <h2 className="text-xs font-semibold text-teal-400 uppercase tracking-wider">Conductor asignado</h2>
            <Field label="¿Quién conduce esta ruta?">
              <select
                className={inputCls}
                required
                value={driverId}
                onChange={e => setDriverId(e.target.value)}
              >
                <option value="">{loadingDrivers ? 'Cargando conductores…' : 'Selecciona un conductor'}</option>
                {drivers.map(d => (
                  <option key={d.id} value={d.id}>{driverLabel(d)}</option>
                ))}
              </select>
            </Field>
            <p className="text-[11px] text-slate-500">
              La ruta se crea en pausa y aparece en la app de ese conductor. Él debe <b>activarla</b> con el GPS encendido para que se vea en vivo y reciba reservas.
            </p>
          </section>

          {/* Datos de la ruta */}
          <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-4">
            <h2 className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Datos de la Ruta</h2>
            <Field label="Nombre de la Ruta">
              <input className={inputCls} required value={form.route_name}
                placeholder="Ej: Barbosa → San Gil (ida)"
                onChange={e => setField('route_name', e.target.value)} />
            </Field>
            <Field label="Descripción / Referencia">
              <input className={inputCls} value={form.description}
                placeholder="Ej: Buseta piloto, sale de la terminal"
                onChange={e => setField('description', e.target.value)} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Tarifa Base (COP)">
                <input className={inputCls} type="number" required value={form.base_fare}
                  onChange={e => setField('base_fare', e.target.value)} />
              </Field>
              <Field label="Duración Estimada (Min)">
                <input className={inputCls} type="number" required value={form.estimated_duration_min}
                  onChange={e => setField('estimated_duration_min', e.target.value)} />
              </Field>
            </div>
          </section>

          {/* Mapa */}
          <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                Mapa: toca para ubicar "Parada #{selectedWpIdx + 1}"
              </h2>
              {geocoding && <span className="text-[11px] text-teal-400">buscando nombre…</span>}
            </div>
            <div className="h-64 w-full rounded-xl overflow-hidden border border-slate-700 relative">
              <MapContainer center={mapCenter} zoom={13} style={{ height: '100%', width: '100%' }}>
                <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
                <MapClickHandler onSelectLocation={handleMapClick} />
                {form.waypoints.map((wp, idx) =>
                  wp.latitude !== 0 && (
                    <Marker key={idx} position={[wp.latitude, wp.longitude]}>
                      <Popup>Parada #{idx + 1}: {wp.place_name || 'Sin nombre'}</Popup>
                    </Marker>
                  )
                )}
              </MapContainer>
            </div>
            <p className="text-[11px] text-slate-500">
              * Selecciona una parada abajo y toca el mapa: la ubicación y el nombre se completan solos.
            </p>
          </section>

          {/* Paradas */}
          <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Paradas del Recorrido</h2>
              <button type="button" onClick={addWaypoint}
                className="text-xs font-medium text-teal-400 hover:text-teal-300 transition">
                + Agregar Parada
              </button>
            </div>

            {form.waypoints.map((wp, idx) => {
              const isFirst = idx === 0
              const isLast = idx === form.waypoints.length - 1
              const isSelected = selectedWpIdx === idx
              const ubicada = !!(wp.latitude && wp.longitude)
              return (
                <div key={idx} onClick={() => setSelectedWpIdx(idx)}
                  className={`p-3.5 rounded-xl border transition space-y-3 cursor-pointer ${
                    isSelected ? 'bg-slate-800/90 border-teal-500' : 'bg-slate-950/50 border-slate-800'
                  }`}>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-teal-400">
                      {isFirst ? '🚩 Salida (Origen)' : isLast ? '🏁 Llegada (Destino)' : `Parada #${idx}`}
                    </span>
                    {!isFirst && !isLast && (
                      <button type="button"
                        onClick={e => { e.stopPropagation(); removeWaypoint(idx) }}
                        className="text-xs text-red-400 hover:text-red-300 transition">
                        Eliminar
                      </button>
                    )}
                  </div>
                  <Field label="Nombre del lugar">
                    <input className={inputCls} required value={wp.place_name}
                      placeholder={isFirst ? 'Ej: Terminal Barbosa' : isLast ? 'Ej: Terminal San Gil' : 'Ej: Cruce'}
                      onChange={e => setWaypoint(idx, 'place_name', e.target.value)} />
                  </Field>
                  <div className={`text-[11px] rounded-lg px-3 py-2 border ${
                    ubicada ? 'text-slate-300 bg-slate-800/60 border-slate-700'
                            : 'text-amber-400 bg-amber-500/10 border-amber-500/30'}`}>
                    {ubicada
                      ? `📍 ${wp.latitude.toFixed(5)}, ${wp.longitude.toFixed(5)}`
                      : '📍 Sin ubicar — selecciona esta parada y toca el mapa'}
                  </div>
                  {isSelected && (
                    <p className="text-[11px] text-teal-400">Parada seleccionada: toca el mapa de arriba para ubicarla.</p>
                  )}
                </div>
              )
            })}
          </section>

          <div className="flex gap-3 pt-2">
            <button type="button" onClick={() => navigate('/routes')}
              className="flex-1 py-3 border border-slate-700 rounded-xl text-sm text-slate-400 hover:bg-slate-800 transition">
              Cancelar
            </button>
            <button type="submit" disabled={mutation.isPending}
              className="flex-1 py-3 bg-teal-500 hover:bg-teal-400 disabled:opacity-50 text-slate-950 font-semibold rounded-xl text-sm transition">
              {mutation.isPending ? 'Guardando...' : 'Crear y asignar ruta'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}