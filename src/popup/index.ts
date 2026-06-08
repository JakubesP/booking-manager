import { detectPlatformFromHostname } from '../platforms'
import type { Action } from '../types/actions'
import type { ActionResult } from '../types/runtime'
import type { ListAvailabilityData, RoomAvailability } from '../shared/bookingAvailability'
import { renderGrid, type ToggleResult } from './grid'

const statusEl = document.getElementById('status') as HTMLDivElement
const gridEl = document.getElementById('grid') as HTMLDivElement
const refreshBtn = document.getElementById('refresh') as HTMLButtonElement
const dryRunEl = document.getElementById('dryrun') as HTMLInputElement

let activeTabId: number | null = null
let activeTabUrl = ''
let loadToken = 0
let reloadTimer: number | undefined

void init()

function init(): void {
  refreshBtn.addEventListener('click', () => void load())

  dryRunEl.addEventListener('change', () => {
    if (dryRunEl.checked) {
      setStatus('Tryb testowy włączony — kliknięcia nie zmieniają strony.')
    } else {
      setStatus('Uwaga: tryb testowy WYŁĄCZONY — kliknięcia będą zapisywane na Booking.', true)
    }
  })

  // Keep the panel in sync with the tab the user is looking at.
  chrome.tabs.onActivated.addListener(() => scheduleReload())
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === 'complete' && tabId === activeTabId) scheduleReload()
  })

  void load()
}

function scheduleReload(): void {
  if (reloadTimer !== undefined) clearTimeout(reloadTimer)
  reloadTimer = setTimeout(() => void load(), 250) as unknown as number
}

async function load(): Promise<void> {
  const token = ++loadToken
  setStatus('Ładowanie…')
  gridEl.replaceChildren()

  const tab = await getActiveTab()
  if (token !== loadToken) return

  if (!tab || tab.id == null || !tab.url) {
    setStatus('Nie znaleziono aktywnej karty.', true)
    return
  }

  const platform = safeDetectPlatform(tab.url)
  if (!platform || platform.name !== 'booking') {
    setStatus('Otwórz kartę z kalendarzem dostępności Booking.com — panel odświeży się sam.', true)
    return
  }

  activeTabId = tab.id
  activeTabUrl = tab.url

  const res = await sendToTab<ListAvailabilityData>({ type: 'list_booking_availability', platform: 'booking' })
  if (token !== loadToken) return

  if (!res?.success || !res.data) {
    setStatus(res?.message || 'Nie udało się odczytać pokoi z tej strony.', true)
    return
  }

  renderGrid(gridEl, res.data, onToggle)
  setStatus(`Pokoje: ${res.data.rooms.length} · dni: ${res.data.dates.length}`)
}

async function onToggle(room: RoomAvailability, date: string, currentlyUnavailable: boolean): Promise<ToggleResult> {
  // Safety guard: only ever act on a single day for a single, known room.
  if (!room.room_id) {
    setStatus('Brak identyfikatora pokoju — pominięto dla bezpieczeństwa.', true)
    return { success: false, applied: false }
  }

  // Open it when it is busy, mark it busy when it is open.
  const targetAvailable = currentlyUnavailable
  const dryRun = dryRunEl.checked
  const targetLabel = targetAvailable ? 'otwarty' : 'zajęty'

  const action: Action = {
    type: 'set_booking_availability',
    platform: 'booking',
    room_id: room.room_id,
    calendar_url: activeTabUrl,
    check_in: date,
    check_out: addDay(date), // exactly one day — never a range
    available: targetAvailable,
    dry_run: dryRun,
  }

  const res = await sendToTab(action)
  if (!res?.success) {
    setStatus(res?.message || 'Akcja nie powiodła się.', true)
    return { success: false, applied: false, message: res?.message }
  }

  if (dryRun) {
    setStatus(`Tryb testowy: ${room.name} · ${date} → zmieniłoby na „${targetLabel}" (strona bez zmian)`)
    return { success: true, applied: false }
  }

  setStatus(`Zmieniono: ${room.name} · ${date} → ${targetLabel}`)
  return { success: true, applied: true }
}

function getActiveTab(): Promise<chrome.tabs.Tab | undefined> {
  return new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => resolve(tabs?.[0]))
  })
}

function sendToTab<T = unknown>(action: Action): Promise<ActionResult<T> | null> {
  return new Promise((resolve) => {
    if (activeTabId == null) {
      resolve(null)
      return
    }
    chrome.tabs.sendMessage(activeTabId, { action, origin: 'popup' }, (response: ActionResult<T>) => {
      if (chrome.runtime.lastError) {
        resolve({
          success: false,
          message:
            chrome.runtime.lastError.message ||
            'Brak połączenia ze stroną. Odśwież kartę kalendarza i spróbuj ponownie.',
        })
        return
      }
      resolve(response ?? null)
    })
  })
}

function addDay(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`)
  parsed.setUTCDate(parsed.getUTCDate() + 1)
  return parsed.toISOString().slice(0, 10)
}

function safeDetectPlatform(url: string) {
  try {
    return detectPlatformFromHostname(new URL(url).hostname)
  } catch {
    return null
  }
}

function setStatus(text: string, isError = false): void {
  statusEl.textContent = text
  statusEl.className = isError ? 'err' : ''
}
