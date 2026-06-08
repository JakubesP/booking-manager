import crypto from 'node:crypto'

export function makeId(prefix = 'id') {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`
}

export function nowIso() {
  return new Date().toISOString()
}

export function clampTimeout(value, fallback, max) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return Math.min(Math.max(1, Math.floor(parsed)), max)
}

export function buildActionEnvelope(action, timeoutMs) {
  const normalized = action && typeof action === 'object' ? { ...action } : {}
  const value = Number(timeoutMs)
  if (Number.isFinite(value) && value > 0) {
    normalized.action_timeout_ms = value
  }
  return normalized
}

export function isIsoDate(value) {
  const text = String(value || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false
  const date = new Date(`${text}T00:00:00Z`)
  return !Number.isNaN(date.getTime())
}

export function dateMinusDays(isoDate, days) {
  const date = new Date(`${isoDate}T00:00:00Z`)
  if (Number.isNaN(date.getTime())) return ''
  date.setUTCDate(date.getUTCDate() - days)
  return date.toISOString().slice(0, 10)
}

export function compareIsoDates(a, b) {
  const aa = new Date(`${a}T00:00:00Z`).getTime()
  const bb = new Date(`${b}T00:00:00Z`).getTime()
  if (!Number.isFinite(aa) || !Number.isFinite(bb)) return 0
  return aa === bb ? 0 : aa < bb ? -1 : 1
}

export function buildBookingCalendarUrl({ hotelId, roomId, lang, ses, source, viewMode, from, until }) {
  const url = new URL('https://admin.booking.com/hotel/hoteladmin/extranet_ng/manage/calendar/index.html')
  url.searchParams.set('hotel_id', String(hotelId || '').trim())
  url.searchParams.set('lang', String(lang || 'pl').trim() || 'pl')
  url.searchParams.set('ses', String(ses || '').trim())
  url.searchParams.set('source', String(source || 'nav').trim() || 'nav')
  url.searchParams.set('view_mode', String(viewMode || 'LIST').trim() || 'LIST')
  url.searchParams.set('room_id', String(roomId || '').trim())
  url.searchParams.set('from', String(from || '').trim())
  url.searchParams.set('until', String(until || '').trim())
  return url.toString()
}
