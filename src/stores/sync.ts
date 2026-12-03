import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { AppSavePayload, GistManifest, ProfileMeta } from '@/types/app'

interface GistFileEntry {
  filename?: string
  content?: string
  truncated?: boolean
  raw_url?: string
}

interface TokenBundle {
  access_token: string
  refresh_token?: string
  expires_in?: number
}

export interface CloudWorkspaceResult {
  manifest: GistManifest | null
  saves: Record<string, AppSavePayload>
  legacyPayload: AppSavePayload | null
  corruptedProfileIds?: string[]
}

export type OAuthCallbackResult =
  | { status: 'none' }
  | { status: 'cancelled' }
  | { status: 'authorized'; token: string; refreshToken?: string; expiresIn?: number }
  | { status: 'error'; message: string }

type RefreshResult =
  { status: 'ok'; token: string } | { status: 'revoked' } | { status: 'transient'; message: string }

export const useSyncStore = defineStore('sync', () => {
  // --- Configuration ---
  const APP_CLIENT_ID = 'Iv23likoa1dq7SF8pdRm'
  const WORKER_URL = '/a/token'
  const MANIFEST_FILENAME = 'mudae_ranker_manifest.json'
  const LEGACY_GIST_FILENAME = 'mudae_ranker_sync.json'
  const OAUTH_STATE_KEY = 'gh_oauth_state'
  const REFRESH_BUFFER_MS = 60_000

  // --- State ---
  const githubToken = ref(localStorage.getItem('gh_sync_token') || '')
  const refreshToken = ref(localStorage.getItem('gh_sync_refresh_token') || '')
  const tokenExpiresAt = ref(Number(localStorage.getItem('gh_sync_expires_at') || '0'))
  const gistId = ref(localStorage.getItem('gh_sync_gist_id') || '')
  const deviceId = ref(getOrCreateDeviceId())

  const isSyncing = ref(false)
  const syncError = ref<string | null>(null)
  const lastSyncedHashes = ref<Record<string, string>>({})
  const remoteFilenames = ref<Set<string>>(new Set())
  const hasLoadedRemoteFiles = ref(false)

  // Holds newly exchanged refresh metadata until `setCredentials` commits the session
  let pendingTokenMeta: { token: string; refreshToken?: string; expiresIn?: number } | null = null
  let inflightRefresh: Promise<RefreshResult> | null = null
  let pushQueue: Promise<unknown> = Promise.resolve()
  let activeSyncCount = 0

  function beginSync() {
    activeSyncCount++
    isSyncing.value = true
  }

  function endSync() {
    activeSyncCount = Math.max(0, activeSyncCount - 1)
    isSyncing.value = activeSyncCount > 0
  }

  // --- Helpers ---
  function getOrCreateDeviceId(): string {
    let id = localStorage.getItem('mudr_device_id')
    if (!id) {
      id = 'device_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now()
      localStorage.setItem('mudr_device_id', id)
    }
    return id
  }

  function generateOAuthState(): string {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  }

  function getProfileFilename(profileId: string): string {
    return `profile_${profileId}.json`
  }

  function applyTokenBundle(bundle: TokenBundle) {
    githubToken.value = bundle.access_token
    localStorage.setItem('gh_sync_token', bundle.access_token)

    if (bundle.refresh_token) {
      refreshToken.value = bundle.refresh_token
      localStorage.setItem('gh_sync_refresh_token', bundle.refresh_token)
    }

    if (typeof bundle.expires_in === 'number' && bundle.expires_in > 0) {
      const expiresAt = Date.now() + bundle.expires_in * 1000
      tokenExpiresAt.value = expiresAt
      localStorage.setItem('gh_sync_expires_at', String(expiresAt))
    } else {
      tokenExpiresAt.value = 0
      localStorage.removeItem('gh_sync_expires_at')
    }
  }

  function clearGistReference() {
    gistId.value = ''
    lastSyncedHashes.value = {}
    remoteFilenames.value = new Set()
    hasLoadedRemoteFiles.value = false
    localStorage.removeItem('gh_sync_gist_id')
  }

  function assertGitHubOk(
    response: Response,
    context: 'lookup' | 'create' | 'pull' | 'push',
  ): void {
    if (response.ok) return

    if (response.status === 401) {
      clearCredentials()
      throw new Error('GitHub authorization expired or was revoked. Please reconnect GitHub.')
    }

    if (response.status === 404 && (context === 'pull' || context === 'push')) {
      clearGistReference()
      throw new Error('Sync Gist was deleted on GitHub. Sync again to create a fresh backup.')
    }

    const remaining = response.headers.get('x-ratelimit-remaining')
    if (response.status === 429 || (response.status === 403 && remaining === '0')) {
      throw new Error('GitHub API rate limit reached. Please wait a minute and try again.')
    }

    throw new Error(`GitHub ${context} error (${response.status}).`)
  }

  /**
   * Rotates an expired access token via the backend worker using the stored refresh token.
   * Serialized via `inflightRefresh` so concurrent requests share a single rotation.
   */
  async function refreshAccessToken(): Promise<RefreshResult> {
    if (!refreshToken.value) return { status: 'revoked' }
    if (inflightRefresh) return inflightRefresh

    inflightRefresh = (async (): Promise<RefreshResult> => {
      try {
        const response = await fetch(WORKER_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            grant_type: 'refresh_token',
            refresh_token: refreshToken.value,
          }),
        })

        const raw = await response.text()
        let data: (Partial<TokenBundle> & { error?: string }) | null = null
        if (raw) {
          try {
            data = JSON.parse(raw)
          } catch {
            return {
              status: 'transient',
              message: `Auth refresh returned invalid response (${response.status}).`,
            }
          }
        }

        if (response.ok && data && data.access_token) {
          applyTokenBundle({
            access_token: data.access_token,
            refresh_token: data.refresh_token,
            expires_in: data.expires_in,
          })
          return { status: 'ok', token: data.access_token }
        }

        // Only wipe credentials on definitive auth/token rejection, not transient 5xx outages
        if (response.status === 401 || response.status === 422) {
          clearCredentials()
          return { status: 'revoked' }
        }

        return {
          status: 'transient',
          message: `Temporary auth refresh error (${response.status}). Will retry later.`,
        }
      } catch {
        return {
          status: 'transient',
          message: 'Network error during auth refresh. Keeping your session.',
        }
      } finally {
        inflightRefresh = null
      }
    })()

    return inflightRefresh
  }

  /**
   * Returns a usable access token, refreshing proactively if near or past expiry.
   */
  async function getValidAccessToken(): Promise<string> {
    if (!githubToken.value) return ''

    const needsRefresh =
      tokenExpiresAt.value > 0 && Date.now() >= tokenExpiresAt.value - REFRESH_BUFFER_MS

    if (needsRefresh && refreshToken.value) {
      const res = await refreshAccessToken()
      if (res.status === 'ok') return res.token
      if (res.status === 'transient') throw new Error(res.message)
      return ''
    }

    return githubToken.value
  }

  /**
   * Sends an authenticated GitHub API request with proactive refresh and one 401 retry.
   */
  async function fetchGitHubWithAuth(url: string, init: RequestInit = {}): Promise<Response> {
    const token = await getValidAccessToken()
    if (!token) {
      clearCredentials()
      throw new Error('GitHub authorization expired or was revoked. Please reconnect GitHub.')
    }

    const buildHeaders = (bearer: string): Headers => {
      const headers = new Headers(init.headers)
      headers.set('Authorization', `Bearer ${bearer}`)
      headers.set('Accept', 'application/vnd.github.v3+json')
      return headers
    }

    let response = await fetch(url, { ...init, headers: buildHeaders(token) })

    if (response.status === 401 && refreshToken.value) {
      const res = await refreshAccessToken()
      if (res.status === 'ok') {
        response = await fetch(url, { ...init, headers: buildHeaders(res.token) })
      } else if (res.status === 'transient') {
        throw new Error(res.message)
      } else {
        throw new Error('GitHub authorization expired or was revoked. Please reconnect GitHub.')
      }
    }

    return response
  }

  /**
   * Redirects the user to GitHub for OAuth consent with CSRF state protection.
   */
  function redirectToGitHub() {
    const state = generateOAuthState()
    sessionStorage.setItem(OAUTH_STATE_KEY, state)
    const redirectUri = window.location.origin + window.location.pathname
    const params = new URLSearchParams({
      client_id: APP_CLIENT_ID,
      state,
      redirect_uri: redirectUri,
    })
    window.location.href = `https://github.com/login/oauth/authorize?${params.toString()}`
  }

  /**
   * Checks the current URL for OAuth callback parameters, cleans the URL bar immediately,
   * validates CSRF state, and exchanges the code if present.
   */
  async function consumeOAuthCallback(): Promise<OAuthCallbackResult> {
    const url = new URL(window.location.href)
    const code = url.searchParams.get('code')
    const error = url.searchParams.get('error')
    const returnedState = url.searchParams.get('state')

    if (!code && !error) {
      return { status: 'none' }
    }

    // Strip OAuth params immediately so reloads/back-navigation never replay the code
    url.searchParams.delete('code')
    url.searchParams.delete('state')
    url.searchParams.delete('error')
    url.searchParams.delete('error_description')
    url.searchParams.delete('error_uri')
    url.searchParams.delete('iss')
    window.history.replaceState({}, document.title, url.pathname + url.search + url.hash)

    const expectedState = sessionStorage.getItem(OAUTH_STATE_KEY)
    sessionStorage.removeItem(OAUTH_STATE_KEY)

    if (error === 'access_denied') {
      return { status: 'cancelled' }
    }

    if (error) {
      return { status: 'error', message: 'GitHub authorization failed. Please try again.' }
    }

    if (!expectedState || returnedState !== expectedState) {
      return {
        status: 'error',
        message: 'Login session check failed (mismatched state). Please sign in again.',
      }
    }

    try {
      const token = await exchangeAuthCodeForToken(code!)
      return {
        status: 'authorized',
        token,
        refreshToken: pendingTokenMeta?.refreshToken,
        expiresIn: pendingTokenMeta?.expiresIn,
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Token retrieval failed.'
      return { status: 'error', message }
    }
  }

  /**
   * Exchanges the URL auth code for an access token (and optional refresh metadata)
   * via the backend worker.
   */
  async function exchangeAuthCodeForToken(authCode: string): Promise<string> {
    const response = await fetch(WORKER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: authCode }),
    })

    const raw = await response.text()
    let data: (Partial<TokenBundle> & { error?: string; error_description?: string }) | null = null
    if (raw) {
      try {
        data = JSON.parse(raw)
      } catch {
        throw new Error(`Token retrieval failed (${response.status}).`)
      }
    }

    if (response.ok && data && data.access_token) {
      pendingTokenMeta = {
        token: data.access_token,
        refreshToken: data.refresh_token,
        expiresIn: typeof data.expires_in === 'number' ? data.expires_in : undefined,
      }
      return data.access_token
    }
    throw new Error(
      data?.error_description || data?.error || `Token retrieval failed (${response.status}).`,
    )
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
    assertGitHubOk(getResponse, 'lookup')
    const gists = await getResponse.json()

    const existingGist = Array.isArray(gists)
      ? gists.find((g) => g.files && (g.files[MANIFEST_FILENAME] || g.files[LEGACY_GIST_FILENAME]))
      : null

    if (existingGist) {
      remoteFilenames.value = new Set(Object.keys(existingGist.files || {}))
      hasLoadedRemoteFiles.value = true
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

    assertGitHubOk(createResponse, 'create')

    const createData = await createResponse.json()
    remoteFilenames.value = new Set(Object.keys(createData.files || initialFiles))
    hasLoadedRemoteFiles.value = true

    Object.entries(initialFiles).forEach(([fname, fobj]) => {
      lastSyncedHashes.value[fname] = fobj.content
    })
    return { id: createData.id, isNew: true }
  }

  function setCredentials(
    token: string,
    id: string,
    explicitRefreshToken?: string,
    explicitExpiresIn?: number,
  ) {
    const matchedPending = pendingTokenMeta?.token === token ? pendingTokenMeta : null
    pendingTokenMeta = null

    applyTokenBundle({
      access_token: token,
      refresh_token: explicitRefreshToken ?? matchedPending?.refreshToken,
      expires_in: explicitExpiresIn ?? matchedPending?.expiresIn,
    })

    gistId.value = id
    localStorage.setItem('gh_sync_gist_id', id)
  }

  function clearCredentials() {
    githubToken.value = ''
    refreshToken.value = ''
    tokenExpiresAt.value = 0
    pendingTokenMeta = null
    localStorage.removeItem('gh_sync_token')
    localStorage.removeItem('gh_sync_refresh_token')
    localStorage.removeItem('gh_sync_expires_at')
    clearGistReference()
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
   * Lightweight check to populate `remoteFilenames` if push deletes are requested
   * before `pullWorkspaceFromGist` has run in this browser session.
   */
  async function ensureRemoteFilenamesLoaded(): Promise<void> {
    if (hasLoadedRemoteFiles.value || !githubToken.value || !gistId.value) return

    const response = await fetchGitHubWithAuth(`https://api.github.com/gists/${gistId.value}`)
    assertGitHubOk(response, 'pull')
    const data = await response.json()
    remoteFilenames.value = new Set(Object.keys(data.files || {}))
    hasLoadedRemoteFiles.value = true
  }

  /**
   * Pulls the entire multi-file Gist workspace (or legacy v1 payload if unmigrated).
   */
  async function pullWorkspaceFromGist(): Promise<CloudWorkspaceResult | null> {
    if (!githubToken.value || !gistId.value) return null

    beginSync()
    syncError.value = null
    const cacheBuster = Date.now()

    try {
      const response = await fetchGitHubWithAuth(
        `https://api.github.com/gists/${gistId.value}?t=${cacheBuster}`,
      )

      assertGitHubOk(response, 'pull')

      const data = await response.json()
      const files: Record<string, GistFileEntry> = data.files || {}
      remoteFilenames.value = new Set(Object.keys(files))
      hasLoadedRemoteFiles.value = true

      // Case 1: Multi-file v2 Gist
      const manifestFile = files[MANIFEST_FILENAME]
      if (manifestFile) {
        const manifestRaw = await readGistFileContent(manifestFile)
        const manifest = JSON.parse(manifestRaw) as GistManifest
        lastSyncedHashes.value[MANIFEST_FILENAME] = manifestRaw

        const saves: Record<string, AppSavePayload> = {}
        const corruptedProfileIds: string[] = []

        for (const [id, meta] of Object.entries(manifest.profiles || {})) {
          if (meta.deletedAt) continue
          const pFilename = getProfileFilename(id)
          const pFile = files[pFilename]
          if (pFile) {
            try {
              const pRaw = await readGistFileContent(pFile)
              saves[id] = JSON.parse(pRaw) as AppSavePayload
              lastSyncedHashes.value[pFilename] = pRaw
            } catch (parseErr) {
              console.error(`Skipping corrupted Gist profile ${pFilename}:`, parseErr)
              corruptedProfileIds.push(id)
            }
          } else {
            console.error(`Missing Gist profile file ${pFilename} referenced in manifest.`)
            corruptedProfileIds.push(id)
          }
        }

        return { manifest, saves, legacyPayload: null, corruptedProfileIds }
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
      endSync()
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
  function pushFilesToGist(
    allProfiles: ProfileMeta[],
    activeProfileId: string,
    dirtySaves: Record<string, AppSavePayload>,
    deletedProfileIds: string[] = [],
    removeLegacyFile = false,
  ): Promise<boolean> {
    if (!githubToken.value || !gistId.value) return Promise.resolve(false)

    // Snapshot inputs at call time so queued writes stay deterministic in FIFO order
    const profilesSnapshot: ProfileMeta[] = JSON.parse(JSON.stringify(allProfiles))
    const dirtySnapshot: Record<string, AppSavePayload> = JSON.parse(JSON.stringify(dirtySaves))
    const deletedSnapshot = [...deletedProfileIds]

    const run = async (): Promise<boolean> => {
      if (!githubToken.value || !gistId.value) return false

      beginSync()
      syncError.value = null

      try {
        if ((deletedSnapshot.length > 0 || removeLegacyFile) && !hasLoadedRemoteFiles.value) {
          await ensureRemoteFilenamesLoaded()
        }

        const filesPayload: Record<string, { content: string } | null> = {}
        let hasChanges = false

        for (const [profileId, payload] of Object.entries(dirtySnapshot)) {
          const fname = getProfileFilename(profileId)
          const content = JSON.stringify(payload)
          if (lastSyncedHashes.value[fname] !== content) {
            filesPayload[fname] = { content }
            hasChanges = true
          }
        }

        for (const deletedId of deletedSnapshot) {
          const fname = getProfileFilename(deletedId)
          delete lastSyncedHashes.value[fname]
          if (remoteFilenames.value.has(fname)) {
            filesPayload[fname] = null
            hasChanges = true
          }
        }

        if (removeLegacyFile && remoteFilenames.value.has(LEGACY_GIST_FILENAME)) {
          filesPayload[LEGACY_GIST_FILENAME] = null
          hasChanges = true
        }

        const manifest = buildManifestObject(profilesSnapshot, activeProfileId)
        const manifestContent = JSON.stringify(manifest, null, 2)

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

        const response = await fetchGitHubWithAuth(`https://api.github.com/gists/${gistId.value}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ files: filesPayload }),
        })

        assertGitHubOk(response, 'push')

        Object.entries(filesPayload).forEach(([fname, val]) => {
          if (val === null) {
            remoteFilenames.value.delete(fname)
          } else if (typeof val.content === 'string') {
            lastSyncedHashes.value[fname] = val.content
            remoteFilenames.value.add(fname)
          }
        })
        return true
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error)
        console.error('Gist Push Error:', msg)
        syncError.value = msg
        return false
      } finally {
        endSync()
      }
    }

    const next = pushQueue.then(run, run)
    pushQueue = next.catch(() => {})
    return next
  }

  function invalidateSyncCache() {
    lastSyncedHashes.value = {}
    remoteFilenames.value = new Set()
    hasLoadedRemoteFiles.value = false
  }

  return {
    githubToken,
    refreshToken,
    tokenExpiresAt,
    gistId,
    deviceId,
    isSyncing,
    syncError,
    redirectToGitHub,
    consumeOAuthCallback,
    findOrCreateSyncGist,
    setCredentials,
    clearCredentials,
    pullWorkspaceFromGist,
    buildInitialGistFiles,
    pushFilesToGist,
    invalidateSyncCache,
  }
})
