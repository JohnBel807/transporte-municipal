/**
 * voiceCommands.ts — interpreta frases del conductor (SIN dependencias de React).
 *
 * Seguridad contra conversaciones ajenas — "santo y seña":
 *   1. La frase debe empezar con la palabra de activación («Veri»).
 *      También se acepta decir solo «Veri» y, dentro de 6 s, el comando.
 *   2. Solo se aceptan frases con la forma  VERBO + CANTIDAD  (gramática cerrada).
 *   3. Cantidades razonables (1–12 por orden; «van N» hasta 60 y lo valida el servidor).
 */

export type VoiceCommand =
  | { kind: 'sube'; count: number }
  | { kind: 'baja'; count: number }
  | { kind: 'set';  count: number }

/** Cómo suele transcribir el reconocedor la palabra «Veri» */
const WAKE_WORDS = new Set([
  'veri', 'beri', 'berri', 'verri', 'ferri', 'feri', 'very', 'berry', 'bery',
])

const NUMBER_WORDS: Record<string, number> = {
  cero: 0, un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5,
  seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12,
  trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17,
  dieciocho: 18, diecinueve: 19, veinte: 20,
}

const UP_VERBS   = ['subio', 'subieron', 'suben', 'abordo', 'abordaron', 'abordan',
                    'entro', 'entraron', 'ingreso', 'ingresaron', 'recogi', 'recogimos', 'subi']
const DOWN_VERBS = ['bajo', 'bajaron', 'bajan', 'descendio', 'descendieron', 'salio', 'salieron']

/** minúsculas, sin tildes ni signos */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Devuelve [palabra de activación presente?, resto de la frase normalizado] */
export function splitWake(text: string): { hasWake: boolean; rest: string } {
  const t = normalize(text)
  const first = t.split(' ')[0] ?? ''
  if (WAKE_WORDS.has(first)) {
    return { hasWake: true, rest: t.slice(first.length).trim() }
  }
  return { hasWake: false, rest: t }
}

function parseNumber(tokens: string[]): number | null {
  for (const tok of tokens) {
    if (/^\d{1,2}$/.test(tok)) return parseInt(tok, 10)
    if (tok in NUMBER_WORDS) return NUMBER_WORDS[tok]
  }
  return null
}

/** Interpreta SOLO el comando (sin palabra de activación). null = no entendido. */
export function parseCommand(rest: string): VoiceCommand | null {
  const tokens = normalize(rest).split(' ').filter(Boolean)
  if (tokens.length === 0 || tokens.length > 8) return null   // frases largas = charla, no comando

  const has = (list: string[]) => tokens.some(t => list.includes(t))
  const n = parseNumber(tokens)

  // "van 12 pasajeros" / "llevo 12" / "hay 12"  → total
  if (tokens.some(t => ['van', 'llevo', 'llevamos', 'hay', 'quedan', 'quedaron'].includes(t))) {
    if (n !== null && n >= 0 && n <= 60) return { kind: 'set', count: n }
    return null
  }
  // "vacio" / "sin pasajeros" / "bus vacio"  → 0
  if (tokens.includes('vacio') || tokens.includes('vacia') ||
      (tokens.includes('sin') && tokens.includes('pasajeros'))) {
    return { kind: 'set', count: 0 }
  }
  if (has(UP_VERBS)) {
    const count = n ?? 1                      // "subió un pasajero" / "subió uno"
    return count >= 1 && count <= 12 ? { kind: 'sube', count } : null
  }
  if (has(DOWN_VERBS)) {
    const count = n ?? 1
    return count >= 1 && count <= 12 ? { kind: 'baja', count } : null
  }
  return null
}

export function describe(cmd: VoiceCommand, total?: number): string {
  const p = (n: number) => (n === 1 ? '1 pasajero' : `${n} pasajeros`)
  const base =
    cmd.kind === 'sube' ? `Subieron ${p(cmd.count)}` :
    cmd.kind === 'baja' ? `Bajaron ${p(cmd.count)}` :
    cmd.count === 0     ? 'Bus vacío' : `Van ${p(cmd.count)}`
  return total === undefined ? base : `${base}. Total: ${total}`
}
