import { useCharacterStore } from '@/stores/character'
import { useRankStore } from '@/stores/rank'
import { useSyncStore } from '@/stores/sync'
import { useProfileStore } from '@/stores/profile'
import { useAutoSave } from '@/composables/autosave'
import { useAlerts } from '@/composables/alerts'
import { pickKeys } from '@/utils/io'
import { CHARACTER_KEYS } from '@/types/character'
import { getProfileSave } from '@/utils/db'
import type { AppSavePayload } from '@/types/app'
import { storeToRefs } from 'pinia'

export function useAppBoot() {
  const characterStore = useCharacterStore()
  const rankStore = useRankStore()
  const syncStore = useSyncStore()
  const profileStore = useProfileStore()
  const { isHydrating } = storeToRefs(profileStore)
  const { showSuccess, showError, showWarning, confirmAction } = useAlerts()

  // Reactive state snapshot watched by AutoSave (excludes volatile timestamp!)
  const watchableState = () => ({
    profileId: profileStore.activeProfileId,
    appState: {
      rankingInProgress: rankStore.isRankingInProgress,
      activeMode: rankStore.mode,
      lastRankMode: rankStore.lastRankMode,
      maxSwissRounds: rankStore.maxSwissRounds,
    },
    characters: characterStore.characters.map((char) => pickKeys(char, CHARACTER_KEYS)),
    tierConfig: characterStore.tierConfig,
  })

  useAutoSave(
    watchableState,
    isHydrating,
    async () => {
      await profileStore.persistActiveProfile()
    },
    async () => {
      await profileStore.syncActiveProfileToCloud()
    },
    250,
    10000,
  )

  const promptCloudConflict = async (conflictNames: string[]): Promise<boolean> => {
    const listStr = conflictNames.join(', ')
    return confirmAction(
      `Newer cloud data was found from another device for: ${listStr}.\n\nClick 'Yes' to LOAD the cloud version(s).\nClick 'Cancel' to KEEP your local version(s) and overwrite the cloud.`,
      '⚠️ Cloud Sync Conflict',
    )
  }

  const bootApplication = async () => {
    // 1. Initialize IndexedDB & Hydrate Active Profile
    try {
      await profileStore.initializeProfiles()
    } catch {
      showError('Failed to load local workspace storage. Check browser storage settings.')
      return
    }

    // 2. Check GitHub OAuth Redirect
    const callback = await syncStore.consumeOAuthCallback()

    if (callback.status === 'cancelled') {
      showError('GitHub connection was cancelled.')
      return
    }

    if (callback.status === 'error') {
      showError('GitHub Sync Activation Failed: ' + callback.message)
      return
    }

    // CASE A: Returning from GitHub Auth Redirect
    if (callback.status === 'authorized') {
      try {
        const savesMap: Record<string, AppSavePayload> = {}
        for (const meta of profileStore.profiles) {
          const s = await getProfileSave(meta.id)
          if (s) savesMap[meta.id] = s
        }
        const initialFiles = syncStore.buildInitialGistFiles(
          profileStore.allProfiles,
          savesMap,
          profileStore.activeProfileId,
        )

        const gistInfo = await syncStore.findOrCreateSyncGist(callback.token, initialFiles)
        syncStore.setCredentials(
          callback.token,
          gistInfo.id,
          callback.refreshToken,
          callback.expiresIn,
        )

        if (gistInfo.isNew) {
          showSuccess('Connected! Created a multi-profile sync Gist in your GitHub account.')
          return
        }

        const cloudWorkspace = await syncStore.pullWorkspaceFromGist()
        if (cloudWorkspace) {
          const { outcome, missingProfiles } = await profileStore.reconcileCloudWorkspace(
            cloudWorkspace,
            promptCloudConflict,
          )
          if (missingProfiles.length > 0) {
            showWarning(
              `Connected, but cloud sync skipped missing or corrupted profile(s): ${missingProfiles.join(', ')}.`,
            )
          } else {
            showSuccess(
              outcome === 'pulled' || outcome === 'merged'
                ? 'Connected! Synced your profiles with GitHub Cloud.'
                : 'Connected! Updated GitHub Cloud with your local profiles.',
            )
          }
        } else if (syncStore.syncError) {
          showWarning(`Connected, but initial cloud pull failed: ${syncStore.syncError}`)
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Network link failed.'
        showError('GitHub Sync Activation Failed: ' + msg)
      }
      return
    }

    // CASE B: Regular Bootup
    if (syncStore.githubToken && syncStore.gistId) {
      try {
        const cloudWorkspace = await syncStore.pullWorkspaceFromGist()
        if (cloudWorkspace) {
          const { outcome, missingProfiles } = await profileStore.reconcileCloudWorkspace(
            cloudWorkspace,
            promptCloudConflict,
          )
          if (missingProfiles.length > 0) {
            showWarning(
              `Cloud sync skipped missing or corrupted profile(s): ${missingProfiles.join(', ')}.`,
            )
          } else if (outcome === 'pulled' || outcome === 'merged') {
            showSuccess('☁️ Synced latest profile updates from cloud.')
          }
        } else if (syncStore.syncError) {
          showWarning(`Cloud sync check failed: ${syncStore.syncError}`)
        }
      } catch (err) {
        console.error('❌ Failed to download background cloud sync on boot:', err)
        showWarning('Failed to sync latest updates from GitHub Cloud.')
      }
    }
  }

  return {
    bootApplication,
  }
}
