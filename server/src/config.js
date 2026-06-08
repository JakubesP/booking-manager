import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

function loadEnvFile(path) {
  let content
  try {
    content = readFileSync(path, 'utf8')
  } catch {
    return
  }

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue

    const eqIdx = line.indexOf('=')
    if (eqIdx === -1) continue

    const key = line.slice(0, eqIdx).trim()
    if (!key || key in process.env) continue

    let value = line.slice(eqIdx + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }

    process.env[key] = value
  }
}

const __dirname = dirname(fileURLToPath(import.meta.url))
loadEnvFile(resolve(__dirname, '../../.env'))

export const PORT = Number(process.env.PORT || 8787)
export const WS_PATH = process.env.WS_PATH || '/ws'
export const API_PREFIX = '/api'

export const DEFAULT_ACTION_TIMEOUT_MS = Number(process.env.ACTION_TIMEOUT_MS || 120000)
export const MAX_ACTION_TIMEOUT_MS = Number(process.env.MAX_ACTION_TIMEOUT_MS || 900000)

export const API_KEY = String(process.env.API_KEY || '').trim()

export const SERVICE_NAME = 'booking-manager-api'
export const SERVICE_VERSION = '0.1.0'

export function listMissingEnv() {
  return []
}
