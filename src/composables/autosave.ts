import { type Ref } from 'vue'
import { watchDebounced } from '@vueuse/core'

export function useAutoSave<T>(
  getPayload: () => T,
  isHydrating: Ref<boolean>,
  localSaveCallback: (payload: T) => Promise<unknown> | void,
  cloudSyncCallback?: () => Promise<unknown> | void,
  localDebounceMs: number = 250,
  cloudDebounceMs: number = 10000,
) {
  // 1. FAST: Debounced IndexedDB persistence (250ms prevents thrashing during bulk edits)
  watchDebounced(
    getPayload,
    async (newPayload) => {
      if (isHydrating.value) return
      try {
        await localSaveCallback(newPayload)
      } catch (e) {
        console.error('[AutoSave] IndexedDB save failed:', e)
      }
    },
    { deep: true, debounce: localDebounceMs, maxWait: 1500 },
  )

  // 2. DELAYED: Batch multi-file GitHub Gist PATCH updates
  if (cloudSyncCallback) {
    watchDebounced(
      getPayload,
      async () => {
        if (isHydrating.value) return
        try {
          await cloudSyncCallback()
        } catch (e) {
          console.error('[AutoSave] Cloud sync failed:', e)
        }
      },
      { deep: true, debounce: cloudDebounceMs, maxWait: 30000 },
    )
  }
}
