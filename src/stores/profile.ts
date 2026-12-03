import { defineStore } from 'pinia'
import { ref, computed, nextTick } from 'vue'
import { useCharacterStore } from './character'
import { useRankStore } from './rank'
import { useSyncStore, type CloudWorkspaceResult } from './sync'
import { pickKeys } from '@/utils/io'
import { CHARACTER_KEYS } from '@/types/character'
import {
  AppMode,
  DEFAULT_TIER_CONFIG,
  type AppSavePayload,
  type ProfileMeta,
  type WorkspaceBackupPayload,
} from '@/types/app'
import {
  ACTIVE_PROFILE_STORAGE_KEY,
  buildWorkspaceBackup,
  ensureInitialDatabase,
  extractPreviewImages,
  getAllProfileMetas,
  getProfileSave,
  restoreWorkspaceBackup,
  saveProfileRecord,
  tombstoneProfileRecord,
  hardDeleteProfileRecord,
} from '@/utils/db'

export const useProfileStore = defineStore('profiles', () => {
  const characterStore = useCharacterStore()
  const rankStore = useRankStore()
  const syncStore = useSyncStore()

  // --- State ---
  const allProfiles = ref<ProfileMeta[]>([])
  const activeProfileId = ref<string>('')
  const hydrationDepth = ref<number>(0)
  const isReady = ref<boolean>(false)
  const isHydrating = computed(() => !isReady.value || hydrationDepth.value > 0)

  function beginHydration() {
    hydrationDepth.value++
  }

  function endHydration() {
    hydrationDepth.value = Math.max(0, hydrationDepth.value - 1)
  }

  // --- Getters ---
  const profiles = computed(() =>
    allProfiles.value.filter((p) => !p.deletedAt).sort((a, b) => b.updatedAt - a.updatedAt),
  )

  const activeProfile = computed(
    () => profiles.value.find((p) => p.id === activeProfileId.value) ?? profiles.value[0] ?? null,
  )

  // --- Core Payload Builders ---
  function buildCurrentSavePayload(timestamp = Date.now()): AppSavePayload {
    const persistedMode = rankStore.mode === AppMode.Placement ? AppMode.Edit : rankStore.mode
    const persistedLastMode =
      rankStore.lastRankMode === AppMode.Placement ? null : rankStore.lastRankMode
    const persistedInProgress = persistedMode !== AppMode.Edit || persistedLastMode !== null

    return {
      appState: {
        rankingInProgress: persistedInProgress,
        activeMode: persistedMode,
        lastRankMode: persistedLastMode,
        maxSwissRounds: rankStore.maxSwissRounds,
      },
      characters: characterStore.characters.map((char) => pickKeys(char, CHARACTER_KEYS)),
      tierConfig: JSON.parse(JSON.stringify(characterStore.tierConfig)),
      metadata: {
        timestamp,
        deviceId: syncStore.deviceId,
      },
    }
  }

  async function applyPayloadToStores(payload?: Partial<AppSavePayload> | null) {
    beginHydration()
    try {
      // 1. Cleanly reset the transient session state from the previous profile
      rankStore.resetSessionState()
      characterStore.closeFixMerge()
      characterStore.searchQuery = ''
      characterStore.isFlagMode = false

      if (!payload) {
        characterStore.characters = []
        characterStore.tierConfig = JSON.parse(JSON.stringify(DEFAULT_TIER_CONFIG))
      } else {
        // 2. Hydrate TierConfig & Characters
        characterStore.tierConfig = payload.tierConfig?.length
          ? JSON.parse(JSON.stringify(payload.tierConfig))
          : JSON.parse(JSON.stringify(DEFAULT_TIER_CONFIG))

        const chars = payload.characters || []
        if (chars.length > 0) {
          characterStore.updateAll(chars)
        } else {
          characterStore.characters = []
        }

        // 3. Restore Ranking Mode or Paused Session if applicable
        if (typeof payload.appState?.maxSwissRounds === 'number') {
          rankStore.maxSwissRounds = payload.appState.maxSwissRounds
        }

        const hasEnoughChars = characterStore.unskippedCharacters.length >= 2
        const savedMode = payload.appState?.activeMode ?? AppMode.Edit
        const savedLastMode =
          payload.appState?.lastRankMode ??
          (payload.appState?.rankingInProgress ? AppMode.RankFinite : null)

        if (savedMode === AppMode.RankFinite && hasEnoughChars) {
          rankStore.mode = AppMode.RankFinite
          rankStore.resumeRankMode()
        } else if (savedMode === AppMode.Endless && hasEnoughChars) {
          rankStore.startEndlessRank()
        } else {
          rankStore.mode = AppMode.Edit
          if (
            hasEnoughChars &&
            (savedLastMode === AppMode.RankFinite || savedLastMode === AppMode.Endless)
          ) {
            rankStore.lastRankMode = savedLastMode
          }
        }
      }

      // Let Vue flush watchers while isHydrating is still true so autosave ignores hydration
      await nextTick()
    } finally {
      endHydration()
    }
  }

  // --- Initialization ---
  async function initializeProfiles(): Promise<AppSavePayload | undefined> {
    beginHydration()
    try {
      const { profiles: loadedMetas, activeProfileId: initialId } = await ensureInitialDatabase(
        syncStore.deviceId,
      )
      allProfiles.value = loadedMetas
      activeProfileId.value = initialId

      const activePayload = await getProfileSave(initialId)
      await applyPayloadToStores(activePayload)
      return activePayload
    } finally {
      isReady.value = true
      endHydration()
    }
  }

  // --- Persistence ---
  async function persistActiveProfile(timestamp = Date.now()): Promise<AppSavePayload | null> {
    if (isHydrating.value || !activeProfileId.value) return null

    const currentMeta = allProfiles.value.find((p) => p.id === activeProfileId.value)
    if (!currentMeta || currentMeta.deletedAt) return null

    const payload = buildCurrentSavePayload(timestamp)
    const updatedMeta: ProfileMeta = {
      ...currentMeta,
      characterCount: payload.characters.length,
      previewImages: extractPreviewImages(payload),
      updatedAt: timestamp,
    }

    const idx = allProfiles.value.findIndex((p) => p.id === updatedMeta.id)
    if (idx !== -1) {
      allProfiles.value[idx] = updatedMeta
    }

    await saveProfileRecord(updatedMeta, payload)
    return payload
  }

  async function syncActiveProfileToCloud(): Promise<void> {
    if (!syncStore.githubToken || !syncStore.gistId || !activeProfileId.value) return
    const payload = await getProfileSave(activeProfileId.value)
    if (!payload) return

    await syncStore.pushFilesToGist(allProfiles.value, activeProfileId.value, {
      [activeProfileId.value]: payload,
    })
  }

  async function pushEntireWorkspaceToCloud(removeLegacyFile = false): Promise<void> {
    if (!syncStore.githubToken || !syncStore.gistId) return
    const saves: Record<string, AppSavePayload> = {}
    const deletedIds: string[] = []

    for (const meta of allProfiles.value) {
      if (meta.deletedAt) {
        deletedIds.push(meta.id)
      } else {
        const s = await getProfileSave(meta.id)
        if (s) saves[meta.id] = s
      }
    }

    await syncStore.pushFilesToGist(
      allProfiles.value,
      activeProfileId.value,
      saves,
      deletedIds,
      removeLegacyFile,
    )
  }

  // --- Profile CRUD Operations ---
  async function switchProfile(targetId: string): Promise<boolean> {
    if (targetId === activeProfileId.value) return true
    const targetMeta = profiles.value.find((p) => p.id === targetId)
    if (!targetMeta) return false

    // Flush outgoing profile first before entering hydration
    const outgoingId = activeProfileId.value
    const outgoingPayload = await persistActiveProfile()

    beginHydration()
    try {
      activeProfileId.value = targetId
      localStorage.setItem(ACTIVE_PROFILE_STORAGE_KEY, targetId)

      const targetSave = await getProfileSave(targetId)
      await applyPayloadToStores(targetSave)
    } finally {
      endHydration()
    }

    if (syncStore.githubToken && syncStore.gistId) {
      const dirtySaves: Record<string, AppSavePayload> = {}
      if (outgoingId && outgoingPayload) {
        dirtySaves[outgoingId] = outgoingPayload
      }
      void syncStore.pushFilesToGist(allProfiles.value, activeProfileId.value, dirtySaves)
    }
    return true
  }

  async function createProfile(name: string, seedPayload?: AppSavePayload): Promise<ProfileMeta> {
    const outgoingId = activeProfileId.value
    const outgoingPayload = await persistActiveProfile()

    const now = Date.now()
    const newId = crypto.randomUUID()
    const payload: AppSavePayload = seedPayload ?? {
      appState: { rankingInProgress: false, activeMode: AppMode.Edit },
      characters: [],
      tierConfig: structuredClone(DEFAULT_TIER_CONFIG),
      metadata: { timestamp: now, deviceId: syncStore.deviceId },
    }

    const newMeta: ProfileMeta = {
      id: newId,
      name: name.trim() || 'Untitled Profile',
      characterCount: payload.characters.length,
      previewImages: extractPreviewImages(payload),
      createdAt: now,
      updatedAt: now,
    }

    allProfiles.value.push(newMeta)
    await saveProfileRecord(newMeta, payload)

    beginHydration()
    try {
      activeProfileId.value = newId
      localStorage.setItem(ACTIVE_PROFILE_STORAGE_KEY, newId)
      await applyPayloadToStores(payload)
    } finally {
      endHydration()
    }

    if (syncStore.githubToken && syncStore.gistId) {
      const dirtySaves: Record<string, AppSavePayload> = { [newId]: payload }
      if (outgoingId && outgoingPayload) {
        dirtySaves[outgoingId] = outgoingPayload
      }
      void syncStore.pushFilesToGist(allProfiles.value, activeProfileId.value, dirtySaves)
    }

    return newMeta
  }

  async function duplicateProfile(sourceId: string, newName?: string): Promise<ProfileMeta | null> {
    if (sourceId === activeProfileId.value) {
      await persistActiveProfile()
    }
    const sourceMeta = profiles.value.find((p) => p.id === sourceId)
    const sourceSave = await getProfileSave(sourceId)
    if (!sourceMeta || !sourceSave) return null

    const clonedSave: AppSavePayload = JSON.parse(JSON.stringify(sourceSave))
    clonedSave.metadata = {
      timestamp: Date.now(),
      deviceId: syncStore.deviceId,
    }
    clonedSave.appState = { rankingInProgress: false, activeMode: AppMode.Edit }

    return createProfile(newName?.trim() || `${sourceMeta.name} (Copy)`, clonedSave)
  }

  async function renameProfile(targetId: string, newName: string): Promise<boolean> {
    const trimmed = newName.trim()
    if (!trimmed) return false

    const meta = allProfiles.value.find((p) => p.id === targetId && !p.deletedAt)
    if (!meta) return false

    meta.name = trimmed
    meta.updatedAt = Date.now()
    await saveProfileRecord(meta)

    if (syncStore.githubToken && syncStore.gistId) {
      void syncStore.pushFilesToGist(allProfiles.value, activeProfileId.value, {})
    }
    return true
  }

  async function deleteProfile(targetId: string): Promise<boolean> {
    const exists = allProfiles.value.some((p) => p.id === targetId && !p.deletedAt)
    if (!exists) return false

    const isCloudConnected = !!(syncStore.githubToken && syncStore.gistId)

    if (isCloudConnected) {
      const tombstoned = await tombstoneProfileRecord(targetId)
      if (!tombstoned) return false

      const idx = allProfiles.value.findIndex((p) => p.id === targetId)
      if (idx !== -1) {
        allProfiles.value[idx] = tombstoned
      }
    } else {
      await hardDeleteProfileRecord(targetId)
      allProfiles.value = allProfiles.value.filter((p) => p.id !== targetId)
    }

    // If the user deleted their only remaining profile, spin up a clean replacement
    if (profiles.value.length === 0) {
      await createProfile('Main Roster')
    } else if (activeProfileId.value === targetId) {
      const nextProfile = profiles.value[0]!
      beginHydration()
      try {
        activeProfileId.value = nextProfile.id
        localStorage.setItem(ACTIVE_PROFILE_STORAGE_KEY, nextProfile.id)
        const nextSave = await getProfileSave(nextProfile.id)
        await applyPayloadToStores(nextSave)
      } finally {
        endHydration()
      }
    }

    if (isCloudConnected) {
      void syncStore.pushFilesToGist(allProfiles.value, activeProfileId.value, {}, [targetId])
    }

    return true
  }

  async function transferFlaggedCharacters(opts: {
    targetProfileId: string | null
    newProfileName?: string
    mode: 'move' | 'copy'
  }): Promise<{ transferred: number; skipped: number; targetName: string } | null> {
    const flagged = characterStore.flaggedCharacters
    if (flagged.length === 0) return null
    if (opts.targetProfileId && opts.targetProfileId === activeProfileId.value) return null

    const now = Date.now()
    let targetId = opts.targetProfileId
    let targetMeta: ProfileMeta | undefined
    let targetPayload: AppSavePayload

    // 1. Resolve existing target profile or prepare a new one (without switching activeProfileId)
    if (targetId) {
      targetMeta = allProfiles.value.find((p) => p.id === targetId && !p.deletedAt)
      if (!targetMeta) return null

      const existingSave = await getProfileSave(targetId)
      targetPayload = existingSave ?? {
        appState: { rankingInProgress: false, activeMode: AppMode.Edit },
        characters: [],
        tierConfig: JSON.parse(JSON.stringify(DEFAULT_TIER_CONFIG)),
        metadata: { timestamp: now, deviceId: syncStore.deviceId },
      }
    } else {
      targetId = crypto.randomUUID()
      const cleanName = opts.newProfileName?.trim() || `Profile ${profiles.value.length + 1}`
      targetPayload = {
        appState: { rankingInProgress: false, activeMode: AppMode.Edit },
        characters: [],
        tierConfig: JSON.parse(JSON.stringify(DEFAULT_TIER_CONFIG)),
        metadata: { timestamp: now, deviceId: syncStore.deviceId },
      }
      targetMeta = {
        id: targetId,
        name: cleanName,
        characterCount: 0,
        previewImages: [],
        createdAt: now,
        updatedAt: now,
      }
    }

    // 2. Deduplicate using the exact originalName + series rules from mergeCharacter
    const isDuplicateInTarget = (incoming: (typeof flagged)[number]) =>
      targetPayload.characters.some(
        (existing) =>
          existing.originalName === incoming.originalName &&
          (existing.series === incoming.series ||
            existing.series === 'Unknown Series' ||
            incoming.series === 'Unknown Series'),
      )

    const skippedChars: typeof flagged = []
    let transferred = 0

    for (const char of flagged) {
      if (isDuplicateInTarget(char)) {
        skippedChars.push(char)
        continue
      }

      const cloned: AppSavePayload['characters'][number] = JSON.parse(
        JSON.stringify(pickKeys(char, CHARACTER_KEYS)),
      )
      cloned.flag = false

      if (cloned.linkedTo) {
        const linkLower = cloned.linkedTo.trim().toLowerCase()
        const hasLeader =
          targetPayload.characters.some(
            (c) =>
              c.originalName.toLowerCase() === linkLower ||
              c.minimizedName.toLowerCase() === linkLower,
          ) ||
          flagged.some(
            (c) =>
              c.id !== char.id &&
              (c.originalName.toLowerCase() === linkLower ||
                c.minimizedName.toLowerCase() === linkLower),
          )
        if (!hasLeader) cloned.linkedTo = ''
      }

      if (opts.mode === 'copy') {
        cloned.id = crypto.randomUUID()
      }

      targetPayload.characters.push(cloned)
      transferred++
    }

    const skipped = skippedChars.length

    // If every selected character already existed in the target profile, leave flags intact
    if (transferred === 0 && opts.targetProfileId) {
      return { transferred: 0, skipped, targetName: targetMeta.name }
    }

    // 3. Sort target roster so extractPreviewImages() reflects the true top 3
    targetPayload.characters.sort((a, b) => {
      const diff = b.mu - a.mu
      return Math.abs(diff) < 1e-12 ? a.originalName.localeCompare(b.originalName) : diff
    })

    targetPayload.metadata = { timestamp: now, deviceId: syncStore.deviceId }
    const updatedTargetMeta: ProfileMeta = {
      ...targetMeta,
      characterCount: targetPayload.characters.length,
      previewImages: extractPreviewImages(targetPayload),
      updatedAt: now,
    }

    const existingIdx = allProfiles.value.findIndex((p) => p.id === targetId)
    if (existingIdx !== -1) {
      allProfiles.value[existingIdx] = updatedTargetMeta
    } else {
      allProfiles.value.push(updatedTargetMeta)
    }
    await saveProfileRecord(updatedTargetMeta, targetPayload)

    // 4. Update source profile: delete moved chars, then re-flag any skipped leftovers
    let activePayload: AppSavePayload | null = null
    if (opts.mode === 'move') {
      for (const c of skippedChars) c.flag = false
      if (transferred > 0) {
        characterStore.massDeleteFlagged()
      }
      for (const c of skippedChars) c.flag = true
    } else {
      characterStore.clearAllFlags()
    }
    activePayload = await persistActiveProfile(now)

    // 5. Push both updated profiles to GitHub Gist in one batch if Cloud Sync is connected
    if (syncStore.githubToken && syncStore.gistId) {
      const savesToPush: Record<string, AppSavePayload> = { [targetId]: targetPayload }
      if (activePayload && activeProfileId.value) {
        savesToPush[activeProfileId.value] = activePayload
      }
      void syncStore.pushFilesToGist(allProfiles.value, activeProfileId.value, savesToPush)
    }

    return { transferred, skipped, targetName: updatedTargetMeta.name }
  }

  // --- Workspace Export / Import ---
  async function importFullProfile(payload: Partial<AppSavePayload>): Promise<void> {
    await applyPayloadToStores(payload)
    await persistActiveProfile()
    void syncActiveProfileToCloud()
  }

  async function exportWorkspace(): Promise<WorkspaceBackupPayload> {
    await persistActiveProfile()
    return buildWorkspaceBackup(syncStore.deviceId, activeProfileId.value)
  }

  async function importWorkspace(backup: WorkspaceBackupPayload): Promise<void> {
    let needsFallbackProfile = false
    beginHydration()
    try {
      await restoreWorkspaceBackup(backup)
      allProfiles.value = await getAllProfileMetas()

      const preferred =
        profiles.value.find((p) => p.id === backup.activeProfileId) ?? profiles.value[0]

      if (preferred) {
        activeProfileId.value = preferred.id
        localStorage.setItem(ACTIVE_PROFILE_STORAGE_KEY, preferred.id)
        const save = await getProfileSave(preferred.id)
        await applyPayloadToStores(save)
      } else {
        needsFallbackProfile = true
      }
    } finally {
      endHydration()
    }

    if (needsFallbackProfile) {
      await createProfile('Main Roster')
    }

    if (syncStore.githubToken && syncStore.gistId) {
      syncStore.invalidateSyncCache()
      await pushEntireWorkspaceToCloud()
    }
  }

  /**
   * Reconciles a multi-file Cloud Gist against local IndexedDB per-profile.
   */
  async function reconcileCloudWorkspace(
    cloud: CloudWorkspaceResult,
    resolveConflict: (conflicts: string[]) => Promise<boolean>,
  ): Promise<{ outcome: 'pulled' | 'pushed' | 'merged' | 'noop'; missingProfiles: string[] }> {
    // Handle Legacy v1 single-file Gist upgrade
    if (!cloud.manifest && cloud.legacyPayload) {
      const currentSave = await getProfileSave(activeProfileId.value)
      const localEmpty = !currentSave || currentSave.characters.length === 0

      if (localEmpty) {
        const now = cloud.legacyPayload.metadata?.timestamp || Date.now()
        const activeMeta = activeProfile.value!
        activeMeta.characterCount = cloud.legacyPayload.characters?.length || 0
        activeMeta.previewImages = extractPreviewImages(cloud.legacyPayload)
        activeMeta.updatedAt = now
        await saveProfileRecord(activeMeta, cloud.legacyPayload)
        await applyPayloadToStores(cloud.legacyPayload)
        await pushEntireWorkspaceToCloud(true)
        return { outcome: 'pulled', missingProfiles: [] }
      }

      const useCloud = await resolveConflict(['Legacy Cloud Save vs Local Profile'])
      if (useCloud) {
        const activeMeta = activeProfile.value!
        activeMeta.characterCount = cloud.legacyPayload.characters?.length || 0
        activeMeta.previewImages = extractPreviewImages(cloud.legacyPayload)
        activeMeta.updatedAt = Date.now()
        await saveProfileRecord(activeMeta, cloud.legacyPayload)
        await applyPayloadToStores(cloud.legacyPayload)
        await pushEntireWorkspaceToCloud(true)
        return { outcome: 'pulled', missingProfiles: [] }
      } else {
        await pushEntireWorkspaceToCloud(true)
        return { outcome: 'pushed', missingProfiles: [] }
      }
    }

    if (!cloud.manifest) return { outcome: 'noop', missingProfiles: [] }

    const cloudProfiles = cloud.manifest.profiles || {}
    const localMap = new Map(allProfiles.value.map((p) => [p.id, p]))
    const conflictNames: string[] = []

    // Detect cross-device conflicts where cloud is newer on an existing non-empty local profile
    for (const [id, cMeta] of Object.entries(cloudProfiles)) {
      const cloudDeviceId = cloud.saves[id]?.metadata?.deviceId ?? cloud.manifest.deviceId
      const lMeta = localMap.get(id)
      if (!lMeta) continue
      if (cMeta.updatedAt > lMeta.updatedAt && cloudDeviceId !== syncStore.deviceId) {
        if (lMeta.characterCount > 0) {
          conflictNames.push(cMeta.name || lMeta.name)
        }
      }
    }

    let acceptCloudOnConflict = true
    if (conflictNames.length > 0) {
      acceptCloudOnConflict = await resolveConflict(conflictNames)
    }

    const dirtyLocalToPush: Record<string, AppSavePayload> = {}
    const deletedLocalToPush: string[] = []
    const missingCloudProfiles: string[] = []
    let activeProfileUpdatedFromCloud = false

    // 1. Evaluate all profiles in Cloud Manifest
    for (const [id, cMeta] of Object.entries(cloudProfiles)) {
      const cloudDeviceId = cloud.saves[id]?.metadata?.deviceId ?? cloud.manifest.deviceId
      const lMeta = localMap.get(id)

      if (!lMeta) {
        if (cMeta.deletedAt) {
          await saveProfileRecord(cMeta)
        } else if (cloud.saves[id]) {
          await saveProfileRecord(cMeta, cloud.saves[id])
        } else {
          missingCloudProfiles.push(cMeta.name || id)
        }
        continue
      }

      if (cMeta.deletedAt && (!lMeta.deletedAt || cMeta.deletedAt > lMeta.updatedAt)) {
        if (acceptCloudOnConflict || cloudDeviceId === syncStore.deviceId) {
          await tombstoneProfileRecord(id)
        } else {
          const lSave = await getProfileSave(id)
          if (lSave) dirtyLocalToPush[id] = lSave
        }
        continue
      }

      if (cMeta.updatedAt > lMeta.updatedAt) {
        if (
          acceptCloudOnConflict ||
          cloudDeviceId === syncStore.deviceId ||
          lMeta.characterCount === 0
        ) {
          const cSave = cloud.saves[id]
          if (cSave) {
            await saveProfileRecord(cMeta, cSave)
            if (id === activeProfileId.value) activeProfileUpdatedFromCloud = true
          } else {
            missingCloudProfiles.push(cMeta.name || id)
          }
        } else {
          lMeta.updatedAt = Date.now()
          const lSave = await getProfileSave(id)
          if (lSave) {
            lSave.metadata.timestamp = lMeta.updatedAt
            await saveProfileRecord(lMeta, lSave)
            dirtyLocalToPush[id] = lSave
          }
        }
      } else if (lMeta.updatedAt > cMeta.updatedAt) {
        if (lMeta.deletedAt) {
          deletedLocalToPush.push(id)
        } else {
          const lSave = await getProfileSave(id)
          if (lSave) dirtyLocalToPush[id] = lSave
        }
      }
    }

    // 2. Any local-only profiles not yet in Cloud Manifest get pushed up
    for (const lMeta of allProfiles.value) {
      if (!cloudProfiles[lMeta.id]) {
        if (lMeta.deletedAt) {
          deletedLocalToPush.push(lMeta.id)
        } else {
          const lSave = await getProfileSave(lMeta.id)
          if (lSave) dirtyLocalToPush[lMeta.id] = lSave
        }
      }
    }

    // Reload merged metadata state
    allProfiles.value = await getAllProfileMetas()

    // Ensure activeProfileId still points to a live profile
    if (!profiles.value.some((p) => p.id === activeProfileId.value)) {
      const fallback =
        profiles.value.find((p) => p.id === cloud.manifest?.activeProfileId) ?? profiles.value[0]
      if (fallback) {
        activeProfileId.value = fallback.id
        localStorage.setItem(ACTIVE_PROFILE_STORAGE_KEY, fallback.id)
        activeProfileUpdatedFromCloud = true
      } else {
        await createProfile('Main Roster')
      }
    }

    // If current local profile was empty and cloud brought in a populated active profile, switch to it
    const currentActive = activeProfile.value
    if (
      currentActive &&
      currentActive.characterCount === 0 &&
      cloud.manifest.activeProfileId &&
      profiles.value.some((p) => p.id === cloud.manifest!.activeProfileId && p.characterCount > 0)
    ) {
      activeProfileId.value = cloud.manifest.activeProfileId
      localStorage.setItem(ACTIVE_PROFILE_STORAGE_KEY, activeProfileId.value)
      activeProfileUpdatedFromCloud = true
    }

    if (activeProfileUpdatedFromCloud) {
      const freshSave = await getProfileSave(activeProfileId.value)
      await applyPayloadToStores(freshSave)
    }

    if (missingCloudProfiles.length > 0) {
      return {
        outcome: activeProfileUpdatedFromCloud ? 'pulled' : 'noop',
        missingProfiles: missingCloudProfiles,
      }
    }
    if (Object.keys(dirtyLocalToPush).length > 0 || deletedLocalToPush.length > 0) {
      await syncStore.pushFilesToGist(
        allProfiles.value,
        activeProfileId.value,
        dirtyLocalToPush,
        deletedLocalToPush,
      )
      return { outcome: activeProfileUpdatedFromCloud ? 'merged' : 'pushed', missingProfiles: [] }
    }

    return {
      outcome: activeProfileUpdatedFromCloud ? 'pulled' : 'noop',
      missingProfiles: [],
    }
  }

  return {
    allProfiles,
    profiles,
    activeProfileId,
    activeProfile,
    isHydrating,
    isReady,
    initializeProfiles,
    persistActiveProfile,
    syncActiveProfileToCloud,
    switchProfile,
    createProfile,
    duplicateProfile,
    renameProfile,
    deleteProfile,
    transferFlaggedCharacters,
    importFullProfile,
    exportWorkspace,
    importWorkspace,
    reconcileCloudWorkspace,
  }
})
