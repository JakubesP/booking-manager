import type { ActionResult } from '../../../../types/runtime'
import {
  ROOM_SELECTOR,
  scrapeAvailability,
  type ListAvailabilityData,
} from '../../../../shared/bookingAvailability'

export async function executeListBookingAvailability(): Promise<ActionResult<ListAvailabilityData>> {
  await waitForElement(ROOM_SELECTOR, 15000)

  const data = scrapeAvailability(document, window.location.href)
  if (data.rooms.length === 0) {
    return {
      success: false,
      message: 'Nie znaleziono pokoi. Otwórz kalendarz dostępności Booking.com.',
    }
  }

  return {
    success: true,
    message: `Odczytano ${data.rooms.length} pokoi, ${data.dates.length} dni`,
    data,
  }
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
