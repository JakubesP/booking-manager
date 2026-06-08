import { scrapeAvailability } from '../src/shared/bookingAvailability'
import { renderGrid } from '../src/popup/grid'

const statusEl = document.getElementById('status') as HTMLDivElement
const gridEl = document.getElementById('grid') as HTMLDivElement

void main()

async function main(): Promise<void> {
  setStatus('Wczytywanie booking.html…')
  try {
    const res = await fetch('/booking-incogni.html')
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const html = await res.text()

    const doc = new DOMParser().parseFromString(html, 'text/html')
    const data = scrapeAvailability(doc, '/booking.html (podgląd)')

    renderGrid(gridEl, data, async (room, date, currentlyUnavailable) => {
      // Preview only: there is no live Booking page, so just flip locally.
      const target = currentlyUnavailable ? 'otwarty' : 'zajęty'
      setStatus(`PODGLĄD: ${room.name} · ${date} → ${target} (klik tylko lokalny, bez realnej akcji)`)
      return { success: true }
    })

    setStatus(
      `Podgląd booking.html — pokoje: ${data.rooms.length}, dni: ${data.dates.length}. ` +
        'Kliknięcia przełączają tylko podgląd.',
    )
  } catch (error: any) {
    setStatus(`Nie udało się wczytać booking.html: ${error?.message || error}`, true)
  }
}

function setStatus(text: string, isError = false): void {
  statusEl.textContent = text
  statusEl.className = isError ? 'err' : ''
}
