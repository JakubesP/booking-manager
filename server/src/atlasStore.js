import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ATLAS_FILE = resolve(__dirname, '../data/atlas.json')

function ensureStoreFile() {
  const dir = dirname(ATLAS_FILE)
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }

  if (!existsSync(ATLAS_FILE)) {
    writeFileSync(
      ATLAS_FILE,
      JSON.stringify(
        {
          atlases: {},
          updated_at: new Date().toISOString(),
        },
        null,
        2,
      ),
      'utf8',
    )
  }
}

function readStore() {
  ensureStoreFile()
  try {
    const raw = readFileSync(ATLAS_FILE, 'utf8')
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') {
      return { atlases: {}, updated_at: new Date().toISOString() }
    }
    if (!parsed.atlases || typeof parsed.atlases !== 'object') {
      parsed.atlases = {}
    }
    return parsed
  } catch {
    return { atlases: {}, updated_at: new Date().toISOString() }
  }
}

function writeStore(next) {
  ensureStoreFile()
  const payload = {
    ...next,
    updated_at: new Date().toISOString(),
  }
  writeFileSync(ATLAS_FILE, JSON.stringify(payload, null, 2), 'utf8')
}

export function listAtlasEntries() {
  const db = readStore()
  return db.atlases
}

export function getAtlasEntry(atlasId) {
  const db = readStore()
  const key = String(atlasId || '').trim()
  if (!key) return null
  return db.atlases[key] || null
}

export function upsertAtlasEntry(atlasId, entry) {
  const key = String(atlasId || '').trim()
  if (!key) {
    throw new Error('atlas_id is required')
  }

  const db = readStore()
  const existing = db.atlases[key] || {}
  db.atlases[key] = {
    ...existing,
    ...entry,
    atlas_id: key,
    updated_at: new Date().toISOString(),
  }
  writeStore(db)
  return db.atlases[key]
}
