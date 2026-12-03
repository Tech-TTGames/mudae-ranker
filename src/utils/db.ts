import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { AppSavePayload, ProfileMeta, WorkspaceBackupPayload } from '@/types/app'

interface MudaeRankerDB extends DBSchema {
  profiles: {
    key: string
    value: ProfileMeta
  }
  saves: {
    key: string
    value: AppSavePayload
  }
}

const DB_NAME = 'mudae-ranker-db'
const DB_VERSION = 1
const LEGACY_STORAGE_KEY = 'mudaeRankerCache'
export const ACTIVE_PROFILE_STORAGE_KEY = 'mudr_active_profile_id'

let dbPromise: Promise<IDBPDatabase<MudaeRankerDB>> | null = null

export function getDB(): Promise<IDBPDatabase<MudaeRankerDB>> {
  if (!dbPromise) {
    dbPromise = openDB<MudaeRankerDB>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('profiles')) {
          db.createObjectStore('profiles', { keyPath: 'id' })
        }
        if (!db.objectStoreNames.contains('saves')) {
          db.createObjectStore('saves')
        }
      },
    })
  }
  return dbPromise
}

export function extractPreviewImages(payload?: AppSavePayload | null): string[] {
  if (!payload?.characters?.length) return []
  return payload.characters
    .filter((c) => c.imageUrl && c.imageUrl.trim() !== '')
    .slice(0, 3)
    .map((c) => c.imageUrl)
}

/**
 * Seamlessly migrates legacy single-slot localStorage cache into IndexedDB on the first boot,
 * or initializes a clean "Main Roster" profile if starting fresh.
 */
export async function ensureInitialDatabase(deviceId: string): Promise<{
  profiles: ProfileMeta[]
  activeProfileId: string
}> {
  const db = await getDB()
  let existingProfiles = await db.getAll('profiles')

  if (existingProfiles.length === 0) {
    const now = Date.now()
    const defaultId = crypto.randomUUID()
    let migratedPayload: AppSavePayload | null = null

    const rawLegacy = localStorage.getItem(LEGACY_STORAGE_KEY)
    if (rawLegacy) {
      try {
        migratedPayload = JSON.parse(rawLegacy) as AppSavePayload
      } catch (e) {
        console.error('[DB] Failed to parse legacy localStorage cache:', e)
      }
    }

    const initialPayload: AppSavePayload = migratedPayload ?? {
      appState: { rankingInProgress: false, activeMode: 0 },
      characters: [],
      tierConfig: [
        { label: '❤️', size: 15 },
        { label: '⭐', size: 30 },
        { label: '🔼', size: 50 },
        { label: '', size: -1 },
      ],
      metadata: {
        timestamp: now,
        deviceId,
      },
    }

    const initialMeta: ProfileMeta = {
      id: defaultId,
      name: 'Main Roster',
      characterCount: initialPayload.characters?.length || 0,
      previewImages: extractPreviewImages(initialPayload),
      createdAt: initialPayload.metadata?.timestamp || now,
      updatedAt: initialPayload.metadata?.timestamp || now,
    }

    const tx = db.transaction(['profiles', 'saves'], 'readwrite')
    await tx.objectStore('profiles').put(initialMeta)
    await tx.objectStore('saves').put(initialPayload, defaultId)
    await tx.done

    // Clean up legacy localStorage bloat once safely persisted in IndexedDB
    if (rawLegacy) {
      localStorage.removeItem(LEGACY_STORAGE_KEY)
    }

    localStorage.setItem(ACTIVE_PROFILE_STORAGE_KEY, defaultId)
    existingProfiles = [initialMeta]
  }

  const liveProfiles = existingProfiles
    .filter((p) => !p.deletedAt)
    .sort((a, b) => b.updatedAt - a.updatedAt)

  // Failsafe if all records were tombstones
  if (liveProfiles.length === 0) {
    const fallbackId = crypto.randomUUID()
    const now = Date.now()
    const meta: ProfileMeta = {
      id: fallbackId,
      name: 'Main Roster',
      characterCount: 0,
      previewImages: [],
      createdAt: now,
      updatedAt: now,
    }
    const emptySave: AppSavePayload = {
      appState: { rankingInProgress: false, activeMode: 0 },
      characters: [],
      tierConfig: [
        { label: '❤️', size: 15 },
        { label: '⭐', size: 30 },
        { label: '🔼', size: 50 },
        { label: '', size: -1 },
      ],
      metadata: { timestamp: now, deviceId },
    }
    await saveProfileRecord(meta, emptySave)
    localStorage.setItem(ACTIVE_PROFILE_STORAGE_KEY, fallbackId)
    return { profiles: [meta], activeProfileId: fallbackId }
  }

  const storedActiveId = localStorage.getItem(ACTIVE_PROFILE_STORAGE_KEY)
  const validActive = liveProfiles.find((p) => p.id === storedActiveId)
  const activeProfileId = validActive ? validActive.id : liveProfiles[0]!.id
  localStorage.setItem(ACTIVE_PROFILE_STORAGE_KEY, activeProfileId)

  return { profiles: existingProfiles, activeProfileId }
}

export async function getAllProfileMetas(): Promise<ProfileMeta[]> {
  const db = await getDB()
  return db.getAll('profiles')
}

export async function getProfileSave(profileId: string): Promise<AppSavePayload | undefined> {
  const db = await getDB()
  return db.get('saves', profileId)
}

export async function saveProfileRecord(
  meta: ProfileMeta,
  payload?: AppSavePayload,
): Promise<void> {
  const db = await getDB()
  const tx = db.transaction(['profiles', 'saves'], 'readwrite')
  const plainMeta: ProfileMeta = JSON.parse(JSON.stringify(meta))
  await tx.objectStore('profiles').put(plainMeta)
  if (payload) {
    const plainPayload: AppSavePayload = JSON.parse(JSON.stringify(payload))
    await tx.objectStore('saves').put(plainPayload, meta.id)
  }
  await tx.done
}

export async function tombstoneProfileRecord(profileId: string): Promise<ProfileMeta | null> {
  const db = await getDB()
  const existing = await db.get('profiles', profileId)
  if (!existing) return null

  const now = Date.now()
  const tombstoned: ProfileMeta = {
    ...existing,
    characterCount: 0,
    previewImages: [],
    updatedAt: now,
    deletedAt: now,
  }

  const tx = db.transaction(['profiles', 'saves'], 'readwrite')
  await tx.objectStore('profiles').put(tombstoned)
  await tx.objectStore('saves').delete(profileId)
  await tx.done

  return tombstoned
}

export async function hardDeleteProfileRecord(profileId: string): Promise<void> {
  const db = await getDB()
  const tx = db.transaction(['profiles', 'saves'], 'readwrite')
  await tx.objectStore('profiles').delete(profileId)
  await tx.objectStore('saves').delete(profileId)
  await tx.done
}

export async function buildWorkspaceBackup(
  deviceId: string,
  activeProfileId: string,
): Promise<WorkspaceBackupPayload> {
  const db = await getDB()
  const allMetas = (await db.getAll('profiles')).filter((p) => !p.deletedAt)
  const saves: Record<string, AppSavePayload> = {}

  for (const meta of allMetas) {
    const save = await db.get('saves', meta.id)
    if (save) {
      saves[meta.id] = save
    }
  }

  return {
    type: 'mudae-ranker-workspace',
    version: 2,
    exportedAt: Date.now(),
    deviceId,
    activeProfileId,
    profiles: allMetas,
    saves,
  }
}

export async function restoreWorkspaceBackup(backup: WorkspaceBackupPayload): Promise<void> {
  if (
    !backup ||
    !Array.isArray(backup.profiles) ||
    typeof backup.saves !== 'object' ||
    backup.saves === null ||
    Array.isArray(backup.saves)
  ) {
    throw new Error('Invalid workspace backup format.')
  }

  // Stage & validate all records before touching IndexedDB
  const stagedEntries: Array<{ meta: ProfileMeta; save?: AppSavePayload }> = []
  for (const meta of backup.profiles) {
    if (!meta || typeof meta.id !== 'string' || !meta.id.trim()) {
      throw new Error('Workspace backup contains a profile with a missing ID.')
    }
    if (meta.deletedAt) continue

    const rawSave = backup.saves[meta.id]
    if (
      rawSave !== undefined &&
      (typeof rawSave !== 'object' || rawSave === null || !Array.isArray(rawSave.characters))
    ) {
      throw new Error(`Malformed save payload for profile "${meta.name || meta.id}".`)
    }

    stagedEntries.push({
      meta: JSON.parse(JSON.stringify(meta)),
      save: rawSave ? JSON.parse(JSON.stringify(rawSave)) : undefined,
    })
  }

  const db = await getDB()
  const tx = db.transaction(['profiles', 'saves'], 'readwrite')
  try {
    await tx.objectStore('profiles').clear()
    await tx.objectStore('saves').clear()

    for (const { meta, save } of stagedEntries) {
      await tx.objectStore('profiles').put(meta)
      if (save) {
        await tx.objectStore('saves').put(save, meta.id)
      }
    }
    await tx.done
  } catch (err) {
    try {
      tx.abort()
    } catch {
      // Transaction may already be aborted
    }
    throw err
  }
}
