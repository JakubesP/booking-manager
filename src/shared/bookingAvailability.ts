export interface RoomAvailability {
  room_id: string
  name: string
  // date (YYYY-MM-DD) -> true when the day is unavailable (zajęty)
  cells: Record<string, boolean>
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

    for (const cellEl of Array.from(roomEl.querySelectorAll('[data-test-id^="cell-"]'))) {
      const id = cellEl.getAttribute('data-test-id') || ''
      const match = id.match(/^cell-(\d{4}-\d{2}-\d{2})$/)
      if (!match) continue
      cells[match[1]] = cellEl.classList.contains(UNAVAILABLE_CLASS)
      dateSet.add(match[1])
    }

    return { room_id: roomId, name, cells }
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
