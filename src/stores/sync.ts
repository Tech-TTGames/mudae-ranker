import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { AppSavePayload, GistManifest, ProfileMeta } from '@/types/app'

interface GistFileEntry {
  filename?: string
  content?: string
  truncated?: boolean
  raw_url?: string
}

export interface CloudWorkspaceResult {
  manifest: GistManifest | null
  saves: Record<string, AppSavePayload>
  legacyPayload: AppSavePayload | null
}

export const useSyncStore = defineStore('sync', () => {
  // --- Configuration ---
  const APP_CLIENT_ID = 'Iv23likoa1dq7SF8pdRm'
  const WORKER_URL = '/a/token'
  const MANIFEST_FILENAME = 'mudae_ranker_manifest.json'
  const LEGACY_GIST_FILENAME = 'mudae_ranker_sync.json'

  // --- State ---
  const githubToken = ref(localStorage.getItem('gh_sync_token') || '')
  const gistId = ref(localStorage.getItem('gh_sync_gist_id') || '')
  const deviceId = ref(getOrCreateDeviceId())

  const isSyncing = ref(false)
  const syncError = ref<string | null>(null)
  const lastSyncedHashes = ref<Record<string, string>>({})

  // --- Helpers ---
  function getOrCreateDeviceId(): string {
    let id = localStorage.getItem('mudr_device_id')
    if (!id) {
      id = 'device_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now()
      localStorage.setItem('mudr_device_id', id)
    }
    return id
  }

  function getProfileFilename(profileId: string): string {
    return `profile_${profileId}.json`
  }

  /**
   * Redirects the user to GitHub for OAuth consent.
   */
  function redirectToGitHub() {
    const redirectUri = window.location.origin + window.location.pathname
    window.location.href = `https://github.com/login/oauth/authorize?client_id=${APP_CLIENT_ID}&scope=gist&redirect_uri=${encodeURIComponent(redirectUri)}`
  }

  /**
   * Exchanges the URL auth code for an access token via the backend worker.
   */
  async function exchangeAuthCodeForToken(authCode: string): Promise<string> {
    const response = await fetch(WORKER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: authCode }),
    })

    const data = await response.json()

    if (data && data.access_token) {
      return data.access_token
    }
    throw new Error(data.error_description || 'Token retrieval failed.')
  }

  /**
   * Scans the user's Gists for either the v2 multi-file manifest or the v1 legacy sync file,
   * or creates a fresh multi-file Gist if neither exists.
   */
  async function findOrCreateSyncGist(
    token: string,
    initialFiles: Record<string, { content: string }>,
  ): Promise<{ id: string; isNew: boolean }> {
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github.v3+json',
    }

    // 1. Search for existing Gist
    const getResponse = await fetch('https://api.github.com/gists?per_page=100', { headers })
    if (!getResponse.ok) {
      throw new Error(`GitHub Gist Lookup Error: ${getResponse.status}`)
    }
    const gists = await getResponse.json()

    const existingGist = Array.isArray(gists)
      ? gists.find((g) => g.files && (g.files[MANIFEST_FILENAME] || g.files[LEGACY_GIST_FILENAME]))
      : null

    if (existingGist) {
      return { id: existingGist.id, isNew: false }
    }

    // 2. Create a new Gist if not found
    const createResponse = await fetch('https://api.github.com/gists', {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        description: 'Mudae Ranker Multi-Profile Sync Data',
        public: false,
        files: initialFiles,
      }),
    })

    if (!createResponse.ok) {
      throw new Error(`GitHub Gist Creation Error: ${createResponse.status}`)
    }

    const createData = await createResponse.json()
    Object.entries(initialFiles).forEach(([fname, fobj]) => {
      lastSyncedHashes.value[fname] = fobj.content
    })
    return { id: createData.id, isNew: true }
  }

  function setCredentials(token: string, id: string) {
    githubToken.value = token
    gistId.value = id
    localStorage.setItem('gh_sync_token', token)
    localStorage.setItem('gh_sync_gist_id', id)
  }

  function clearCredentials() {
    githubToken.value = ''
    gistId.value = ''
    lastSyncedHashes.value = {}
    localStorage.removeItem('gh_sync_token')
    localStorage.removeItem('gh_sync_gist_id')
  }

  // --- Actions: Data I/O ---
  async function readGistFileContent(file: GistFileEntry): Promise<string> {
    if (file.truncated && file.raw_url) {
      const rawRes = await fetch(file.raw_url)
      if (!rawRes.ok) throw new Error(`Failed to fetch truncated Gist file: ${rawRes.status}`)
      return await rawRes.text()
    }
    return file.content || ''
  }

  /**
   * Pulls the entire multi-file Gist workspace (or legacy v1 payload if unmigrated).
   */
  async function pullWorkspaceFromGist(): Promise<CloudWorkspaceResult | null> {
    if (!githubToken.value || !gistId.value) return null

    isSyncing.value = true
    syncError.value = null
    const cacheBuster = Date.now()

    try {
      const response = await fetch(
        `https://api.github.com/gists/${gistId.value}?t=${cacheBuster}`,
        {
          headers: {
            Authorization: `Bearer ${githubToken.value}`,
            Accept: 'application/vnd.github.v3+json',
          },
        },
      )

      if (!response.ok) throw new Error(`GitHub API Error: ${response.status}`)

      const data = await response.json()
      const files: Record<string, GistFileEntry> = data.files || {}

      // Case 1: Multi-file v2 Gist
      const manifestFile = files[MANIFEST_FILENAME]
      if (manifestFile) {
        const manifestRaw = await readGistFileContent(manifestFile)
        lastSyncedHashes.value[MANIFEST_FILENAME] = manifestRaw
        const manifest = JSON.parse(manifestRaw) as GistManifest
        const saves: Record<string, AppSavePayload> = {}

        for (const [id, meta] of Object.entries(manifest.profiles || {})) {
          if (meta.deletedAt) continue
          const pFilename = getProfileFilename(id)
          const pFile = files[pFilename]
          if (pFile) {
            const pRaw = await readGistFileContent(pFile)
            lastSyncedHashes.value[pFilename] = pRaw
            saves[id] = JSON.parse(pRaw) as AppSavePayload
          }
        }

        return { manifest, saves, legacyPayload: null }
      }

      // Case 2: Legacy single-file v1 Gist
      const legacyFile = files[LEGACY_GIST_FILENAME]
      if (legacyFile) {
        const legacyRaw = await readGistFileContent(legacyFile)
        const legacyPayload = JSON.parse(legacyRaw) as AppSavePayload
        return { manifest: null, saves: {}, legacyPayload }
      }

      return null
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error)
      console.error('Gist Pull Error:', msg)
      syncError.value = msg
      return null
    } finally {
      isSyncing.value = false
    }
  }

  function buildManifestObject(allProfiles: ProfileMeta[], activeProfileId: string): GistManifest {
    const profileMap: Record<string, ProfileMeta> = {}
    allProfiles.forEach((p) => {
      profileMap[p.id] = p
    })
    return {
      version: 2,
      updatedAt: Date.now(),
      deviceId: deviceId.value,
      activeProfileId,
      profiles: profileMap,
    }
  }

  function buildInitialGistFiles(
    allProfiles: ProfileMeta[],
    saves: Record<string, AppSavePayload>,
    activeProfileId: string,
  ): Record<string, { content: string }> {
    const manifest = buildManifestObject(allProfiles, activeProfileId)
    const files: Record<string, { content: string }> = {
      [MANIFEST_FILENAME]: { content: JSON.stringify(manifest, null, 2) },
    }
    for (const profile of allProfiles) {
      if (profile.deletedAt) continue
      const save = saves[profile.id]
      if (save) {
        files[getProfileFilename(profile.id)] = { content: JSON.stringify(save) }
      }
    }
    return files
  }

  /**
   * Partial PATCH: Pushes ONLY `manifest.json` + dirty/deleted `profile_<id>.json` files.
   * Untouched profiles in the Gist are left completely untouched on GitHub's servers.
   */
  async function pushFilesToGist(
    allProfiles: ProfileMeta[],
    activeProfileId: string,
    dirtySaves: Record<string, AppSavePayload>,
    deletedProfileIds: string[] = [],
    removeLegacyFile = false,
  ): Promise<boolean> {
    if (!githubToken.value || !gistId.value) return false

    const filesPayload: Record<string, { content: string } | null> = {}
    let hasChanges = false

    for (const [profileId, payload] of Object.entries(dirtySaves)) {
      const fname = getProfileFilename(profileId)
      const content = JSON.stringify(payload)
      if (lastSyncedHashes.value[fname] !== content) {
        filesPayload[fname] = { content }
        hasChanges = true
      }
    }

    for (const deletedId of deletedProfileIds) {
      const fname = getProfileFilename(deletedId)
      filesPayload[fname] = null
      delete lastSyncedHashes.value[fname]
      hasChanges = true
    }

    if (removeLegacyFile) {
      filesPayload[LEGACY_GIST_FILENAME] = null
      hasChanges = true
    }

    const manifest = buildManifestObject(allProfiles, activeProfileId)
    const manifestContent = JSON.stringify(manifest, null, 2)

    // Compare manifest ignoring volatile top-level updatedAt if no profile files changed
    if (!hasChanges && lastSyncedHashes.value[MANIFEST_FILENAME]) {
      try {
        const prev = JSON.parse(lastSyncedHashes.value[MANIFEST_FILENAME]) as GistManifest
        if (
          JSON.stringify(prev.profiles) === JSON.stringify(manifest.profiles) &&
          prev.activeProfileId === manifest.activeProfileId
        ) {
          return true
        }
      } catch {
        // Proceed with update
      }
    }

    filesPayload[MANIFEST_FILENAME] = { content: manifestContent }

    isSyncing.value = true
    syncError.value = null

    try {
      const response = await fetch(`https://api.github.com/gists/${gistId.value}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${githubToken.value}`,
          Accept: 'application/vnd.github.v3+json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ files: filesPayload }),
      })

      if (!response.ok) throw new Error(`GitHub API Error: ${response.status}`)

      Object.entries(filesPayload).forEach(([fname, val]) => {
        if (val && typeof val.content === 'string') {
          lastSyncedHashes.value[fname] = val.content
        }
      })
      return true
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error)
      console.error('Gist Push Error:', msg)
      syncError.value = msg
      return false
    } finally {
      isSyncing.value = false
    }
  }

  function invalidateSyncCache() {
    lastSyncedHashes.value = {}
  }

  return {
    githubToken,
    gistId,
    deviceId,
    isSyncing,
    syncError,
    redirectToGitHub,
    exchangeAuthCodeForToken,
    findOrCreateSyncGist,
    setCredentials,
    clearCredentials,
    pullWorkspaceFromGist,
    buildInitialGistFiles,
    pushFilesToGist,
    invalidateSyncCache,
  }
})
