// Plain-JS port of the extension's calendar grid (dates as columns, rooms as rows).
// Two modes: availability (clickable open/busy cells) and selection (multi-select).

export function renderAvailabilityGrid(container, data, { onToggle }) {
  buildGrid(container, data, (room, date) => {
    const unavailable = room.cells[date]
    if (unavailable === undefined) return naCell()
    const btn = document.createElement('button')
    paintAvail(btn, unavailable)
    btn.addEventListener('click', async () => {
      const current = room.cells[date] === true
      btn.disabled = true
      const res = await onToggle(room, date, current)
      btn.disabled = false
      if (res && res.success && res.applied !== false) {
        room.cells[date] = !current
        paintAvail(btn, !current)
      }
    })
    return btn
  })
}

export function renderSelectionGrid(container, data) {
  const selected = new Set()
  buildGrid(container, data, (room, date) => {
    if (room.cells[date] === undefined) return naCell()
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
    })
    return btn
  })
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

function buildGrid(container, data, makeCell) {
  container.replaceChildren()
  const rooms = data?.rooms || []
  const dates = data?.dates || []
  if (rooms.length === 0 || dates.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'empty'
    empty.textContent = 'Brak danych — wczytaj siatkę.'
    container.appendChild(empty)
    return
  }

  const table = document.createElement('table')
  table.className = 'cal-table'

  const thead = document.createElement('thead')
  const monthRow = document.createElement('tr')
  const corner = document.createElement('th')
  corner.className = 'corner'
  corner.rowSpan = 2
  corner.textContent = 'Pokój'
  monthRow.appendChild(corner)
  for (const g of monthGroups(dates)) {
    const th = document.createElement('th')
    th.className = 'month'
    th.colSpan = g.span
    th.textContent = g.label
    monthRow.appendChild(th)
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
    nameTh.textContent = room.name
    nameTh.title = room.name
    tr.appendChild(nameTh)
    for (const date of dates) {
      const td = document.createElement('td')
      td.appendChild(makeCell(room, date))
      tr.appendChild(td)
    }
    tbody.appendChild(tr)
  }
  table.appendChild(tbody)
  container.appendChild(table)
}

function paintAvail(btn, unavailable) {
  btn.className = `cell ${unavailable ? 'busy' : 'open'}`
  btn.textContent = unavailable ? 'zajęty' : 'otwarty'
}

function naCell() {
  const span = document.createElement('span')
  span.className = 'na'
  span.textContent = '–'
  return span
}

function dayHeader(date) {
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

function monthGroups(dates) {
  const groups = []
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

function monthLabel(date) {
  const d = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return date.slice(0, 7)
  return d.toLocaleDateString('pl-PL', { month: 'short', year: 'numeric', timeZone: 'UTC' })
}

function weekdayShort(date) {
  const d = new Date(`${date}T00:00:00Z`)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pl-PL', { weekday: 'short', timeZone: 'UTC' })
}

function isWeekend(date) {
  const d = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return false
  const day = d.getUTCDay()
  return day === 0 || day === 6
}

// Groups a sorted list of YYYY-MM-DD into contiguous [start, endExclusive] ranges.
export function contiguousRanges(dates) {
  const sorted = [...dates].sort()
  const ranges = []
  let start = null
  let prev = null
  for (const d of sorted) {
    if (start === null) {
      start = d
      prev = d
      continue
    }
    if (d === addDay(prev)) {
      prev = d
      continue
    }
    ranges.push({ check_in: start, check_out: addDay(prev) })
    start = d
    prev = d
  }
  if (start !== null) ranges.push({ check_in: start, check_out: addDay(prev) })
  return ranges
}

export function addDay(date) {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}
