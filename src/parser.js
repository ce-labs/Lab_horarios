import * as XLSX from 'xlsx'

const DAYS = ['LUNES', 'MARTES', 'MIERCOLES', 'JUEVES', 'VIERNES', 'SABADO']
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim()
const toMin = (h, m) => +h * 60 + +m
export const fmt = (min) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`

/** Lee el Excel (una hoja por laboratorio) y devuelve [{id, title, capacity, slots, busy}] */
export function parseWorkbook(buffer) {
  const wb = XLSX.read(buffer, { type: 'array' })
  const labs = []
  for (const name of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: null })
    const h = rows.findIndex((r) => norm(r[0]) === 'PER')
    if (h < 0) continue
    const head = rows.slice(0, h).map((r) => r[0]).filter(Boolean).map(String)
    const title = head[0] || name
    const id = (title.match(/F\d+-\d+/i) || [title])[0].toUpperCase()
    const capacity = (head.join(' ').match(/(\d+)\s*personas/i) || [])[1]
    const dayCols = {}
    rows[h].forEach((v, c) => {
      const d = DAYS.indexOf(norm(v).split(' ')[0])
      if (d >= 0) dayCols[c] = d
    })
    const busy = {}
    const slots = []
    for (const r of rows.slice(h + 1)) {
      const m = String(r[1] ?? '').match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/)
      if (!m) continue
      const start = toMin(m[1], m[2])
      const end = toMin(m[3], m[4])
      slots.push({ start, end })
      for (const [c, d] of Object.entries(dayCols)) {
        const v = String(r[c] ?? '').trim()
        if (!v) continue
        const code = (v.match(/[A-Za-z]{2}\d{3,4}/) || [v.split(/\s+/)[0]])[0].toUpperCase()
        ;(busy[d] ??= []).push({ code, start, end })
      }
    }
    // Une períodos seguidos del mismo curso: 9:30-10:30 + 10:30-11:30 => 9:30-11:30
    for (const d in busy) {
      busy[d].sort((a, b) => a.start - b.start)
      busy[d] = busy[d].reduce((acc, b) => {
        const l = acc[acc.length - 1]
        if (l && l.code === b.code && l.end === b.start) l.end = b.end
        else acc.push({ ...b })
        return acc
      }, [])
    }
    labs.push({ id, title, capacity, slots, busy })
  }
  return labs
}

/** Bloque que ocupa el laboratorio en ese día y franja (o undefined si está libre) */
export const blockAt = (lab, day, slot) =>
  (lab.busy[day] || []).find((b) => b.start < slot.end && b.end > slot.start)

// ---------- Reservas (public/reservas.xlsx) ----------
const pad = (n) => String(n).padStart(2, '0')
const toISO = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`
const weekdayOf = (k) => (new Date(k + 'T00:00:00').getDay() + 6) % 7

function parseDate(v) {
  if (v == null || v === '') return null
  if (typeof v === 'number') { // número de serie de Excel (días desde 30/12/1899)
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000)
    return toISO(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate())
  }
  const s = String(v).trim()
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (m) return toISO(+m[1], +m[2], +m[3])
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/)
  if (m) return toISO(+m[3] < 100 ? 2000 + +m[3] : +m[3], +m[2], +m[1]) // día/mes/año
  return null
}

function parseTime(v) {
  if (v == null || v === '') return null
  if (typeof v === 'number') return v >= 0 && v <= 1 ? Math.round(v * 1440) : null
  const m = String(v).trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap])?\.?\s*m?\.?$/i)
  if (!m) return null
  let h = +m[1]
  const ap = (m[3] || '').toLowerCase()
  if (ap === 'p' && h < 12) h += 12
  if (ap === 'a' && h === 12) h = 0
  return h * 60 + +m[2]
}

/** Lee reservas.xlsx → { items, warnings } */
export function parseReservas(buffer) {
  const items = []
  const warnings = []
  try {
    const wb = buffer.SheetNames ? buffer : XLSX.read(buffer, { type: 'array' })
    const name = wb.SheetNames.find((n) => norm(n) === 'RESERVAS') || wb.SheetNames[0]
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: null, raw: true })
    const h = rows.findIndex((r) => norm(r[0]).startsWith('LABORATORIO'))
    if (h < 0) return { items, warnings: ['No se encontró la fila de encabezados (la primera columna debe ser "Laboratorio").'] }
    rows.slice(h + 1).forEach((r, i) => {
      const n = h + i + 2 // número de fila en Excel
      if (r.slice(0, 8).every((v) => v == null || String(v).trim() === '')) return
      const [lab, rep, d1, d2, dia, t1, t2, det, act] = r
      if (norm(act) === 'NO') return
      const err = (m) => warnings.push(`Fila ${n}: ${m}`)
      const labId = String(lab ?? '').trim().toUpperCase()
      const rp = norm(rep)
      const type = rp.startsWith('SEMANAL') ? 'weekly' : rp.startsWith('UNICA') ? 'once' : null
      const from = parseDate(d1)
      const to = parseDate(d2)
      const start = parseTime(t1)
      const end = parseTime(t2)
      if (!labId) return err('falta el laboratorio.')
      if (!type) return err('"Repetición" debe ser "Única vez" o "Semanal".')
      if (!from) return err('fecha de inicio inválida.')
      if (type === 'weekly' && !to) return err('falta la fecha fin de la reserva semanal.')
      if (type === 'weekly' && to < from) return err('la fecha fin es anterior a la fecha de inicio.')
      if (start == null || end == null || end <= start) return err('horas inválidas (la hora fin debe ser mayor que la de inicio).')
      let wd = null
      if (type === 'weekly') {
        if (norm(dia)) { wd = DAYS.indexOf(norm(dia).split(' ')[0]); if (wd < 0) return err('día de la semana inválido.') }
        else wd = weekdayOf(from)
      }
      items.push({ lab: labId === 'TODOS' ? '*' : labId, type, from, to: type === 'weekly' ? to : from, wd, start, end, detail: String(det ?? '').trim() })
    })
  } catch {
    warnings.push('No se pudo leer el archivo de reservas.')
  }
  return { items, warnings }
}

/** Reservas de un laboratorio en una fecha (AAAA-MM-DD) */
export const reservasFor = (items, labId, k) =>
  items
    .filter((r) => (r.lab === '*' || r.lab === labId) && k >= r.from && k <= r.to && (r.type === 'once' || r.wd === weekdayOf(k)))
    .map((r) => ({ start: r.start, end: r.end, detail: r.detail }))

/** Lee configuracion.xlsx (hojas Períodos, Feriados, Reservas) → { periods, closed, reservas } */
export function parseConfig(buffer) {
  const warnings = []
  const periods = []
  let closed = null
  let reservas = { items: [], warnings: [] }
  try {
    const wb = XLSX.read(buffer, { type: 'array' })
    const sheet = (key) => wb.SheetNames.find((n) => norm(n).startsWith(key))
    const table = (key, first) => {
      const n = sheet(key)
      if (!n) return null
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: null, raw: true })
      const h = rows.findIndex((r) => norm(r[0]).startsWith(first))
      if (h < 0) { warnings.push(`Hoja "${n}": no se encontró la fila de encabezados.`); return [] }
      return rows.slice(h + 1).map((r, i) => ({ r, n: h + i + 2 })).filter(({ r }) => r.some((v) => v != null && String(v).trim() !== ''))
    }
    for (const { r, n } of table('PERIODO', 'NOMBRE') || []) {
      const [name, d1, d2, tipo, file] = r
      const start = parseDate(d1)
      const end = parseDate(d2)
      if (!start || !end || end < start) { warnings.push(`Períodos, fila ${n}: fechas inválidas.`); continue }
      periods.push({ name: String(name ?? '').trim() || 'Período', start, end, file: String(file ?? '').trim() || 'horarios.xlsx', allFree: norm(tipo).startsWith('SIN') })
    }
    periods.sort((a, b) => (a.start < b.start ? -1 : 1))
    const fer = table('FERIADO', 'FECHA')
    if (fer) {
      closed = {}
      for (const { r, n } of fer) {
        const from = parseDate(r[0])
        const to = r[1] != null && r[1] !== '' ? parseDate(r[1]) : from
        if (!from || !to || to < from) { warnings.push(`Feriados, fila ${n}: fechas inválidas.`); continue }
        const reason = String(r[2] ?? '').trim() || 'Laboratorios cerrados'
        const d = new Date(from + 'T00:00:00')
        for (let c = 0; c < 400; c++, d.setDate(d.getDate() + 1)) {
          const k = toISO(d.getFullYear(), d.getMonth() + 1, d.getDate())
          if (k > to) break
          closed[k] = reason
        }
      }
    }
    if (sheet('RESERVA')) reservas = parseReservas(wb)
  } catch {
    warnings.push('No se pudo leer el archivo de configuración.')
  }
  return { periods, closed, reservas: { items: reservas.items, warnings: [...warnings, ...reservas.warnings] } }
}
