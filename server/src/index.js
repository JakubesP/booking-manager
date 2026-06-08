import http from 'node:http'
import { URL } from 'node:url'
import express from 'express'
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
  buildBookingCalendarUrl,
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

const app = express()
app.use(cors())
app.use(express.json({ limit: '1mb' }))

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

app.post(`${API_PREFIX}/booking/availability`, async (req, res) => {
  try {
    const instanceId = String(req.body?.instance_id || '').trim()
    const atlasId = String(req.body?.atlas_id || '').trim()

    if (!atlasId) {
      return res.status(400).json({ success: false, error: 'atlas_id is required' })
    }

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

    const atlas = getAtlasEntry(atlasId)
    if (!atlas) {
      return res.status(404).json({ success: false, error: `atlas_id not found: ${atlasId}` })
    }

    const booking = atlas.booking && typeof atlas.booking === 'object' ? atlas.booking : {}
    const hotelId = String(req.body?.hotel_id || booking.hotel_id || '').trim()
    const roomId = String(req.body?.room_id || booking.room_id || '').trim()
    const ses = String(req.body?.ses || booking.ses || '').trim()
    const lang = String(req.body?.lang || booking.lang || 'pl').trim() || 'pl'
    const source = String(req.body?.source || booking.source || 'nav').trim() || 'nav'
    const viewMode = String(req.body?.view_mode || booking.view_mode || 'LIST').trim() || 'LIST'

    if (!hotelId) {
      return res.status(400).json({ success: false, error: `hotel_id missing in atlas ${atlasId}` })
    }
    if (!ses) {
      return res.status(400).json({
        success: false,
        error:
          `ses missing in atlas ${atlasId}. ` +
          'You can copy it from the "Strona główna" link in Booking Extranet.',
      })
    }

    const from = String(req.body?.from || checkIn).trim()
    const untilDefault = dateMinusDays(checkOut, 1)
    const until = String(req.body?.until || untilDefault).trim()

    if (!isIsoDate(from) || !isIsoDate(until)) {
      return res.status(400).json({ success: false, error: 'from and until must be YYYY-MM-DD' })
    }

    const calendarUrl = buildBookingCalendarUrl({
      hotelId,
      roomId,
      lang,
      ses,
      source,
      viewMode,
      from,
      until,
    })

    const action = {
      type: 'set_booking_availability',
      platform: 'booking',
      atlas_id: atlasId,
      calendar_url: calendarUrl,
      hotel_id: hotelId,
      room_id: roomId,
      check_in: checkIn,
      check_out: checkOut,
      available: req.body.available === true,
      dry_run: req.body?.dry_run === true,
    }

    const timeoutMs = clampTimeout(req.body?.timeout_ms, DEFAULT_ACTION_TIMEOUT_MS, MAX_ACTION_TIMEOUT_MS)
    const result = await executeActionAndWait({ instanceId, action, timeoutMs })

    return res.json({
      success: true,
      data: result,
      meta: {
        atlas_id: atlasId,
        calendar_url: calendarUrl,
      },
    })
  } catch (error) {
    return sendActionError(res, error)
  }
})

app.use((req, res) => {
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
