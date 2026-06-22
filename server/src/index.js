import http from 'node:http'
import { URL, fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import express from 'express'
import swaggerUi from 'swagger-ui-express'
import cors from 'cors'
import { WebSocketServer } from 'ws'

import {
  API_KEY,
  API_PREFIX,
  DEFAULT_ACTION_TIMEOUT_MS,
  MAX_ACTION_TIMEOUT_MS,
  PORT,
  SERVICE_NAME,
  SERVICE_VERSION,
  WS_PATH,
  listMissingEnv,
} from './config.js'
import {
  buildActionEnvelope,
  clampTimeout,
  compareIsoDates,
  dateMinusDays,
  isIsoDate,
  makeId,
  nowIso,
} from './utils.js'
import {
  cleanupPendingForClient,
  createPendingRequest,
  listClients,
  pendingSize,
  pickClientByInstanceId,
  pickRandomClient,
  popPendingRequest,
  registerClient,
  removeClient,
  touchClient,
} from './state.js'
import { getAtlasEntry, listAtlasEntries, upsertAtlasEntry } from './atlasStore.js'
import { getPlatform, listPlatforms } from './platforms.js'
import { buildOpenApiSpec } from './openapi.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = resolve(__dirname, '../public')

const app = express()
app.use(cors())
app.use(express.json({ limit: '1mb' }))

// Swagger UI + raw spec are public (registered before the API-key gate).
const openApiSpec = buildOpenApiSpec()
app.get(`${API_PREFIX}/openapi.json`, (_req, res) => res.json(openApiSpec))
app.use(
  `${API_PREFIX}/docs`,
  swaggerUi.serve,
  swaggerUi.setup(openApiSpec, { customSiteTitle: 'Booking Manager API', customCss: '.swagger-ui .topbar { display: none }' }),
)

function requireApiKey(req, res, next) {
  if (!API_KEY) return next()
  if (req.path === '/health') return next()

  const fromHeader = String(req.headers['x-api-key'] || '').trim()
  const authz = String(req.headers['authorization'] || '')
  const bearer = authz.startsWith('Bearer ') ? authz.slice(7).trim() : ''
  const provided = fromHeader || bearer

  if (!provided || provided !== API_KEY) {
    return res.status(401).json({ success: false, error: 'Invalid or missing API key' })
  }

  return next()
}

app.use(API_PREFIX, requireApiKey)

app.get(`${API_PREFIX}/health`, (_req, res) => {
  res.json({
    success: true,
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    timestamp: nowIso(),
    ws_path: WS_PATH,
    pending_actions: pendingSize(),
    missing_env: listMissingEnv(),
  })
})

app.get(`${API_PREFIX}/clients`, (_req, res) => {
  res.json({
    success: true,
    clients: listClients(),
  })
})

app.get(`${API_PREFIX}/platforms`, (_req, res) => {
  res.json({
    success: true,
    data: listPlatforms(),
  })
})

app.get(`${API_PREFIX}/atlas`, (_req, res) => {
  res.json({
    success: true,
    data: listAtlasEntries(),
  })
})

app.post(`${API_PREFIX}/atlas/upsert`, (req, res) => {
  try {
    const atlasId = String(req.body?.atlas_id || '').trim()
    const booking = req.body?.booking && typeof req.body.booking === 'object' ? req.body.booking : {}

    const hotelId = String(booking.hotel_id || req.body?.hotel_id || '').trim()
    const roomId = String(booking.room_id || req.body?.room_id || '').trim()
    const ses = String(booking.ses || req.body?.ses || '').trim()
    const lang = String(booking.lang || req.body?.lang || 'pl').trim() || 'pl'
    const source = String(booking.source || req.body?.source || 'nav').trim() || 'nav'
    const viewMode = String(booking.view_mode || req.body?.view_mode || 'LIST').trim() || 'LIST'

    if (!atlasId) {
      return res.status(400).json({ success: false, error: 'atlas_id is required' })
    }
    if (!hotelId) {
      return res.status(400).json({ success: false, error: 'booking.hotel_id is required' })
    }

    const entry = upsertAtlasEntry(atlasId, {
      booking: {
        hotel_id: hotelId,
        room_id: roomId,
        ses,
        lang,
        source,
        view_mode: viewMode,
      },
    })

    return res.json({ success: true, data: entry })
  } catch (error) {
    return sendActionError(res, error)
  }
})

app.post(`${API_PREFIX}/actions/execute`, async (req, res) => {
  try {
    const instanceId = String(req.body?.instance_id || '').trim()
    const action = normalizeIncomingAction(req.body?.action)
    const timeoutMs = clampTimeout(req.body?.timeout_ms, DEFAULT_ACTION_TIMEOUT_MS, MAX_ACTION_TIMEOUT_MS)

    if (!action || typeof action !== 'object') {
      return res.status(400).json({ success: false, error: 'action object is required' })
    }
    if (!action.type || typeof action.type !== 'string') {
      return res.status(400).json({ success: false, error: 'action.type is required' })
    }

    const result = await executeActionAndWait({ instanceId, action, timeoutMs })
    return res.json({ success: true, data: result })
  } catch (error) {
    return sendActionError(res, error)
  }
})

async function handleAvailability(platformName, req, res) {
  try {
    const platform = getPlatform(platformName)
    if (!platform) {
      return res.status(404).json({ success: false, error: `Nieznana platforma: ${platformName}` })
    }
    if (!platform.capabilities.includes('set_availability')) {
      return res.status(400).json({ success: false, error: `Platforma ${platform.name} nie wspiera dostępności` })
    }

    const instanceId = String(req.body?.instance_id || '').trim()
    const overrideUrl = String(req.body?.calendar_url || '').trim()
    const noNavigate = req.body?.no_navigate === true
    const atlasId = String(req.body?.atlas_id || '').trim()

    if (typeof req.body?.available !== 'boolean') {
      return res.status(400).json({ success: false, error: 'available (boolean) is required' })
    }

    const checkIn = String(req.body?.check_in || '').trim()
    const checkOut = String(req.body?.check_out || '').trim()
    if (!isIsoDate(checkIn) || !isIsoDate(checkOut)) {
      return res.status(400).json({ success: false, error: 'check_in and check_out must be YYYY-MM-DD' })
    }
    if (compareIsoDates(checkIn, checkOut) >= 0) {
      return res.status(400).json({ success: false, error: 'check_out must be after check_in' })
    }

    // atlas_id is only required when we must build the calendar URL ourselves.
    if (!overrideUrl && !atlasId) {
      return res.status(400).json({ success: false, error: 'atlas_id is required (or pass calendar_url)' })
    }
    const atlas = atlasId ? getAtlasEntry(atlasId) : null
    if (atlasId && !atlas) {
      return res.status(404).json({ success: false, error: `atlas_id not found: ${atlasId}` })
    }

    const booking = atlas?.booking && typeof atlas.booking === 'object' ? atlas.booking : {}
    const hotelId = String(req.body?.hotel_id || booking.hotel_id || '').trim()
    const roomId = String(req.body?.room_id || booking.room_id || '').trim()
    const ses = String(req.body?.ses || booking.ses || '').trim()
    const lang = String(req.body?.lang || booking.lang || 'pl').trim() || 'pl'
    const source = String(req.body?.source || booking.source || 'nav').trim() || 'nav'
    const viewMode = String(req.body?.view_mode || booking.view_mode || 'LIST').trim() || 'LIST'

    let calendarUrl = overrideUrl
    if (!calendarUrl) {
      if (!hotelId) return res.status(400).json({ success: false, error: `hotel_id missing in atlas ${atlasId}` })
      if (!ses) {
        return res.status(400).json({
          success: false,
          error: `ses missing in atlas ${atlasId}. Skopiuj go z linku „Strona główna" w Extranecie.`,
        })
      }
      const from = String(req.body?.from || checkIn).trim()
      const until = String(req.body?.until || dateMinusDays(checkOut, 1)).trim()
      calendarUrl = platform.buildCalendarUrl({ hotelId, roomId, lang, ses, source, viewMode, from, until })
    }

    const action = {
      type: platform.actions.availability,
      platform: platform.name,
      atlas_id: atlasId,
      calendar_url: calendarUrl,
      hotel_id: hotelId,
      room_id: roomId,
      check_in: checkIn,
      check_out: checkOut,
      available: req.body.available === true,
      dry_run: req.body?.dry_run === true,
      no_navigate: noNavigate,
    }

    const timeoutMs = clampTimeout(req.body?.timeout_ms, DEFAULT_ACTION_TIMEOUT_MS, MAX_ACTION_TIMEOUT_MS)
    const result = await executeActionAndWait({ instanceId, action, timeoutMs })

    return res.json({
      success: true,
      data: result,
      meta: {
        platform: platform.name,
        atlas_id: atlasId,
        calendar_url: calendarUrl,
      },
    })
  } catch (error) {
    return sendActionError(res, error)
  }
}

app.post(`${API_PREFIX}/platforms/:platform/availability`, (req, res) =>
  handleAvailability(req.params.platform, req, res),
)
// Wsteczna zgodność ze starym endpointem.
app.post(`${API_PREFIX}/booking/availability`, (req, res) => handleAvailability('booking', req, res))

async function handlePrice(platformName, req, res) {
  try {
    const platform = getPlatform(platformName)
    if (!platform) {
      return res.status(404).json({ success: false, error: `Nieznana platforma: ${platformName}` })
    }
    if (!platform.capabilities.includes('set_price')) {
      return res.status(400).json({ success: false, error: `Platforma ${platform.name} nie wspiera cen` })
    }

    const instanceId = String(req.body?.instance_id || '').trim()
    const overrideUrl = String(req.body?.calendar_url || '').trim()
    const noNavigate = req.body?.no_navigate === true
    const atlasId = String(req.body?.atlas_id || '').trim()
    const ratePlanId = String(req.body?.rate_plan_id || '').trim()
    const price = Number(req.body?.price)

    if (!overrideUrl && !atlasId) {
      return res.status(400).json({ success: false, error: 'atlas_id is required (or pass calendar_url)' })
    }
    if (!ratePlanId) {
      return res.status(400).json({ success: false, error: 'rate_plan_id is required' })
    }
    if (!Number.isFinite(price) || price <= 0) {
      return res.status(400).json({ success: false, error: 'price must be a positive number' })
    }

    const checkIn = String(req.body?.check_in || '').trim()
    const checkOut = String(req.body?.check_out || '').trim()
    if (!isIsoDate(checkIn) || !isIsoDate(checkOut)) {
      return res.status(400).json({ success: false, error: 'check_in and check_out must be YYYY-MM-DD' })
    }
    if (compareIsoDates(checkIn, checkOut) >= 0) {
      return res.status(400).json({ success: false, error: 'check_out must be after check_in' })
    }

    const atlas = atlasId ? getAtlasEntry(atlasId) : null
    if (atlasId && !atlas) {
      return res.status(404).json({ success: false, error: `atlas_id not found: ${atlasId}` })
    }

    const booking = atlas?.booking && typeof atlas.booking === 'object' ? atlas.booking : {}
    const hotelId = String(req.body?.hotel_id || booking.hotel_id || '').trim()
    const roomId = String(req.body?.room_id || booking.room_id || '').trim()
    const ses = String(req.body?.ses || booking.ses || '').trim()
    const lang = String(req.body?.lang || booking.lang || 'pl').trim() || 'pl'
    const source = String(req.body?.source || booking.source || 'nav').trim() || 'nav'
    const viewMode = String(req.body?.view_mode || booking.view_mode || 'LIST').trim() || 'LIST'
    const currency = String(req.body?.currency || platform.currency || '').trim()

    let calendarUrl = overrideUrl
    if (!calendarUrl) {
      if (!hotelId) return res.status(400).json({ success: false, error: `hotel_id missing in atlas ${atlasId}` })
      if (!ses) return res.status(400).json({ success: false, error: `ses missing in atlas ${atlasId}` })
      const from = String(req.body?.from || checkIn).trim()
      const until = String(req.body?.until || dateMinusDays(checkOut, 1)).trim()
      calendarUrl = platform.buildCalendarUrl({ hotelId, roomId, lang, ses, source, viewMode, from, until })
    }

    const action = {
      type: platform.actions.price,
      platform: platform.name,
      atlas_id: atlasId,
      calendar_url: calendarUrl,
      hotel_id: hotelId,
      room_id: roomId,
      rate_plan_id: ratePlanId,
      check_in: checkIn,
      check_out: checkOut,
      price,
      currency,
      dry_run: req.body?.dry_run === true,
      no_navigate: noNavigate,
    }

    const timeoutMs = clampTimeout(req.body?.timeout_ms, DEFAULT_ACTION_TIMEOUT_MS, MAX_ACTION_TIMEOUT_MS)
    const result = await executeActionAndWait({ instanceId, action, timeoutMs })

    return res.json({
      success: true,
      data: result,
      meta: { platform: platform.name, atlas_id: atlasId, calendar_url: calendarUrl },
    })
  } catch (error) {
    return sendActionError(res, error)
  }
}

app.post(`${API_PREFIX}/platforms/:platform/price`, (req, res) => handlePrice(req.params.platform, req, res))

// Reads the live calendar (rooms × days + rate plans) via the connected extension,
// so the web UI can render the same grid as the side panel.
async function handleCalendar(platformName, req, res) {
  try {
    const platform = getPlatform(platformName)
    if (!platform) {
      return res.status(404).json({ success: false, error: `Nieznana platforma: ${platformName}` })
    }
    if (!platform.capabilities.includes('list_availability')) {
      return res.status(400).json({ success: false, error: `Platforma ${platform.name} nie wspiera odczytu` })
    }

    const instanceId = String(req.body?.instance_id || '').trim()
    const timeoutMs = clampTimeout(req.body?.timeout_ms, DEFAULT_ACTION_TIMEOUT_MS, MAX_ACTION_TIMEOUT_MS)

    // "From the open page": scrape whatever calendar is already open in the
    // extension's Booking tab, as-is (no atlas, no navigation, dates already set).
    if (req.body?.from_open_page === true) {
      const action = { type: platform.actions.list, platform: platform.name, no_navigate: true }
      const result = await executeActionAndWait({ instanceId, action, timeoutMs })
      const payload = result?.result?.data || null
      return res.json({
        success: true,
        data: payload,
        meta: { platform: platform.name, from_open_page: true, calendar_url: payload?.calendar_url || '' },
      })
    }

    const atlasId = String(req.body?.atlas_id || '').trim()
    if (!atlasId) {
      return res.status(400).json({ success: false, error: 'atlas_id is required' })
    }

    const checkIn = String(req.body?.check_in || '').trim()
    const checkOut = String(req.body?.check_out || '').trim()
    if (!isIsoDate(checkIn) || !isIsoDate(checkOut) || compareIsoDates(checkIn, checkOut) >= 0) {
      return res.status(400).json({ success: false, error: 'check_in/check_out must be YYYY-MM-DD and ordered' })
    }

    const atlas = getAtlasEntry(atlasId)
    if (!atlas) {
      return res.status(404).json({ success: false, error: `atlas_id not found: ${atlasId}` })
    }

    const booking = atlas.booking && typeof atlas.booking === 'object' ? atlas.booking : {}
    const hotelId = String(req.body?.hotel_id || booking.hotel_id || '').trim()
    const ses = String(req.body?.ses || booking.ses || '').trim()
    const lang = String(booking.lang || 'pl').trim() || 'pl'
    const source = String(booking.source || 'nav').trim() || 'nav'
    const viewMode = String(booking.view_mode || 'LIST').trim() || 'LIST'

    if (!hotelId) return res.status(400).json({ success: false, error: `hotel_id missing in atlas ${atlasId}` })
    if (!ses) return res.status(400).json({ success: false, error: `ses missing in atlas ${atlasId}` })

    // Empty room_id → hotel-level calendar so the grid shows all rooms.
    const calendarUrl = platform.buildCalendarUrl({
      hotelId,
      roomId: '',
      lang,
      ses,
      source,
      viewMode,
      from: checkIn,
      until: dateMinusDays(checkOut, 1),
    })

    const action = { type: platform.actions.list, platform: platform.name, calendar_url: calendarUrl, hotel_id: hotelId }
    const result = await executeActionAndWait({ instanceId, action, timeoutMs })

    // Unwrap the extension's ActionResult so the UI gets {rooms, dates, ...} directly.
    const payload = result?.result?.data || null
    return res.json({ success: true, data: payload, meta: { platform: platform.name, atlas_id: atlasId, calendar_url: calendarUrl } })
  } catch (error) {
    return sendActionError(res, error)
  }
}

app.post(`${API_PREFIX}/platforms/:platform/calendar`, (req, res) => handleCalendar(req.params.platform, req, res))

// Static management UI (served at /). Registered last so it never shadows /api.
app.use(express.static(PUBLIC_DIR))

app.use((req, res) => {
  if (req.path === '/' || !req.path.startsWith('/api')) {
    return res.status(404).sendFile(resolve(PUBLIC_DIR, 'index.html'), (err) => {
      if (err) res.status(404).json({ success: false, error: 'Not Found', path: req.path })
    })
  }
  res.status(404).json({ success: false, error: 'Not Found', path: req.path })
})

app.use((err, _req, res, _next) => {
  console.error('[booking-manager] unhandled error', err)
  res.status(500).json({ success: false, error: err?.message || 'Internal error' })
})

const server = http.createServer(app)
const wss = new WebSocketServer({ noServer: true })

server.on('upgrade', (req, socket, head) => {
  let pathname
  try {
    pathname = new URL(req.url, `http://${req.headers.host}`).pathname
  } catch {
    socket.destroy()
    return
  }

  if (pathname !== WS_PATH) {
    socket.destroy()
    return
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req)
  })
})

wss.on('connection', (ws, req) => {
  let parsedUrl
  try {
    parsedUrl = new URL(req.url, `http://${req.headers.host}`)
  } catch {
    ws.close(1008, 'Invalid URL')
    return
  }

  const clientId = String(parsedUrl.searchParams.get('clientId') || '').trim() || makeId('cli')
  const source = String(parsedUrl.searchParams.get('source') || '').trim()
  const token = String(parsedUrl.searchParams.get('token') || '').trim()
  const userAgent = String(req.headers['user-agent'] || '')
  const userId = token ? `unverified:${token.slice(0, 16)}` : null

  registerClient({ clientId, ws, source, userAgent, userId })
  console.log(`[ws] client connected: ${clientId} source=${source || '(none)'}`)

  sendJson(ws, { type: 'hello_ack', client_id: clientId, server_time: nowIso() })

  ws.on('message', (raw) => {
    touchClient(clientId)

    let message
    try {
      message = JSON.parse(String(raw))
    } catch {
      return
    }

    if (message?.type === 'hello' || message?.type === 'pong') {
      return
    }

    if (message?.type === 'action_result') {
      const requestId = String(message.request_id || '').trim()
      if (!requestId) return

      const pending = popPendingRequest(requestId)
      if (!pending) return

      try {
        clearTimeout(pending.timer)
        pending.resolve(message)
      } catch (error) {
        console.warn('[ws] failed to resolve pending request', error)
      }
    }
  })

  ws.on('close', () => {
    console.log(`[ws] client disconnected: ${clientId}`)

    const rejected = cleanupPendingForClient(clientId)
    for (const entry of rejected) {
      try {
        clearTimeout(entry.timer)
        entry.reject(new Error('Client disconnected before responding'))
      } catch {
        // no-op
      }
    }

    clearInterval(pingInterval)
    removeClient(clientId)
  })

  const pingInterval = setInterval(() => {
    if (ws.readyState === 1) {
      sendJson(ws, { type: 'ping', ts: Date.now() })
    }
  }, 25000)
})

server.listen(PORT, () => {
  console.log('')
  console.log('  Booking Manager API')
  console.log('  ───────────────────')
  console.log(`  REST API:  http://localhost:${PORT}${API_PREFIX}`)
  console.log(`  WebSocket: ws://localhost:${PORT}${WS_PATH}`)
  console.log(`  Health:    http://localhost:${PORT}${API_PREFIX}/health`)
  console.log('')
})

async function executeActionAndWait({ instanceId, action, timeoutMs }) {
  const trimmedInstanceId = String(instanceId || '').trim()
  const client = trimmedInstanceId ? pickClientByInstanceId(trimmedInstanceId) : pickRandomClient()

  if (!client) {
    const reason = trimmedInstanceId
      ? 'No connected extension client for this instance_id'
      : 'No connected extension clients available'
    throw { status: 404, message: reason }
  }

  const requestId = makeId('req')
  const actionEnvelope = buildActionEnvelope(action, timeoutMs)

  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      popPendingRequest(requestId)
      reject({ status: 504, message: `Action timeout after ${timeoutMs} ms` })
    }, timeoutMs)

    createPendingRequest(requestId, {
      clientId: client.clientId,
      resolve,
      reject,
      timer,
    })

    const ok = sendJson(client.ws, {
      type: 'execute_action',
      request_id: requestId,
      action: actionEnvelope,
    })

    if (!ok) {
      clearTimeout(timer)
      popPendingRequest(requestId)
      reject({ status: 503, message: 'Failed to send action to extension client' })
    }
  })
}

function sendJson(ws, payload) {
  if (!ws || ws.readyState !== 1) return false
  try {
    ws.send(JSON.stringify(payload))
    return true
  } catch {
    return false
  }
}

function sendActionError(res, error) {
  const status = Number(error?.status || 500)
  const message = String(error?.message || 'Internal server error')
  return res.status(status).json({ success: false, error: message })
}

function normalizeIncomingAction(action) {
  if (!action || typeof action !== 'object') return action
  return { ...action }
}
