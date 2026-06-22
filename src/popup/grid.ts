import './grid.css'
import type { ListAvailabilityData, RoomAvailability } from '../shared/bookingAvailability'

export interface ToggleResult {
  success: boolean
  message?: string
  // When false (e.g. dry-run / test mode), the page was NOT changed, so the
  // grid must not repaint the cell.
  applied?: boolean
}

export type ToggleHandler = (
  room: RoomAvailability,
  date: string,
  currentlyUnavailable: boolean,
) => Promise<ToggleResult>

export interface SelectionHandle {
  count(): number
  getSelected(): Array<{ room_id: string; date: string }>
  clear(): void
}

// Availability grid: dates as columns (grouped by month, weekends emphasised),
// rooms as rows, clickable open/busy cells.
export function renderGrid(container: HTMLElement, data: ListAvailabilityData, onToggle: ToggleHandler): void {
  if (prepare(container, data)) return
  const table = buildCalTable(data, (td, room, date) => {
    const unavailable = room.cells[date]
    if (unavailable === undefined) {
      td.className = 'na'
      td.title = `${room.name} · ${date} · brak`
      return
    }
    td.appendChild(makeToggleButton(room, date, unavailable, onToggle))
  })
  container.appendChild(table)
}

// Selection grid: same layout, cells are multi-selectable (used by the price tab).
export function renderSelectionGrid(
  container: HTMLElement,
  data: ListAvailabilityData,
  onChange?: () => void,
): SelectionHandle {
  if (prepare(container, data)) {
    return { count: () => 0, getSelected: () => [], clear: () => {} }
  }
  const selected = new Set<string>()
  const table = buildCalTable(data, (td, room, date) => {
    if (room.cells[date] === undefined) {
      td.className = 'na'
      return
    }
    const btn = document.createElement('button')
    btn.className = 'cell sel'
    btn.title = `${room.name} · ${date}`
    const key = `${room.room_id}|${date}`
    btn.addEventListener('click', () => {
      if (selected.has(key)) {
        selected.delete(key)
        btn.classList.remove('on')
      } else {
        selected.add(key)
        btn.classList.add('on')
      }
      onChange?.()
    })
    td.appendChild(btn)
  })
  container.appendChild(table)

  return {
    count: () => selected.size,
    getSelected: () =>
      [...selected].map((k) => {
        const [room_id, date] = k.split('|')
        return { room_id, date }
      }),
    clear: () => {
      selected.clear()
      container.querySelectorAll('.cell.sel.on').forEach((b) => b.classList.remove('on'))
    },
  }
}

// Returns true if it rendered an empty-state and the caller should stop.
function prepare(container: HTMLElement, data: ListAvailabilityData): boolean {
  container.replaceChildren()
  container.classList.add('cal')
  if (data.rooms.length === 0 || data.dates.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'empty'
    empty.textContent = 'Brak danych do wyświetlenia na tej stronie.'
    container.appendChild(empty)
    return true
  }
  return false
}

type FillCell = (td: HTMLTableCellElement, room: RoomAvailability, date: string) => void

function buildCalTable(data: ListAvailabilityData, fillCell: FillCell): HTMLTableElement {
  const { rooms, dates } = data
  const table = document.createElement('table')
  table.className = 'cal-table'

  const thead = document.createElement('thead')
  const monthRow = document.createElement('tr')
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
      fillCell(td, room, date)
      tr.appendChild(td)
    }
    tbody.appendChild(tr)
  }
  table.appendChild(tbody)
  return table
}

function makeToggleButton(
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

// Groups sorted YYYY-MM-DD dates into contiguous {check_in, check_out(exclusive)} ranges.
export function contiguousRanges(dates: string[]): Array<{ check_in: string; check_out: string }> {
  const sorted = [...dates].sort()
  const ranges: Array<{ check_in: string; check_out: string }> = []
  let start: string | null = null
  let prev: string | null = null
  for (const d of sorted) {
    if (start === null) {
      start = d
      prev = d
      continue
    }
    if (d === addDay(prev as string)) {
      prev = d
      continue
    }
    ranges.push({ check_in: start, check_out: addDay(prev as string) })
    start = d
    prev = d
  }
  if (start !== null) ranges.push({ check_in: start, check_out: addDay(prev as string) })
  return ranges
}

export function addDay(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`)
  parsed.setUTCDate(parsed.getUTCDate() + 1)
  return parsed.toISOString().slice(0, 10)
}
