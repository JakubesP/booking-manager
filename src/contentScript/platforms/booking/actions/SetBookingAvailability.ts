import type { SetBookingAvailabilityAction } from '../../../../types/actions'
import type { ActionResult } from '../../../../types/runtime'

const ROOM_SELECTOR = '.av-cal-list-room[data-test-id^="room-"]'

// Safety cap: a single action may change at most this many days unless the
// caller explicitly opts into a bulk change with allow_bulk=true. The side
// panel always sends exactly one day, so this only guards against bugs or a
// re-enabled server path accidentally flipping a huge range.
const MAX_DATES_PER_ACTION = 62

interface DateResult {
  date: string
  status: 'changed' | 'skipped' | 'would_change' | 'not_found' | 'failed'
  before_unavailable?: boolean
  after_unavailable?: boolean
  reason?: string
}

interface SetAvailabilityResult {
  available: boolean
  room_id: string
  total_dates: number
  changed_count: number
  skipped_count: number
  missing_count: number
  failed_count: number
  dry_run: boolean
  calendar_url: string
  date_results: DateResult[]
}

export async function executeSetBookingAvailability(
  action: SetBookingAvailabilityAction,
): Promise<ActionResult<SetAvailabilityResult>> {
  const calendarUrl = String(action?.calendar_url || '').trim()
  const roomId = String(action?.room_id || '').trim()
  const checkIn = normalizeDate(action?.check_in)
  const checkOut = normalizeDate(action?.check_out)
  const available = Boolean(action?.available)
  const dryRun = action?.dry_run === true

  if (!calendarUrl) {
    return { success: false, message: 'calendar_url is required' }
  }
  if (!checkIn || !checkOut) {
    return { success: false, message: 'check_in and check_out must be YYYY-MM-DD' }
  }

  const dates = buildDateRange(checkIn, checkOut)
  if (dates.length === 0) {
    return { success: false, message: 'Date range is empty. check_out must be after check_in.' }
  }

  if (action?.allow_bulk !== true && dates.length > MAX_DATES_PER_ACTION) {
    return {
      success: false,
      message:
        `Bezpieczeństwo: zakres ${dates.length} dni przekracza limit ${MAX_DATES_PER_ACTION}. ` +
        'Ustaw allow_bulk=true, aby świadomie wymusić zmianę zbiorczą.',
    }
  }

  const room = await waitForRoom(roomId)
  if (!room) {
    const msg = roomId
      ? `Room element not found: data-test-id="room-${roomId}"`
      : 'No room elements found on Booking calendar page'
    return { success: false, message: msg }
  }

  const targetUnavailable = !available
  const dateResults: DateResult[] = []

  // Scope to the status row: on live pages other rows reuse the same cell-<date> ids.
  const grid = (room.querySelector('[data-test-id="status-row"]') as HTMLElement | null) || room

  for (const date of dates) {
    const outcome = await processDateCell(grid, date, targetUnavailable, dryRun)
    dateResults.push(outcome)
  }

  const changedCount = dateResults.filter((row) => row.status === 'changed').length
  const skippedCount = dateResults.filter((row) => row.status === 'skipped').length
  const missingCount = dateResults.filter((row) => row.status === 'not_found').length
  const failedCount = dateResults.filter((row) => row.status === 'failed').length

  const result: SetAvailabilityResult = {
    available,
    room_id: roomId,
    total_dates: dates.length,
    changed_count: changedCount,
    skipped_count: skippedCount,
    missing_count: missingCount,
    failed_count: failedCount,
    dry_run: dryRun,
    calendar_url: calendarUrl,
    date_results: dateResults,
  }

  const success = failedCount === 0 && missingCount < dates.length
  const message = success
    ? `Processed ${dates.length} dates (changed=${changedCount}, skipped=${skippedCount})`
    : `Processed with issues (failed=${failedCount}, not_found=${missingCount})`

  return {
    success,
    message,
    data: result,
  }
}

async function waitForRoom(roomId: string): Promise<HTMLElement | null> {
  await waitForElement(ROOM_SELECTOR, 20000)

  if (roomId) {
    return (document.querySelector(`[data-test-id="room-${roomId}"]`) as HTMLElement | null) || null
  }

  return (document.querySelector(ROOM_SELECTOR) as HTMLElement | null) || null
}

async function processDateCell(
  room: HTMLElement,
  date: string,
  targetUnavailable: boolean,
  dryRun: boolean,
): Promise<DateResult> {
  const selector = `[data-test-id="cell-${date}"]`
  let cell = room.querySelector(selector) as HTMLElement | null

  if (!cell) {
    return {
      date,
      status: 'not_found',
      reason: `Missing cell ${selector}`,
    }
  }

  const beforeUnavailable = isUnavailable(cell)
  if (beforeUnavailable === targetUnavailable) {
    return {
      date,
      status: 'skipped',
      before_unavailable: beforeUnavailable,
      after_unavailable: beforeUnavailable,
      reason: 'Already in target state',
    }
  }

  if (dryRun) {
    return {
      date,
      status: 'would_change',
      before_unavailable: beforeUnavailable,
      reason: 'dry_run=true',
    }
  }

  try {
    cell.scrollIntoView({ behavior: 'auto', block: 'center', inline: 'center' })
    clickCell(cell)

    const changed = await waitForState(
      () => {
        cell = room.querySelector(selector) as HTMLElement | null
        if (!cell) return null
        return isUnavailable(cell)
      },
      targetUnavailable,
      4000,
    )

    if (!changed) {
      return {
        date,
        status: 'failed',
        before_unavailable: beforeUnavailable,
        reason: 'Cell state did not change after click',
      }
    }

    return {
      date,
      status: 'changed',
      before_unavailable: beforeUnavailable,
      after_unavailable: targetUnavailable,
    }
  } catch (error: any) {
    return {
      date,
      status: 'failed',
      before_unavailable: beforeUnavailable,
      reason: error?.message || String(error),
    }
  }
}

function clickCell(cell: HTMLElement): void {
  cell.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
  cell.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }))
  cell.click()
}

function isUnavailable(cell: HTMLElement): boolean {
  return cell.classList.contains('av-cal-list-cell--unavailable')
}

function normalizeDate(value: unknown): string {
  const text = String(value || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return ''
  const date = new Date(`${text}T00:00:00Z`)
  if (Number.isNaN(date.getTime())) return ''
  return text
}

function buildDateRange(checkIn: string, checkOut: string): string[] {
  const start = new Date(`${checkIn}T00:00:00Z`)
  const end = new Date(`${checkOut}T00:00:00Z`)

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start >= end) {
    return []
  }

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

async function waitForState(
  readState: () => boolean | null,
  expected: boolean,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    const value = readState()
    if (value === expected) return true
    await sleep(120)
  }

  return false
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}
