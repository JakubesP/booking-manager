import './grid.css'
import type { ListAvailabilityData, RoomAvailability } from '../shared/bookingAvailability'

export interface ToggleResult {
  success: boolean
  message?: string
  // When false (e.g. dry-run / test mode), the page was NOT changed, so the
  // grid must not repaint the cell.
  applied?: boolean
}

// Returns the result of performing the toggle; the grid repaints the cell on success.
export type ToggleHandler = (
  room: RoomAvailability,
  date: string,
  currentlyUnavailable: boolean,
) => Promise<ToggleResult>

// Renders a Booking Extranet-styled calendar: dates run across as columns
// (grouped by month, weekends emphasised), rooms are stacked as rows.
export function renderGrid(container: HTMLElement, data: ListAvailabilityData, onToggle: ToggleHandler): void {
  container.replaceChildren()
  container.classList.add('cal')

  const { rooms, dates } = data
  if (rooms.length === 0 || dates.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'empty'
    empty.textContent = 'Brak danych do wyświetlenia na tej stronie.'
    container.appendChild(empty)
    return
  }

  const table = document.createElement('table')
  table.className = 'cal-table'

  const thead = document.createElement('thead')

  const monthRow = document.createElement('tr')
  monthRow.className = 'month-row'
  const corner = document.createElement('th')
  corner.className = 'corner'
  corner.rowSpan = 2
  corner.textContent = 'Pokój'
  monthRow.appendChild(corner)
  for (const group of monthGroups(dates)) {
    const monthTh = document.createElement('th')
    monthTh.className = 'month'
    monthTh.colSpan = group.span
    monthTh.textContent = group.label
    monthRow.appendChild(monthTh)
  }

  const dayRow = document.createElement('tr')
  dayRow.className = 'day-row'
  for (const date of dates) dayRow.appendChild(dayHeader(date))

  thead.append(monthRow, dayRow)
  table.appendChild(thead)

  const tbody = document.createElement('tbody')
  for (const room of rooms) {
    const tr = document.createElement('tr')

    const nameTh = document.createElement('th')
    nameTh.className = 'room-name'
    nameTh.scope = 'row'
    nameTh.textContent = room.name
    nameTh.title = room.name
    tr.appendChild(nameTh)

    for (const date of dates) {
      const td = document.createElement('td')
      const unavailable = room.cells[date]
      if (unavailable === undefined) {
        td.className = 'na'
        td.title = `${room.name} · ${date} · brak`
      } else {
        td.appendChild(makeCellButton(room, date, unavailable, onToggle))
      }
      tr.appendChild(td)
    }

    tbody.appendChild(tr)
  }
  table.appendChild(tbody)

  container.appendChild(table)
}

function makeCellButton(
  room: RoomAvailability,
  date: string,
  unavailable: boolean,
  onToggle: ToggleHandler,
): HTMLButtonElement {
  const btn = document.createElement('button')
  paintCell(btn, room, date, unavailable)

  btn.addEventListener('click', () => {
    const currentlyUnavailable = room.cells[date] === true
    btn.disabled = true

    void (async () => {
      let result: ToggleResult
      try {
        result = await onToggle(room, date, currentlyUnavailable)
      } catch (error: any) {
        result = { success: false, message: error?.message || String(error) }
      }

      btn.disabled = false
      // Only repaint when the change was actually applied to the page.
      if (!result.success || result.applied === false) return

      const nowUnavailable = !currentlyUnavailable
      room.cells[date] = nowUnavailable
      paintCell(btn, room, date, nowUnavailable)
    })()
  })

  return btn
}

function paintCell(btn: HTMLButtonElement, room: RoomAvailability, date: string, unavailable: boolean): void {
  btn.className = `cell ${unavailable ? 'busy' : 'open'}`
  const label = `${room.name} · ${date} · ${unavailable ? 'zajęty' : 'otwarty'}`
  btn.title = label
  btn.setAttribute('aria-label', label)
}

function dayHeader(date: string): HTMLTableCellElement {
  const th = document.createElement('th')
  th.className = `day-h${isWeekend(date) ? ' weekend' : ''}`
  th.title = date

  const wd = document.createElement('div')
  wd.className = 'wd'
  wd.textContent = weekdayShort(date)

  const dn = document.createElement('div')
  dn.className = 'dn'
  dn.textContent = date.slice(8, 10)

  th.append(wd, dn)
  return th
}

interface MonthGroup {
  key: string
  label: string
  span: number
}

function monthGroups(dates: string[]): MonthGroup[] {
  const groups: MonthGroup[] = []
  for (const date of dates) {
    const key = date.slice(0, 7)
    const last = groups[groups.length - 1]
    if (last && last.key === key) {
      last.span += 1
      continue
    }
    groups.push({ key, label: monthLabel(date), span: 1 })
  }
  return groups
}

function monthLabel(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return date.slice(0, 7)
  return parsed.toLocaleDateString('pl-PL', { month: 'short', year: 'numeric', timeZone: 'UTC' })
}

function weekdayShort(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return ''
  return parsed.toLocaleDateString('pl-PL', { weekday: 'short', timeZone: 'UTC' })
}

function isWeekend(date: string): boolean {
  const parsed = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return false
  const day = parsed.getUTCDay()
  return day === 0 || day === 6
}
