import { nowIso } from './utils.js'

const clientsById = new Map()
const pendingByRequestId = new Map()

export function registerClient({ clientId, ws, source, userAgent, userId }) {
  clientsById.set(clientId, {
    clientId,
    ws,
    source: source || '',
    userAgent: userAgent || '',
    userId: userId || null,
    connectedAt: nowIso(),
    lastSeenAt: nowIso(),
  })
}

export function touchClient(clientId) {
  const existing = clientsById.get(clientId)
  if (!existing) return
  existing.lastSeenAt = nowIso()
}

export function removeClient(clientId) {
  clientsById.delete(clientId)
}

export function listClients() {
  const rows = []
  clientsById.forEach((client, id) => {
    rows.push({
      instance_id: id,
      source: client.source,
      user_id: client.userId,
      connected_at: client.connectedAt,
      last_seen_at: client.lastSeenAt,
      connected: client.ws?.readyState === 1,
    })
  })
  rows.sort((a, b) => new Date(b.last_seen_at).getTime() - new Date(a.last_seen_at).getTime())
  return rows
}

export function pickClientByInstanceId(instanceId) {
  const client = clientsById.get(instanceId)
  if (!client) return null
  if (client.ws?.readyState !== 1) return null
  return client
}

export function pickRandomClient() {
  const candidates = []
  clientsById.forEach((client) => {
    if (client.ws?.readyState !== 1) return
    candidates.push(client)
  })
  if (candidates.length === 0) return null

  // Prefer our own extension when several extensions share this WS server
  // (e.g. another extension connected to the same localhost port).
  const preferred = candidates.filter((c) => String(c.source || '').includes('booking-manager'))
  const pool = preferred.length > 0 ? preferred : candidates
  const idx = Math.floor(Math.random() * pool.length)
  return pool[idx]
}

export function createPendingRequest(requestId, payload) {
  pendingByRequestId.set(requestId, payload)
}

export function popPendingRequest(requestId) {
  const value = pendingByRequestId.get(requestId)
  pendingByRequestId.delete(requestId)
  return value
}

export function cleanupPendingForClient(clientId) {
  const rejected = []
  pendingByRequestId.forEach((entry, key) => {
    if (entry.clientId === clientId) {
      pendingByRequestId.delete(key)
      rejected.push(entry)
    }
  })
  return rejected
}

export function pendingSize() {
  return pendingByRequestId.size
}
