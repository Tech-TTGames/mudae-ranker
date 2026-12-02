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
  const { showSuccess, showError, confirmAction } = useAlerts()

  // Reactive state snapshot watched by AutoSave (excludes volatile timestamp!)
  const watchableState = () => ({
    profileId: profileStore.activeProfileId,
    appState: {
      rankingInProgress: rankStore.isRankingInProgress,
      activeMode: rankStore.mode,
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
      await profileStore.persistActiveProfile()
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
    await profileStore.initializeProfiles()

    // 2. Check GitHub OAuth Redirect or Existing Cloud Sync
    const urlParams = new URLSearchParams(window.location.search)
    const code = urlParams.get('code')

    // CASE A: Returning from GitHub Auth Redirect
    if (code) {
      try {
        const token = await syncStore.exchangeAuthCodeForToken(code)
        syncStore.githubToken = token
        localStorage.setItem('gh_sync_token', token)

        // Build initial multi-file map in case no Gist exists yet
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

        const gistInfo = await syncStore.findOrCreateSyncGist(token, initialFiles)
        syncStore.setCredentials(token, gistInfo.id)

        if (!gistInfo.isNew) {
          const cloudWorkspace = await syncStore.pullWorkspaceFromGist()
          if (cloudWorkspace) {
            const outcome = await profileStore.reconcileCloudWorkspace(
              cloudWorkspace,
              promptCloudConflict,
            )
            if (outcome === 'pulled' || outcome === 'merged') {
              showSuccess('Connected! Synced your profiles with GitHub Cloud.')
            } else {
              showSuccess('Connected! Updated GitHub Cloud with your local profiles.')
            }
          }
        } else {
          showSuccess('Connected! Created a multi-profile sync Gist in your GitHub account.')
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Network link failed.'
        showError('GitHub Sync Activation Failed: ' + msg)
      } finally {
        // Scrub code from URL
        urlParams.delete('code')
        const newUrl =
          window.location.pathname + (urlParams.toString() ? '?' + urlParams.toString() : '')
        window.history.replaceState({}, document.title, newUrl)
      }
    }
    // CASE B: Regular Bootup
    else if (syncStore.githubToken && syncStore.gistId) {
      try {
        const cloudWorkspace = await syncStore.pullWorkspaceFromGist()
        if (cloudWorkspace) {
          const outcome = await profileStore.reconcileCloudWorkspace(
            cloudWorkspace,
            promptCloudConflict,
          )
          if (outcome === 'pulled' || outcome === 'merged') {
            showSuccess('☁️ Synced latest profile updates from cloud.')
          }
        }
      } catch (err) {
        console.error('❌ Failed to download background cloud sync on boot:', err)
      }
    }
  }

  return {
    bootApplication,
  }
}
