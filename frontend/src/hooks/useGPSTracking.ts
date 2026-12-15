import { useEffect, useRef, useCallback } from 'react'
import { api } from '../services/apiClient'

interface TrackingOptions {
  enabled:      boolean
  intervalMs?:  number
  onError?:     (msg: string) => void
}

// Si la última posición del GPS tiene más de esto, se pide una nueva a la fuerza
const STALE_FIX_MS = 15_000

export function useGPSTracking({
  enabled,
  intervalMs = 4000,
  onError,
}: TrackingOptions) {
  const watchIdRef   = useRef<number | null>(null)
  const intervalRef  = useRef<ReturnType<typeof setInterval> | null>(null)
  const lastPosition = useRef<GeolocationPosition | null>(null)
  const wakeLockRef  = useRef<any>(null)
  const onErrorRef   = useRef(onError)
  onErrorRef.current = onError

  const sendPosition = useCallback(async (pos: GeolocationPosition) => {
    try {
      await api.post('/routes/conductor/location', {
        lat:       pos.coords.latitude,
        lng:       pos.coords.longitude,
        speed_kmh: pos.coords.speed ? pos.coords.speed * 3.6 : 0,
        heading:   pos.coords.heading ?? 0,
      })
    } catch (err) {
      // Sin red momentánea: el siguiente ciclo (o el evento "online") reintenta
      console.warn('GPS send failed:', err)
    }
  }, [])

  useEffect(() => {
    if (!enabled) return
    if (!navigator.geolocation) {
      onErrorRef.current?.('Tu dispositivo no soporta GPS')
      return
    }

    // ── Pantalla encendida (evita que el celular se bloquee solo) ───────────
    const requestWakeLock = async () => {
      try {
        const wl = (navigator as any).wakeLock
        if (!wl || document.visibilityState !== 'visible') return
        if (wakeLockRef.current && !wakeLockRef.current.released) return
        wakeLockRef.current = await wl.request('screen')
      } catch { /* no soportado o batería baja: se ignora */ }
    }

    // ── Vigilancia GPS ───────────────────────────────────────────────────────
    const startWatch = () => {
      if (watchIdRef.current !== null) {
        navigator.geolocation.clearWatch(watchIdRef.current)
      }
      watchIdRef.current = navigator.geolocation.watchPosition(
        (pos) => { lastPosition.current = pos },
        (err) => {
          if (err.code === err.PERMISSION_DENIED) {
            onErrorRef.current?.('Debes permitir el acceso a la ubicación para el tracking')
          }
        },
        { enableHighAccuracy: true, maximumAge: 2000, timeout: 10000 },
      )
    }

    // Pide una posición nueva y la envía de inmediato
    const refreshAndSend = () => {
      navigator.geolocation.getCurrentPosition(
        (pos) => { lastPosition.current = pos; sendPosition(pos) },
        () => { if (lastPosition.current) sendPosition(lastPosition.current) },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 8000 },
      )
    }

    // Al volver a la app (se desbloquea el celular): reanudar todo al instante
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        requestWakeLock()
        startWatch()
        refreshAndSend()
      }
    }

    requestWakeLock()
    startWatch()
    refreshAndSend()

    intervalRef.current = setInterval(() => {
      const p = lastPosition.current
      if (!p || Date.now() - p.timestamp > STALE_FIX_MS) {
        refreshAndSend()           // el watch se durmió o no hay fix reciente
      } else {
        sendPosition(p)
      }
    }, intervalMs)

    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', refreshAndSend)
    window.addEventListener('focus', onVisible)

    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', refreshAndSend)
      window.removeEventListener('focus', onVisible)
      if (watchIdRef.current !== null) {
        navigator.geolocation.clearWatch(watchIdRef.current)
        watchIdRef.current = null
      }
      if (intervalRef.current) {
        clearInterval(intervalRef.current)
        intervalRef.current = null
      }
      try { wakeLockRef.current?.release?.() } catch { /* nada */ }
      wakeLockRef.current = null
    }
  }, [enabled, intervalMs, sendPosition])
}
