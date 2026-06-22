import { detectPlatformFromHostname } from '../platforms'
import type { Action } from '../types/actions'
import type { ActionResult } from '../types/runtime'
import type { ListAvailabilityData, RoomAvailability } from '../shared/bookingAvailability'
import { renderGrid, renderSelectionGrid, contiguousRanges, type ToggleResult, type SelectionHandle } from './grid'

const statusEl = document.getElementById('status') as HTMLDivElement
const gridEl = document.getElementById('grid') as HTMLDivElement
const refreshBtn = document.getElementById('refresh') as HTMLButtonElement
const dryRunEl = document.getElementById('dryrun') as HTMLInputElement
const platformNameEl = document.getElementById('platformName') as HTMLElement

// Price tab elements
const priceViewEl = document.getElementById('priceView') as HTMLDivElement
const priceFormEl = document.getElementById('priceForm') as HTMLFormElement
const priceRoomEl = document.getElementById('priceRoom') as HTMLSelectElement
const priceRateEl = document.getElementById('priceRate') as HTMLSelectElement
const priceFromEl = document.getElementById('priceFrom') as HTMLInputElement
const priceToEl = document.getElementById('priceTo') as HTMLInputElement
const priceValueEl = document.getElementById('priceValue') as HTMLInputElement
const priceCurrencyEl = document.getElementById('priceCurrency') as HTMLInputElement

// Price grid (Siatka) elements
const pvSimpleEl = document.getElementById('pvSimple') as HTMLButtonElement
const pvGridEl = document.getElementById('pvGrid') as HTMLButtonElement
const priceSimpleEl = document.getElementById('priceSimple') as HTMLDivElement
const priceGridSubEl = document.getElementById('priceGridSub') as HTMLDivElement
const priceGridRateEl = document.getElementById('priceGridRate') as HTMLSelectElement
const priceGridValEl = document.getElementById('priceGridVal') as HTMLInputElement
const priceGridCurEl = document.getElementById('priceGridCur') as HTMLInputElement
const priceGridApplyEl = document.getElementById('priceGridApply') as HTMLButtonElement
const priceGridElEl = document.getElementById('priceGridEl') as HTMLDivElement

// Settings: opt-in remote control (server/API/web UI via WebSocket).
const wsEnableEl = document.getElementById('wsEnable') as HTMLInputElement
const wsStatusEl = document.getElementById('wsStatus') as HTMLElement
const instanceCodeEl = document.getElementById('instanceCode') as HTMLInputElement

let activeTabId: number | null = null
let activeTabUrl = ''
let currentRooms: RoomAvailability[] = []
let currentData: ListAvailabilityData | null = null
let priceSelection: SelectionHandle | null = null
let loadToken = 0
let reloadTimer: number | undefined

void init()

function init(): void {
  refreshBtn.addEventListener('click', () => void load())

  dryRunEl.addEventListener('change', () => {
    if (dryRunEl.checked) setStatus('Tryb testowy włączony — kliknięcia nie zmieniają strony.')
    else setStatus('Uwaga: tryb testowy WYŁĄCZONY — zmiany będą zapisywane na Booking.', true)
  })

  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => selectView((tab as HTMLElement).dataset.view || 'grid'))
  })

  priceRoomEl.addEventListener('change', () => populateRatePlans())
  priceFormEl.addEventListener('submit', (e) => {
    e.preventDefault()
    void submitPrice()
  })

  pvSimpleEl.addEventListener('click', () => setPriceView('simple'))
  pvGridEl.addEventListener('click', () => setPriceView('grid'))
  priceGridApplyEl.addEventListener('click', () => void applyPriceGrid())

  // Remote-control toggle (off by default; the panel itself works without it).
  void chrome.storage.local.get(['wsControlEnabled', 'wsControlState', 'wsControlClientId']).then((cfg) => {
    wsEnableEl.checked = cfg.wsControlEnabled === true
    updateWsStatus(cfg.wsControlState)
    // Instance code = the WS client id used to target this specific extension.
    let code = String(cfg.wsControlClientId || '').trim()
    if (!code) {
      code = generateInstanceCode()
      void chrome.storage.local.set({ wsControlClientId: code })
    }
    instanceCodeEl.value = code
  })
  wsEnableEl.addEventListener('change', () => {
    void chrome.storage.local.set({ wsControlEnabled: wsEnableEl.checked })
  })
  instanceCodeEl.addEventListener('change', () => {
    const code = instanceCodeEl.value.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || generateInstanceCode()
    instanceCodeEl.value = code
    void chrome.storage.local.set({ wsControlClientId: code })
  })
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.wsControlState) updateWsStatus(changes.wsControlState.newValue)
  })

  // Keep the panel in sync with the tab the user is looking at.
  chrome.tabs.onActivated.addListener(() => scheduleReload())
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === 'complete' && tabId === activeTabId) scheduleReload()
  })

  void load()
}

function selectView(view: string): void {
  document.querySelectorAll('.tab').forEach((t) => {
    t.classList.toggle('active', (t as HTMLElement).dataset.view === view)
  })
  gridEl.classList.toggle('hidden', view !== 'grid')
  priceViewEl.classList.toggle('hidden', view !== 'price')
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
    setPlatform(null)
    return
  }

  const platform = safeDetectPlatform(tab.url)
  setPlatform(platform?.label || null)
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

  currentRooms = res.data.rooms
  currentData = res.data
  renderGrid(gridEl, res.data, onToggle)
  populateRooms()
  renderPriceGrid()
  setStatus(`Pokoje: ${res.data.rooms.length} · dni: ${res.data.dates.length}`)
}

// ---- Availability toggle ----
async function onToggle(room: RoomAvailability, date: string, currentlyUnavailable: boolean): Promise<ToggleResult> {
  if (!room.room_id) {
    setStatus('Brak identyfikatora pokoju — pominięto dla bezpieczeństwa.', true)
    return { success: false, applied: false }
  }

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

// ---- Price tab ----
function populateRooms(): void {
  priceRoomEl.replaceChildren()
  for (const room of currentRooms) {
    const opt = document.createElement('option')
    opt.value = room.room_id
    opt.textContent = room.name
    priceRoomEl.appendChild(opt)
  }
  populateRatePlans()
}

function populateRatePlans(): void {
  priceRateEl.replaceChildren()
  const room = currentRooms.find((r) => r.room_id === priceRoomEl.value)
  const plans = room?.ratePlans || []
  if (plans.length === 0) {
    const opt = document.createElement('option')
    opt.value = ''
    opt.textContent = '— brak planów —'
    priceRateEl.appendChild(opt)
    return
  }
  for (const plan of plans) {
    const opt = document.createElement('option')
    opt.value = plan.id
    opt.textContent = plan.name
    priceRateEl.appendChild(opt)
  }
}

async function submitPrice(): Promise<void> {
  const roomId = priceRoomEl.value
  const ratePlanId = priceRateEl.value
  const from = priceFromEl.value
  const to = priceToEl.value
  const price = Number(priceValueEl.value)
  const currency = priceCurrencyEl.value.trim()
  const dryRun = dryRunEl.checked

  if (!roomId || !ratePlanId) return setStatus('Wybierz pokój i plan taryfowy.', true)
  if (!from || !to) return setStatus('Podaj zakres dat (Od/Do).', true)
  if (!Number.isFinite(price) || price <= 0) return setStatus('Podaj poprawną cenę.', true)

  const roomName = currentRooms.find((r) => r.room_id === roomId)?.name || roomId
  const submitBtn = document.getElementById('priceSubmit') as HTMLButtonElement
  submitBtn.disabled = true

  const action: Action = {
    type: 'set_booking_price',
    platform: 'booking',
    room_id: roomId,
    calendar_url: activeTabUrl,
    rate_plan_id: ratePlanId,
    check_in: from,
    check_out: addDay(to), // From..To inclusive
    price,
    currency,
    dry_run: dryRun,
  }

  const res = await sendToTab(action)
  submitBtn.disabled = false

  if (!res?.success) {
    setStatus(res?.message || 'Nie udało się ustawić ceny.', true)
    return
  }
  const prefix = dryRun ? 'Tryb testowy — ' : ''
  setStatus(`${prefix}${roomName}: ${price}${currency ? ' ' + currency : ''} (${from}–${to}). ${res.message || ''}`.trim())
}

// ---- Price grid (Siatka): selection-based ----
function setPriceView(view: 'simple' | 'grid'): void {
  pvSimpleEl.classList.toggle('active', view === 'simple')
  pvGridEl.classList.toggle('active', view === 'grid')
  priceSimpleEl.classList.toggle('active', view === 'simple')
  priceGridSubEl.classList.toggle('active', view === 'grid')
}

function renderPriceGrid(): void {
  if (!currentData) return

  priceGridRateEl.replaceChildren()
  const seen = new Set<string>()
  for (const room of currentData.rooms) {
    for (const rp of room.ratePlans) {
      if (seen.has(rp.id)) continue
      seen.add(rp.id)
      const opt = document.createElement('option')
      opt.value = rp.id
      opt.textContent = rp.name
      priceGridRateEl.appendChild(opt)
    }
  }
  if (priceGridRateEl.options.length === 0) {
    const opt = document.createElement('option')
    opt.value = ''
    opt.textContent = '— brak planów —'
    priceGridRateEl.appendChild(opt)
  }

  priceSelection = renderSelectionGrid(priceGridElEl, currentData, updatePriceApplyButton)
  updatePriceApplyButton()
}

function updatePriceApplyButton(): void {
  const n = priceSelection ? priceSelection.count() : 0
  priceGridApplyEl.textContent = `Zastosuj do zaznaczonych (${n})`
  priceGridApplyEl.disabled = n === 0
}

async function applyPriceGrid(): Promise<void> {
  if (!priceSelection) return
  const cells = priceSelection.getSelected()
  if (cells.length === 0) return

  const ratePlanId = priceGridRateEl.value
  const price = Number(priceGridValEl.value)
  const currency = priceGridCurEl.value.trim()
  const dryRun = dryRunEl.checked
  if (!ratePlanId) return setStatus('Wybierz plan taryfowy.', true)
  if (!Number.isFinite(price) || price <= 0) return setStatus('Podaj poprawną cenę.', true)

  // Group selected cells by room, then into contiguous date ranges → fewer actions.
  const byRoom = new Map<string, string[]>()
  for (const c of cells) {
    if (!byRoom.has(c.room_id)) byRoom.set(c.room_id, [])
    byRoom.get(c.room_id)!.push(c.date)
  }

  priceGridApplyEl.disabled = true
  let okCount = 0
  let total = 0
  for (const [roomId, dates] of byRoom) {
    for (const range of contiguousRanges(dates)) {
      total += 1
      const action: Action = {
        type: 'set_booking_price',
        platform: 'booking',
        room_id: roomId,
        calendar_url: activeTabUrl,
        rate_plan_id: ratePlanId,
        check_in: range.check_in,
        check_out: range.check_out,
        price,
        currency,
        dry_run: dryRun,
      }
      const res = await sendToTab(action)
      if (res?.success) okCount += 1
    }
  }
  priceGridApplyEl.disabled = false

  const prefix = dryRun ? 'Tryb testowy — ' : ''
  setStatus(
    `${prefix}ceny: ${okCount}/${total} zakres(ów) OK · ${price}${currency ? ' ' + currency : ''} (${cells.length} dni zazn.)`,
    okCount < total,
  )
}

// ---- helpers ----
function setPlatform(label: string | null): void {
  platformNameEl.textContent = label || '—'
}

function updateWsStatus(state: any): void {
  const status = state?.status
  wsStatusEl.textContent = status ? `WS: ${status}` : ''
}

function generateInstanceCode(): string {
  const arr = new Uint8Array(3)
  crypto.getRandomValues(arr)
  return 'bm-' + Array.from(arr).map((b) => b.toString(16).padStart(2, '0')).join('')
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
    chrome.tabs.sendMessage(activeTabId, { action, origin: 'sidepanel' }, (response: ActionResult<T>) => {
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
