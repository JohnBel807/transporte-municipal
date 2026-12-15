import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../../services/apiClient'
import { speak, listenOnce, dictationSupported } from '../../hooks/useVoice'
import { splitWake, parseCommand, describe, VoiceCommand } from '../../hooks/voiceCommands'

/**
 * Comandos de voz del conductor para el contador de pasajeros.
 *
 *  · Botón 🎤 (recomendado): tocas, hablas ("subieron tres"). Tocar el botón es la
 *    autenticación, no necesita palabra de activación.
 *  · Manos libres: escucha continua. SOLO reacciona si la frase empieza con la
 *    palabra de activación «Veri» ("Veri, subieron tres"). Lo demás se ignora.
 *
 * Siempre confirma en voz alta y muestra «Deshacer» durante 10 s.
 */

const KEY_HF = 'driver_voice_handsfree'
const ARM_MS = 6000

const SR: any =
  typeof window !== 'undefined'
    ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
    : null

interface Props {
  /** Total actual de pasajeros (para poder deshacer) */
  current: number
  /** Se llama con el nuevo total tras aplicar un comando */
  onCount: (n: number) => void
}

export function VoiceCommandBox({ current, onCount }: Props) {
  const [handsFree, setHandsFree] = useState<boolean>(() => {
    try { return localStorage.getItem(KEY_HF) === '1' } catch { return false }
  })
  const [heard,  setHeard]  = useState('')
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [armed,  setArmed]  = useState(false)
  const [busy,   setBusy]   = useState(false)
  const [undo,   setUndo]   = useState<{ prev: number; until: number } | null>(null)

  const currentRef  = useRef(current)
  currentRef.current = current
  const armedUntil  = useRef(0)
  const lastText    = useRef({ t: '', at: 0 })
  const recRef      = useRef<any>(null)
  const hfRef       = useRef(handsFree)
  hfRef.current = handsFree

  // ── Aplicar comando en el servidor ────────────────────────────────────────
  const apply = useCallback(async (cmd: VoiceCommand) => {
    const prev = currentRef.current
    try {
      const { data } = await api.patch('/routes/conductor/passengers', {
        action: cmd.kind, count: cmd.count,
      })
      onCount(data.passengers_aboard)
      const msg = describe(cmd, data.passengers_aboard)
      setResult({ ok: true, text: msg })
      setUndo({ prev, until: Date.now() + 10_000 })
      speak(msg.replace('Total:', 'Van'), { force: true })
    } catch (err: any) {
      const detail = err?.response?.data?.detail
      const msg = typeof detail === 'string' ? detail : 'No se pudo actualizar'
      setResult({ ok: false, text: msg })
      speak(msg, { force: true })
    }
  }, [onCount])

  const doUndo = async () => {
    if (!undo) return
    const prev = undo.prev
    setUndo(null)
    try {
      const { data } = await api.patch('/routes/conductor/passengers', { action: 'set', count: prev })
      onCount(data.passengers_aboard)
      setResult({ ok: true, text: `Deshecho. Total: ${data.passengers_aboard}` })
      speak(`Deshecho. Van ${data.passengers_aboard}`, { force: true })
    } catch {
      setResult({ ok: false, text: 'No se pudo deshacer' })
    }
  }

  // Cuenta regresiva del botón «Deshacer»
  useEffect(() => {
    if (!undo) return
    const id = setTimeout(() => setUndo(null), Math.max(0, undo.until - Date.now()))
    return () => clearTimeout(id)
  }, [undo])

  // ── Procesa una frase reconocida ──────────────────────────────────────────
  const handleTranscript = useCallback((raw: string, requireWake: boolean) => {
    const text = raw.trim()
    if (!text) return
    // El reconocedor a veces repite el mismo resultado: ignorar duplicados en 3 s
    const now = Date.now()
    if (text === lastText.current.t && now - lastText.current.at < 3000) return
    lastText.current = { t: text, at: now }

    const { hasWake, rest } = splitWake(text)

    if (requireWake) {
      if (hasWake) {
        if (!rest) {                       // solo dijo «Veri» → queda "armado" 6 s
          armedUntil.current = now + ARM_MS
          setArmed(true)
          setHeard('Veri… (dime el comando)')
          try { navigator.vibrate?.(60) } catch {}
          setTimeout(() => setArmed(false), ARM_MS)
          return
        }
        armedUntil.current = 0
      } else if (now < armedUntil.current) {
        armedUntil.current = 0             // el comando llegó tras el «Veri» suelto
        setArmed(false)
      } else {
        return                             // charla ajena: se ignora por completo
      }
    }

    const cmdText = requireWake && !hasWake ? text : rest
    setHeard(text)
    const cmd = parseCommand(cmdText)
    if (!cmd) {
      setResult({ ok: false, text: 'No entendí. Di por ejemplo: «subieron tres»' })
      if (requireWake) speak('No entendí', { force: true })
      return
    }
    apply(cmd)
  }, [apply])

  // ── Botón de dictado (un solo comando) ────────────────────────────────────
  const dictate = async () => {
    if (busy) return
    setBusy(true); setResult(null); setHeard('Escuchando…')
    try {
      const text = await listenOnce()
      if (!text) { setHeard(''); setResult({ ok: false, text: 'No te escuché, intenta de nuevo' }) }
      else handleTranscript(text, false)
    } catch (e: any) {
      setHeard(''); setResult({ ok: false, text: e?.message ?? 'No se pudo dictar' })
    } finally { setBusy(false) }
  }

  // ── Manos libres: escucha continua ────────────────────────────────────────
  useEffect(() => {
    try { localStorage.setItem(KEY_HF, handsFree ? '1' : '0') } catch {}
    if (!handsFree || !SR) return

    let stopped = false
    let restartTimer: ReturnType<typeof setTimeout> | null = null

    const start = () => {
      if (stopped || document.visibilityState !== 'visible') return
      try {
        const rec = new SR()
        rec.lang = 'es-CO'
        rec.continuous = true
        rec.interimResults = false
        rec.maxAlternatives = 1
        rec.onresult = (e: any) => {
          // No procesar lo que el propio teléfono está diciendo en voz alta
          if (window.speechSynthesis?.speaking) return
          for (let i = e.resultIndex; i < e.results.length; i++) {
            if (e.results[i].isFinal) handleTranscript(String(e.results[i][0].transcript), true)
          }
        }
        rec.onerror = (e: any) => {
          if (e?.error === 'not-allowed' || e?.error === 'service-not-allowed') {
            stopped = true
            setHandsFree(false)
            setResult({ ok: false, text: 'Permite el micrófono para usar manos libres' })
          }
        }
        rec.onend = () => {                // el navegador corta la escucha cada tanto: reanudar
          if (!stopped) restartTimer = setTimeout(start, 400)
        }
        rec.start()
        recRef.current = rec
      } catch {
        if (!stopped) restartTimer = setTimeout(start, 1500)
      }
    }

    const onVis = () => {
      if (document.visibilityState === 'visible') { if (restartTimer) clearTimeout(restartTimer); start() }
      else { try { recRef.current?.stop() } catch {} }
    }
    document.addEventListener('visibilitychange', onVis)
    start()

    return () => {
      stopped = true
      if (restartTimer) clearTimeout(restartTimer)
      document.removeEventListener('visibilitychange', onVis)
      try { recRef.current?.abort() } catch {}
      recRef.current = null
    }
  }, [handsFree, handleTranscript])

  if (!dictationSupported) {
    return (
      <div className="bg-slate-800/50 rounded-xl p-3 mb-3 text-xs text-slate-500">
        🎤 Los comandos de voz requieren Chrome en Android (o Safari reciente).
      </div>
    )
  }

  return (
    <div className="bg-slate-800/50 rounded-xl p-3 mb-3 space-y-2">
      <div className="flex items-center gap-2">
        <button
          onClick={dictate}
          disabled={busy}
          className={`flex-1 py-3 rounded-lg text-sm font-semibold border transition
            ${busy ? 'bg-teal-500/20 border-teal-500/50 text-teal-200 animate-pulse'
                   : 'bg-slate-700 border-slate-600 text-white active:scale-95'}`}>
          🎤 {busy ? 'Escuchando…' : 'Dictar pasajeros'}
        </button>
        <button
          onClick={() => setHandsFree(v => !v)}
          className={`px-3 py-3 rounded-lg text-xs font-medium border transition
            ${handsFree ? 'bg-teal-500/15 border-teal-500/40 text-teal-300'
                        : 'bg-slate-800 border-slate-700 text-slate-400'}`}>
          {handsFree ? '👂 Manos libres: ON' : '👂 Manos libres'}
        </button>
      </div>

      {handsFree && (
        <p className={`text-[11px] ${armed ? 'text-amber-300' : 'text-slate-500'}`}>
          {armed ? '🟡 Te escucho… di el comando'
                 : <>Di «<b>Veri</b>, subieron tres» · «<b>Veri</b>, bajaron dos» · «<b>Veri</b>, van doce». Sin «Veri» se ignora.</>}
        </p>
      )}
      {!handsFree && (
        <p className="text-[11px] text-slate-500">
          Toca el botón y di: «subieron tres», «bajó uno», «van doce», «bus vacío».
        </p>
      )}

      {heard && <p className="text-[11px] text-slate-500">Escuché: «{heard}»</p>}
      {result && (
        <p className={`text-xs font-medium ${result.ok ? 'text-teal-300' : 'text-amber-300'}`}>
          {result.ok ? '✓ ' : '⚠ '}{result.text}
        </p>
      )}
      {undo && (
        <button onClick={doUndo}
          className="text-xs px-3 py-1.5 rounded-lg border border-slate-600 text-slate-200 hover:bg-slate-700">
          ↩ Deshacer
        </button>
      )}
    </div>
  )
}
