export interface RatePlan {
  id: string
  name: string
}

export interface RoomAvailability {
  room_id: string
  name: string
  // date (YYYY-MM-DD) -> true when the day is unavailable (zajęty)
  cells: Record<string, boolean>
  // Rate plans for this room (used by the price feature).
  ratePlans: RatePlan[]
}

export interface ListAvailabilityData {
  rooms: RoomAvailability[]
  dates: string[]
  calendar_url: string
}

export const ROOM_SELECTOR = '.av-cal-list-room[data-test-id^="room-"]'
const UNAVAILABLE_CLASS = 'av-cal-list-cell--unavailable'

export function scrapeAvailability(root: ParentNode, calendarUrl = ''): ListAvailabilityData {
  const roomEls = Array.from(root.querySelectorAll(ROOM_SELECTOR))
  const dateSet = new Set<string>()

  const rooms: RoomAvailability[] = roomEls.map((roomEl) => {
    const roomId = (roomEl.getAttribute('data-test-id') || '').replace(/^room-/, '')
    const name = extractRoomName(roomEl) || `Pokój ${roomId}`
    const cells: Record<string, boolean> = {}

    // On a fully rendered page several rows (status, rooms-to-sell, rate plans)
    // all carry the same cell-<date> ids. Availability lives in the status row,
    // so scope to it; fall back to the whole room for simpler/older markup.
    const cellScope = roomEl.querySelector('[data-test-id="status-row"]') || roomEl
    for (const cellEl of Array.from(cellScope.querySelectorAll('[data-test-id^="cell-"]'))) {
      const id = cellEl.getAttribute('data-test-id') || ''
      const match = id.match(/^cell-(\d{4}-\d{2}-\d{2})$/)
      if (!match) continue
      cells[match[1]] = cellEl.classList.contains(UNAVAILABLE_CLASS)
      dateSet.add(match[1])
    }

    return { room_id: roomId, name, cells, ratePlans: scrapeRatePlans(roomEl, roomId) }
  })

  return { rooms, dates: Array.from(dateSet).sort(), calendar_url: calendarUrl }
}

function extractRoomName(roomEl: Element): string {
  const titleEl = roomEl.querySelector('.av-cal-list-room__title')
  const raw = titleEl?.textContent || ''
  return raw
    .replace(/\(ID poko[^)]*\)/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// Rate-plan name buttons carry ids like "room-1511693201-rate-59159669-name-...".
function scrapeRatePlans(roomEl: Element, roomId: string): RatePlan[] {
  const out: RatePlan[] = []
  const seen = new Set<string>()
  const idPattern = new RegExp(`^room-${roomId}-rate-(\\d+)-name`)

  for (const el of Array.from(roomEl.querySelectorAll('[id*="-rate-"]'))) {
    const id = el.getAttribute('id') || ''
    const match = id.match(idPattern)
    if (!match) continue
    const rateId = match[1]
    if (seen.has(rateId)) continue
    seen.add(rateId)
    out.push({ id: rateId, name: cleanRateName(el.textContent || '') || `Plan ${rateId}` })
  }

  return out
}

function cleanRateName(raw: string): string {
  // Strip the occupancy badge ("× 4") and trailing action labels ("Edytuj"/"Ustawienia").
  return raw
    .split('×')[0]
    .replace(/\s*(Edytuj|Ustawienia)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}
