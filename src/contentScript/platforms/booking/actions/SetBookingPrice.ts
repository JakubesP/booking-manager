import type { SetBookingPriceAction } from '../../../../types/actions'
import type { ActionResult } from '../../../../types/runtime'

const ROOM_SELECTOR = '.av-cal-list-room[data-test-id^="room-"]'
const MAX_DATES_PER_ACTION = 62

interface PriceDateResult {
  date: string
  status: 'would_change' | 'changed' | 'attempted' | 'not_found' | 'failed'
  before?: string
  reason?: string
}

interface SetPriceResult {
  room_id: string
  rate_plan_id: string
  rate_plan_name: string
  price: number
  currency: string
  total_dates: number
  dry_run: boolean
  applied: boolean
  calendar_url: string
  date_results: PriceDateResult[]
}

export async function executeSetBookingPrice(
  action: SetBookingPriceAction,
): Promise<ActionResult<SetPriceResult>> {
  const calendarUrl = String(action?.calendar_url || '').trim()
  const roomIdInput = String(action?.room_id || '').trim()
  const ratePlanId = String(action?.rate_plan_id || '').trim()
  const price = Number(action?.price)
  const currency = String(action?.currency || '').trim()
  const checkIn = normalizeDate(action?.check_in)
  const checkOut = normalizeDate(action?.check_out)
  const dryRun = action?.dry_run === true

  if (!ratePlanId) return { success: false, message: 'rate_plan_id is required' }
  if (!Number.isFinite(price) || price <= 0) return { success: false, message: 'price must be a positive number' }
  if (!checkIn || !checkOut) return { success: false, message: 'check_in and check_out must be YYYY-MM-DD' }

  const dates = buildDateRange(checkIn, checkOut)
  if (dates.length === 0) {
    return { success: false, message: 'Date range is empty. check_out must be after check_in.' }
  }
  if (action?.allow_bulk !== true && dates.length > MAX_DATES_PER_ACTION) {
    return {
      success: false,
      message: `Bezpieczeństwo: zakres ${dates.length} dni przekracza limit ${MAX_DATES_PER_ACTION}.`,
    }
  }

  await waitForElement(ROOM_SELECTOR, 20000)
  const room = roomIdInput
    ? (document.querySelector(`[data-test-id="room-${roomIdInput}"]`) as HTMLElement | null)
    : (document.querySelector(ROOM_SELECTOR) as HTMLElement | null)
  if (!room) {
    return { success: false, message: roomIdInput ? `Room not found: room-${roomIdInput}` : 'No room on page' }
  }
  const roomId = roomIdInput || extractRoomId(room)

  const rate = resolveRatePlan(room, roomId, ratePlanId)
  if (!rate) {
    return { success: false, message: `Nie znaleziono planu taryfowego: ${ratePlanId}` }
  }

  const result: SetPriceResult = {
    room_id: roomId,
    rate_plan_id: rate.id,
    rate_plan_name: rate.name,
    price,
    currency,
    total_dates: dates.length,
    dry_run: dryRun,
    applied: false,
    calendar_url: calendarUrl,
    date_results: [],
  }

  if (dryRun) {
    result.date_results = dates.map((date) => {
      const field = findPriceField(rate.row, date)
      return { date, status: field ? 'would_change' : 'not_found', before: field ? readValue(field) : undefined }
    })
    const editable = result.date_results.filter((r) => r.status === 'would_change').length
    return {
      success: editable > 0,
      message:
        editable > 0
          ? `Tryb testowy: ustawiłoby ${price}${currency ? ' ' + currency : ''} dla "${rate.name}" na ${editable} dni (bez zmian)`
          : 'Brak edytowalnych pól ceny w tym zakresie (dni niedostępne lub plan pochodny).',
      data: result,
    }
  }

  let okCount = 0
  for (const date of dates) {
    const field = findPriceField(rate.row, date)
    if (!field) {
      result.date_results.push({ date, status: 'not_found', reason: 'Brak edytowalnego pola ceny' })
      continue
    }
    try {
      const before = readValue(field)
      const status = await writePrice(field, price)
      if (status === 'changed' || status === 'attempted') okCount += 1
      result.date_results.push({ date, status, before })
    } catch (error: any) {
      result.date_results.push({ date, status: 'failed', reason: error?.message || String(error) })
    }
  }

  result.applied = okCount > 0
  return {
    success: okCount > 0,
    message:
      okCount > 0
        ? `Ustawiono ${price}${currency ? ' ' + currency : ''} dla "${rate.name}" na ${okCount}/${dates.length} dni`
        : 'Nie udało się ustawić ceny (brak edytowalnych pól lub pola zablokowane).',
    data: result,
  }
}

interface ResolvedRate {
  id: string
  name: string
  row: HTMLElement
}

function resolveRatePlan(room: HTMLElement, roomId: string, ratePlanId: string): ResolvedRate | null {
  const wanted = ratePlanId.toLowerCase()
  const idPattern = new RegExp(`^room-${roomId}-rate-(\\d+)-name`)

  for (const btn of Array.from(room.querySelectorAll('[id*="-rate-"]')) as HTMLElement[]) {
    const id = btn.getAttribute('id') || ''
    const match = id.match(idPattern)
    if (!match) continue
    const rateId = match[1]
    const name = cleanRateName(btn.textContent || '')
    if (rateId === ratePlanId || name.toLowerCase().includes(wanted)) {
      // The grid row holding both the rate-name button and its price cells.
      const row = (btn.closest('[data-test-id="row"]') || btn.closest('[data-test-id="rate"]')) as HTMLElement | null
      if (row) return { id: rateId, name: name || `Plan ${rateId}`, row }
    }
  }
  return null
}

// The editable price field for a date: span[role="textbox"].js-grid-input inside the cell.
// Disabled (derived rate) or unavailable cells have no such editable span.
function findPriceField(row: HTMLElement, date: string): HTMLElement | null {
  const cell = row.querySelector(`[data-test-id="cell-${date}"]`)
  if (!cell) return null
  const span = cell.querySelector('.js-grid-input') as HTMLElement | null
  if (!span) return null
  if (span.classList.contains('av-cal-list-editable-field__text--disabled')) return null
  return span
}

function readValue(field: HTMLElement): string {
  return (field.getAttribute('title') || field.textContent || '').trim()
}

// Activate the inline field, type the price, commit with Enter — no modal.
async function writePrice(field: HTMLElement, price: number): Promise<'changed' | 'attempted'> {
  const value = String(price)

  field.scrollIntoView({ behavior: 'auto', block: 'center', inline: 'center' })
  field.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  field.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  field.click()
  field.focus()
  await sleep(120)

  // Booking may swap in a real <input> on activation; otherwise edit the textbox span.
  const cell = field.closest('[data-test-id^="cell-"]') as HTMLElement | null
  let input = (cell?.querySelector('input') as HTMLInputElement | null) || null
  if (!input && document.activeElement instanceof HTMLInputElement) input = document.activeElement

  if (input) {
    setNativeValue(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
    pressEnter(input)
    input.blur()
  } else {
    const el = (document.activeElement instanceof HTMLElement ? document.activeElement : field) as HTMLElement
    el.textContent = value
    el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    pressEnter(el)
    el.blur()
  }

  await sleep(180)
  const after = cell ? findPriceField(cell.parentElement as HTMLElement, cell.getAttribute('data-test-id')!.replace('cell-', '')) : null
  const now = after ? readValue(after) : readValue(field)
  return now === value ? 'changed' : 'attempted'
}

function pressEnter(el: HTMLElement): void {
  for (const type of ['keydown', 'keypress', 'keyup']) {
    el.dispatchEvent(
      new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true } as any),
    )
  }
}

function setNativeValue(el: HTMLInputElement, value: string): void {
  const proto = Object.getPrototypeOf(el)
  const desc = Object.getOwnPropertyDescriptor(proto, 'value')
  if (desc?.set) desc.set.call(el, value)
  else el.value = value
}

function cleanRateName(raw: string): string {
  return raw
    .split('×')[0]
    .replace(/\s*(Edytuj|Ustawienia)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractRoomId(room: HTMLElement): string {
  return (room.getAttribute('data-test-id') || '').replace(/^room-/, '')
}

function normalizeDate(value: unknown): string {
  const text = String(value || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return ''
  const date = new Date(`${text}T00:00:00Z`)
  return Number.isNaN(date.getTime()) ? '' : text
}

function buildDateRange(checkIn: string, checkOut: string): string[] {
  const start = new Date(`${checkIn}T00:00:00Z`)
  const end = new Date(`${checkOut}T00:00:00Z`)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start >= end) return []
  const out: string[] = []
  const cursor = new Date(start)
  while (cursor < end) {
    out.push(cursor.toISOString().slice(0, 10))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return out
}

async function waitForElement(selector: string, timeoutMs: number): Promise<Element | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const node = document.querySelector(selector)
    if (node) return node
    await sleep(150)
  }
  return null
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}
