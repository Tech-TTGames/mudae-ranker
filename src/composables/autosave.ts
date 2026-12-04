import { watch, nextTick, onScopeDispose, type Ref } from 'vue'

export function useAutoSave<T>(
  getPayload: () => T,
  isHydrating: Readonly<Ref<boolean>>,
  localSaveCallback: (payload: T) => Promise<unknown> | void,
  cloudSyncCallback?: () => Promise<unknown> | void,
  localDebounceMs: number = 250,
  cloudDebounceMs: number = 10000,
) {
  const LOCAL_MAX_WAIT = 1500
  const CLOUD_MAX_WAIT = 30000

  let localTimer: ReturnType<typeof setTimeout> | null = null
  let localMaxTimer: ReturnType<typeof setTimeout> | null = null
  let cloudTimer: ReturnType<typeof setTimeout> | null = null
  let cloudMaxTimer: ReturnType<typeof setTimeout> | null = null

  let dirtyLocal = false
  let hasLatestPayload = false
  let latestPayload: T | undefined
  let inflightLocal: Promise<void> | null = null

  let suppressWatch = isHydrating.value
  let unlockToken = 0

  const clearLocalTimers = () => {
    if (localTimer) clearTimeout(localTimer)
    if (localMaxTimer) clearTimeout(localMaxTimer)
    localTimer = null
    localMaxTimer = null
  }

  const clearCloudTimers = () => {
    if (cloudTimer) clearTimeout(cloudTimer)
    if (cloudMaxTimer) clearTimeout(cloudMaxTimer)
    cloudTimer = null
    cloudMaxTimer = null
  }

  const cancelAllPending = () => {
    clearLocalTimers()
    clearCloudTimers()
    dirtyLocal = false
  }

  const flushLocal = async () => {
    clearLocalTimers()
    if (inflightLocal) {
      await inflightLocal
    }
    if (!dirtyLocal || !hasLatestPayload || suppressWatch) return

    const run = (async () => {
      while (dirtyLocal && hasLatestPayload && !suppressWatch) {
        dirtyLocal = false
        try {
          await localSaveCallback(latestPayload as T)
        } catch (e) {
          console.error('[AutoSave] IndexedDB save failed:', e)
        }
      }
    })()

    inflightLocal = run
    try {
      await run
    } finally {
      if (inflightLocal === run) inflightLocal = null
    }
  }

  const flushCloud = async () => {
    clearCloudTimers()
    if (!cloudSyncCallback || suppressWatch) return
    if (dirtyLocal) {
      await flushLocal()
    } else if (inflightLocal) {
      await inflightLocal
    }
    if (suppressWatch) return
    try {
      await cloudSyncCallback()
    } catch (e) {
      console.error('[AutoSave] Cloud sync failed:', e)
    }
  }

  // Cancel pending timers immediately on hydration, and hold the latch through
  // nextTick() when hydration ends so synchronous store hydrations don't trigger saves
  watch(
    isHydrating,
    (hydrating) => {
      unlockToken++
      if (hydrating) {
        suppressWatch = true
        cancelAllPending()
      } else {
        const token = unlockToken
        void nextTick(() => {
          if (token === unlockToken && !isHydrating.value) {
            suppressWatch = false
          }
        })
      }
    },
    { flush: 'sync' },
  )

  // Single deep watcher driving both local and cloud debounce schedules
  watch(
    getPayload,
    (newPayload) => {
      if (suppressWatch) return

      latestPayload = newPayload
      hasLatestPayload = true
      dirtyLocal = true

      if (localTimer) clearTimeout(localTimer)
      localTimer = setTimeout(() => void flushLocal(), localDebounceMs)
      if (!localMaxTimer) {
        localMaxTimer = setTimeout(() => void flushLocal(), LOCAL_MAX_WAIT)
      }

      if (cloudSyncCallback) {
        if (cloudTimer) clearTimeout(cloudTimer)
        cloudTimer = setTimeout(() => void flushCloud(), cloudDebounceMs)
        if (!cloudMaxTimer) {
          cloudMaxTimer = setTimeout(() => void flushCloud(), CLOUD_MAX_WAIT)
        }
      }
    },
    { deep: true },
  )

  const handlePageHide = () => {
    if (dirtyLocal && !suppressWatch) {
      void flushLocal()
    }
  }

  const handleVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      handlePageHide()
    }
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    window.addEventListener('pagehide', handlePageHide)
    document.addEventListener('visibilitychange', handleVisibilityChange)
  }

  onScopeDispose(() => {
    cancelAllPending()
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      window.removeEventListener('pagehide', handlePageHide)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  })
}
