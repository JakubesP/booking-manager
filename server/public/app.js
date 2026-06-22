import { renderAvailabilityGrid, renderSelectionGrid, contiguousRanges, addDay } from './grid.js'

const API = '/api'
const $ = (sel) => document.querySelector(sel)
const state = { platforms: [], current: null }

let availCalendarUrl = ''
let priceCalendarUrl = ''
let priceSelection = null
let availFromOpen = false
let priceFromOpen = false

const apiKeyEl = $('#apiKey')
apiKeyEl.value = localStorage.getItem('bm_api_key') || ''
apiKeyEl.addEventListener('change', () => localStorage.setItem('bm_api_key', apiKeyEl.value.trim()))

const instanceIdEl = $('#instanceId')
instanceIdEl.value = localStorage.getItem('bm_instance') || ''
instanceIdEl.addEventListener('change', () => localStorage.setItem('bm_instance', instanceIdEl.value.trim()))

// Targets a specific extension instance by its code (empty = server picks a booking-manager client).
function withInstance(body) {
  const id = instanceIdEl.value.trim()
  return id ? { ...body, instance_id: id } : body
}

function headers() {
  const h = { 'Content-Type': 'application/json' }
  const key = apiKeyEl.value.trim()
  if (key) h['x-api-key'] = key
  return h
}

async function api(path, options = {}) {
  const res = await fetch(API + path, { headers: headers(), ...options })
  const text = await res.text()
  let json
  try {
    json = text ? JSON.parse(text) : {}
  } catch {
    json = { success: false, error: 'Niepoprawny JSON', raw: text }
  }
  return { ok: res.ok, status: res.status, json }
}

function showOut(result, isError) {
  const out = $('#out')
  out.textContent = typeof result === 'string' ? result : JSON.stringify(result, null, 2)
  out.className = isError ? 'err' : ''
}

// ---- Health / platforms ----
async function loadHealth() {
  const pill = $('#health')
  try {
    const { ok, json } = await api('/health')
    pill.textContent = ok && json.success ? `online · v${json.version}` : 'błąd'
    pill.className = `pill ${ok && json.success ? 'pill--ok' : 'pill--bad'}`
  } catch {
    pill.textContent = 'offline'
    pill.className = 'pill pill--bad'
  }
}

async function loadPlatforms() {
  const { json } = await api('/platforms')
  state.platforms = json.data || []
  const tabs = $('#platformTabs')
  tabs.innerHTML = ''
  for (const p of state.platforms) {
    const tab = document.createElement('button')
    tab.className = 'tab'
    tab.textContent = p.label
    tab.dataset.name = p.name
    tab.addEventListener('click', () => selectPlatform(p.name))
    tabs.appendChild(tab)
  }
  if (state.platforms[0]) selectPlatform(state.platforms[0].name)
}

function selectPlatform(name) {
  state.current = state.platforms.find((p) => p.name === name) || null
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.name === name))
  const caps = state.current?.capabilities || []
  document.querySelector('[data-sec="availability"]').style.display = caps.includes('set_availability') ? '' : 'none'
  document.querySelector('[data-sec="price"]').style.display = caps.includes('set_price') ? '' : 'none'
}

// ---- Section tabs ----
document.querySelectorAll('.section-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    const sec = tab.dataset.sec
    document.querySelectorAll('.section-tab').forEach((t) => t.classList.toggle('active', t === tab))
    document.querySelectorAll('.section').forEach((s) => s.classList.toggle('active', s.id === `sec-${sec}`))
  })
})

// ---- Price view toggle ----
$('#pvSimple').addEventListener('click', () => setPriceView('simple'))
$('#pvGrid').addEventListener('click', () => setPriceView('grid'))
function setPriceView(view) {
  $('#pvSimple').classList.toggle('active', view === 'simple')
  $('#pvGrid').classList.toggle('active', view === 'grid')
  $('#price-simple').classList.toggle('active', view === 'simple')
  $('#price-grid').classList.toggle('active', view === 'grid')
}

// ---- Atlas selects ----
async function populateAtlasSelects() {
  const { json } = await api('/atlas')
  const entries = Object.values(json.data || {})
  for (const sel of [$('#availAtlas'), $('#priceAtlas')]) {
    const prev = sel.value
    sel.innerHTML = ''
    if (entries.length === 0) {
      const opt = document.createElement('option')
      opt.value = ''
      opt.textContent = '— dodaj atlas w Ustawieniach —'
      sel.appendChild(opt)
      continue
    }
    for (const e of entries) {
      const opt = document.createElement('option')
      opt.value = e.atlas_id
      opt.textContent = e.atlas_id
      sel.appendChild(opt)
    }
    if (prev) sel.value = prev
  }
  renderAtlasList(entries)
}

// ---- Availability grid ----
async function loadAvailGrid(body, fromOpen) {
  $('#availGrid').innerHTML = '<div class="empty">Wczytywanie z rozszerzenia…</div>'
  const { ok, json } = await api(`/platforms/${plat()}/calendar`, { method: 'POST', body: JSON.stringify(withInstance(body)) })
  if (!ok || !json.success || !json.data) {
    $('#availGrid').innerHTML =
      '<div class="empty">Nie udało się wczytać. Czy rozszerzenie jest podłączone (Sterowanie z serwera/API)?</div>'
    return showOut(json, true)
  }
  availCalendarUrl = json.meta?.calendar_url || ''
  availFromOpen = fromOpen
  const data = json.data
  renderAvailabilityGrid($('#availGrid'), data, { onToggle: availToggle })
  if (fromOpen && data.dates && data.dates.length) {
    $('#availFrom').value = data.dates[0]
    $('#availTo').value = data.dates[data.dates.length - 1]
  }
  showOut(`Wczytano siatkę: ${data.rooms.length} pokoi, ${data.dates.length} dni${fromOpen ? ' (z otwartej strony)' : ''}.`)
}

$('#availLoad').addEventListener('click', () => {
  const atlas_id = $('#availAtlas').value
  const check_in = $('#availFrom').value
  const check_out = $('#availTo').value
  if (!atlas_id || !check_in || !check_out) return showOut('Wybierz atlas i zakres dat.', true)
  loadAvailGrid({ atlas_id, check_in, check_out }, false)
})
$('#availLoadOpen').addEventListener('click', () => loadAvailGrid({ from_open_page: true }, true))

async function availToggle(room, date, currentlyUnavailable) {
  const dry = $('#availDry').checked
  const body = {
    room_id: room.room_id,
    calendar_url: availCalendarUrl,
    check_in: date,
    check_out: addDay(date),
    available: currentlyUnavailable, // open if busy, close if open
    dry_run: dry,
    no_navigate: availFromOpen,
  }
  if (!availFromOpen) body.atlas_id = $('#availAtlas').value
  const { ok, json } = await api(`/platforms/${plat()}/availability`, { method: 'POST', body: JSON.stringify(withInstance(body)) })
  showOut(json, !ok || !json.success)
  return { success: ok && json.success, applied: !dry }
}

// ---- Price grid (selection) ----
async function loadPriceGrid(body, fromOpen) {
  $('#priceGrid').innerHTML = '<div class="empty">Wczytywanie z rozszerzenia…</div>'
  const { ok, json } = await api(`/platforms/${plat()}/calendar`, { method: 'POST', body: JSON.stringify(withInstance(body)) })
  if (!ok || !json.success || !json.data) {
    $('#priceGrid').innerHTML =
      '<div class="empty">Nie udało się wczytać. Czy rozszerzenie jest podłączone (Sterowanie z serwera/API)?</div>'
    return showOut(json, true)
  }
  priceCalendarUrl = json.meta?.calendar_url || ''
  priceFromOpen = fromOpen
  const data = json.data
  priceSelection = renderSelectionGrid($('#priceGrid'), data)
  populateRatePlans(data)
  if (fromOpen && data.dates && data.dates.length) {
    $('#priceFrom').value = data.dates[0]
    $('#priceTo').value = data.dates[data.dates.length - 1]
  }
  $('#priceApply').textContent = 'Zastosuj do zaznaczonych (0)'
  $('#priceApply').disabled = true
  showOut(`Wczytano siatkę cen${fromOpen ? ' (z otwartej strony)' : ''}: zaznacz komórki, podaj cenę i „Zastosuj".`)
}

$('#priceLoad').addEventListener('click', () => {
  const atlas_id = $('#priceAtlas').value
  const check_in = $('#priceFrom').value
  const check_out = $('#priceTo').value
  if (!atlas_id || !check_in || !check_out) return showOut('Wybierz atlas i zakres dat.', true)
  loadPriceGrid({ atlas_id, check_in, check_out }, false)
})
$('#priceLoadOpen').addEventListener('click', () => loadPriceGrid({ from_open_page: true }, true))

function populateRatePlans(data) {
  const sel = $('#priceRate')
  sel.innerHTML = ''
  const seen = new Set()
  for (const room of data.rooms || []) {
    for (const rp of room.ratePlans || []) {
      if (seen.has(rp.id)) continue
      seen.add(rp.id)
      const opt = document.createElement('option')
      opt.value = rp.id
      opt.textContent = rp.name
      sel.appendChild(opt)
    }
  }
  if (sel.options.length === 0) {
    const opt = document.createElement('option')
    opt.value = ''
    opt.textContent = '— brak planów —'
    sel.appendChild(opt)
  }
}

$('#priceGrid').addEventListener('click', () => {
  const n = priceSelection ? priceSelection.count() : 0
  const btn = $('#priceApply')
  btn.textContent = `Zastosuj do zaznaczonych (${n})`
  btn.disabled = n === 0
})

$('#priceApply').addEventListener('click', async () => {
  if (!priceSelection) return
  const cells = priceSelection.getSelected()
  if (cells.length === 0) return
  const ratePlanId = $('#priceRate').value
  const price = Number($('#priceVal').value)
  const currency = $('#priceCur').value.trim()
  const dry = $('#priceDry').checked
  if (!ratePlanId) return showOut('Wybierz plan taryfowy.', true)
  if (!Number.isFinite(price) || price <= 0) return showOut('Podaj poprawną cenę.', true)

  // Group selected cells by room, then into contiguous date ranges → fewer calls.
  const byRoom = new Map()
  for (const c of cells) {
    if (!byRoom.has(c.room_id)) byRoom.set(c.room_id, [])
    byRoom.get(c.room_id).push(c.date)
  }

  const results = []
  for (const [room_id, dates] of byRoom) {
    for (const range of contiguousRanges(dates)) {
      const body = {
        room_id,
        rate_plan_id: ratePlanId,
        calendar_url: priceCalendarUrl,
        check_in: range.check_in,
        check_out: range.check_out,
        price,
        currency,
        dry_run: dry,
        no_navigate: priceFromOpen,
      }
      if (!priceFromOpen) body.atlas_id = $('#priceAtlas').value
      const { ok, json } = await api(`/platforms/${plat()}/price`, { method: 'POST', body: JSON.stringify(withInstance(body)) })
      results.push({ room_id, ...range, ok: ok && json.success, message: json.data?.message || json.error })
    }
  }
  showOut({ applied_ranges: results.length, dry_run: dry, results }, results.some((r) => !r.ok))
})

// ---- Simple price form ----
$('#priceForm').addEventListener('submit', async (e) => {
  e.preventDefault()
  const d = {}
  for (const el of e.target.elements) {
    if (!el.name) continue
    if (el.type === 'checkbox') d[el.name] = el.checked
    else if (el.value !== '') d[el.name] = el.value
  }
  d.price = Number(d.price)
  const { ok, json } = await api(`/platforms/${plat()}/price`, { method: 'POST', body: JSON.stringify(withInstance(d)) })
  showOut(json, !ok || !json.success)
})

// ---- Settings: atlas + clients ----
$('#atlasForm').addEventListener('submit', async (e) => {
  e.preventDefault()
  const d = {}
  for (const el of e.target.elements) if (el.name && el.value !== '') d[el.name] = el.value
  const body = { atlas_id: d.atlas_id, booking: { hotel_id: d.hotel_id, room_id: d.room_id || '', ses: d.ses || '' } }
  const { ok, json } = await api('/atlas/upsert', { method: 'POST', body: JSON.stringify(body) })
  showOut(json, !ok || !json.success)
  populateAtlasSelects()
})

function renderAtlasList(entries) {
  const box = $('#atlasList')
  box.innerHTML = entries.length ? '' : '<div class="empty">Brak zapisanych mapowań.</div>'
  for (const e of entries) {
    const el = document.createElement('div')
    el.className = 'item'
    el.innerHTML = `<span><strong>${e.atlas_id}</strong></span><span>hotel ${e.booking?.hotel_id || '—'} · room ${e.booking?.room_id || '—'}</span>`
    box.appendChild(el)
  }
}

async function loadStatus() {
  const { json } = await api('/clients')
  const box = $('#clients')
  const rows = json.clients || []
  box.innerHTML = rows.length ? '' : '<div class="empty">Brak połączonych rozszerzeń.</div>'
  for (const c of rows) {
    const el = document.createElement('div')
    el.className = 'item'
    const left = document.createElement('span')
    left.innerHTML = `<code>${c.instance_id}</code>${c.source ? ` <small>${c.source}</small>` : ''}`
    const right = document.createElement('span')
    right.textContent = c.connected ? '🟢 ' : '⚪ '
    const use = document.createElement('button')
    use.className = 'btn btn--ghost btn--sm'
    use.textContent = 'Użyj'
    use.addEventListener('click', () => {
      instanceIdEl.value = c.instance_id
      localStorage.setItem('bm_instance', c.instance_id)
      showOut('Ustawiono instancję docelową: ' + c.instance_id)
    })
    right.appendChild(use)
    el.append(left, right)
    box.appendChild(el)
  }
}

$('#refreshStatus').addEventListener('click', loadStatus)
$('#clearOut').addEventListener('click', () => showOut('—', false))

function plat() {
  return state.current?.name || 'booking'
}

// ---- Init ----
loadHealth()
loadPlatforms()
populateAtlasSelects()
loadStatus()
setInterval(loadHealth, 15000)
