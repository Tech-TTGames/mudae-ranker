<script setup lang="ts">
import { watch, ref, computed, nextTick, onUnmounted } from 'vue'
import { useDragAndDrop } from '@formkit/drag-and-drop/vue'
import { handleEnd } from '@formkit/drag-and-drop'
import { useCharacterStore } from '@/stores/character'
import { useProfileStore } from '@/stores/profile'
import CharacterCard from './CharacterCard.vue'
import type { Character } from '@/types/character'

const characterStore = useCharacterStore()
const profileStore = useProfileStore()

let draggedCharId: string | null = null

const handleCardPointerDown = (e: PointerEvent) => {
  draggedCharId = null
  const parent = parentRef.value
  if (!parent) return
  let el = e.target as HTMLElement | null
  while (el && el.parentElement !== parent) {
    el = el.parentElement
  }
  if (!el) return
  const idx = Array.from(parent.children).indexOf(el)
  if (idx !== -1 && characters.value[idx]) {
    draggedCharId = characters.value[idx]!.id
  }
}

const [parentRef, characters] = useDragAndDrop(characterStore.characters, {
  group: 'roster',
  draggingClass: 'is-dragging',
  handleEnd(data) {
    // 1. Re-invoke FormKit's core drop logic so it finishes updating the DOM and array
    handleEnd(data)

    const movedId = draggedCharId
    draggedCharId = null

    // Prevent sync if a search is active (failsafe)
    if (characterStore.searchQuery) return

    // 2. Compare ID arrays directly against the original Pinia store
    const previousIds = characterStore.characters.map((c) => c.id)
    const newIds = characters.value.map((c: Character) => c.id)

    const orderChanged =
      previousIds.length !== newIds.length || previousIds.some((id, idx) => id !== newIds[idx])

    if (!orderChanged) return

    if (newIds.length === previousIds.length) {
      let oldIndex = -1
      let newIndex = -1

      // Prefer exact dragged card identity (resolves adjacent upward vs downward swaps unambiguously)
      if (movedId) {
        const prevIdx = previousIds.indexOf(movedId)
        const nextIdx = newIds.indexOf(movedId)
        if (prevIdx !== -1 && nextIdx !== -1 && prevIdx !== nextIdx) {
          oldIndex = prevIdx
          newIndex = nextIdx
        }
      }

      // Fallback range diff if pointerdown wasn't captured
      if (oldIndex === -1 || newIndex === -1) {
        let firstDiff = -1
        let lastDiff = -1
        for (let i = 0; i < newIds.length; i++) {
          if (newIds[i] !== previousIds[i]) {
            if (firstDiff === -1) firstDiff = i
            lastDiff = i
          }
        }
        if (firstDiff !== -1 && lastDiff !== -1) {
          if (
            previousIds[firstDiff] === newIds[lastDiff] &&
            previousIds[firstDiff + 1] === newIds[firstDiff]
          ) {
            oldIndex = firstDiff
            newIndex = lastDiff
          } else if (
            previousIds[lastDiff] === newIds[firstDiff] &&
            previousIds[lastDiff - 1] === newIds[lastDiff]
          ) {
            oldIndex = lastDiff
            newIndex = firstDiff
          }
        }
      }

      if (oldIndex !== -1 && newIndex !== -1) {
        characterStore.characters = [...characters.value]
        characterStore.applyDragAndDropSort(oldIndex, newIndex)
        return
      }
    }

    characterStore.updateAll([...characters.value])
  },
})

// --- Shared Expanded Backdrop & Navigation ---
const expandedCharId = ref<string | null>(null)
const isSlotMounted = ref(false)

const activeList = computed<Character[]>(() =>
  characterStore.searchQuery ? characterStore.filteredCharacters : characters.value,
)

const expandedIndex = computed(() => {
  if (!expandedCharId.value) return -1
  return activeList.value.findIndex((c) => c.id === expandedCharId.value)
})

const isBackdropOpen = computed(() => expandedIndex.value !== -1)

const openCardById = (id: string) => {
  expandedCharId.value = id
}

const closeExpanded = () => {
  isSlotMounted.value = false
  expandedCharId.value = null
}

const navigateRelative = (delta: number) => {
  const list = activeList.value
  const currentIdx = expandedIndex.value
  if (currentIdx === -1) return

  const nextIdx = currentIdx + delta
  // Keep exact non-wrapping boundary check from your original handleNavigate
  if (nextIdx < 0 || nextIdx >= list.length) return

  expandedCharId.value = list[nextIdx]!.id
}

const handleKeydown = (e: KeyboardEvent) => {
  if (!isBackdropOpen.value) return

  if (e.key === 'Escape') {
    const activeEl = document.activeElement
    if (
      activeEl instanceof HTMLElement &&
      (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')
    ) {
      activeEl.blur()
    }
    closeExpanded()
    return
  }

  // Don't hijack left/right arrow keys while typing inside card text inputs
  const tag = (e.target as HTMLElement | null)?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA') return

  if (e.key === 'ArrowRight') {
    e.preventDefault()
    navigateRelative(1)
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault()
    navigateRelative(-1)
  }
}

watch(isBackdropOpen, async (open) => {
  if (open) {
    window.addEventListener('keydown', handleKeydown)
    await nextTick()
    if (isBackdropOpen.value) {
      isSlotMounted.value = true
    }
  } else {
    isSlotMounted.value = false
    expandedCharId.value = null
    window.removeEventListener('keydown', handleKeydown)
  }
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown)
})

// Sync External Pinia changes (Parses/Imports/Profile Switches) INTO FormKit
watch(
  () => [...characterStore.characters],
  (storeChars) => {
    const isOutOfSync =
      storeChars.length !== characters.value.length ||
      storeChars.some((c, idx) => c !== characters.value[idx])

    if (isOutOfSync) {
      characters.value.splice(0, characters.value.length, ...storeChars)
    }
  },
  { deep: false },
)
</script>

<template>
  <div class="roster-container">
    <div v-if="!profileStore.isReady" class="empty-state">
      <p>Loading workspace...</p>
    </div>
    <div v-else-if="characterStore.characters.length === 0" class="empty-state">
      <p>No characters found. Paste an export above to get started!</p>
    </div>

    <footer
      v-if="!profileStore.isReady || characterStore.characters.length === 0"
      class="empty-legal-links"
    >
      <a href="/privacy">Privacy Policy</a>
      <span aria-hidden="true">•</span>
      <a href="/terms">Terms of Use</a>
      <span aria-hidden="true">•</span>
      <a href="https://github.com/Tech-TTGames/mudae-ranker" target="_blank" rel="noopener">
        GitHub
      </a>
    </footer>

    <!-- Active Filter State: Read-Only Grid -->
    <div v-if="characterStore.searchQuery" class="character-card-container is-filtered">
      <div v-if="characterStore.filteredCharacters.length === 0" class="empty-state w-full">
        <p>No characters match your search.</p>
      </div>
      <CharacterCard
        v-for="(char, index) in characterStore.filteredCharacters"
        :key="char.id"
        :character="char"
        :index="index"
        :is-expanded="isSlotMounted && !!characterStore.searchQuery && expandedCharId === char.id"
        @open="openCardById(char.id)"
        @close="closeExpanded"
      />
    </div>

    <!-- Default State: Interactive Drag & Drop Grid -->
    <div
      v-show="characterStore.characters.length > 0 && !characterStore.searchQuery"
      ref="parentRef"
      class="character-card-container"
      @pointerdown.capture="handleCardPointerDown"
      @pointercancel.capture="draggedCharId = null"
    >
      <CharacterCard
        v-for="(char, index) in characters"
        :key="char.id"
        :character="char"
        :index="index"
        :is-expanded="isSlotMounted && !characterStore.searchQuery && expandedCharId === char.id"
        @open="openCardById(char.id)"
        @close="closeExpanded"
      />
    </div>

    <!-- Single Shared Backdrop (never tears down blur when navigating cards) -->
    <Teleport to="body">
      <Transition name="fade">
        <div v-if="isBackdropOpen" class="expanded-backdrop" @click.stop="closeExpanded">
          <button
            class="nav-btn prev-btn"
            :disabled="expandedIndex <= 0"
            @click.stop="navigateRelative(-1)"
          >
            &#10094;
          </button>

          <div id="expanded-card-slot" @click.stop></div>

          <button
            class="nav-btn next-btn"
            :disabled="expandedIndex >= activeList.length - 1"
            @click.stop="navigateRelative(1)"
          >
            &#10095;
          </button>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.roster-container {
  padding: 0;
}

.character-card-container {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  justify-content: flex-start;
  align-items: flex-start;
}

.w-full {
  width: 100%;
}

.empty-state {
  text-align: center;
  padding: 40px;
  color: #949ba4;
  border: 2px dashed #4e5058;
  border-radius: 8px;
}

/* Visual cue that dragging is disabled */
.is-filtered {
  opacity: 0.95;
}

.is-dragging {
  opacity: 0.5;
  transform: scale(1.05);
  box-shadow: 0 12px 24px rgba(0, 0, 0, 0.6);
  z-index: 100;
}

.expanded-backdrop {
  position: fixed;
  inset: 0;
  background-color: rgba(0, 0, 0, 0.7);
  backdrop-filter: blur(4px);
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
}

.nav-btn {
  background: rgba(0, 0, 0, 0.5);
  color: white;
  border: none;
  font-size: 2rem;
  padding: 1rem;
  cursor: pointer;
  border-radius: 8px;
  transition:
    background 0.2s ease,
    opacity 0.2s ease;
  margin: 0 1.5rem;
}

.nav-btn:hover:not(:disabled) {
  background: rgba(0, 0, 0, 0.8);
}

.nav-btn:disabled {
  opacity: 0.25;
  cursor: default;
}

.empty-legal-links {
  margin-top: 14px;
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  color: #6d6f78;
}

.empty-legal-links a {
  color: #949ba4;
  text-decoration: none;
  transition: color 0.15s ease;
}

.empty-legal-links a:hover {
  color: #dbdee1;
  text-decoration: underline;
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.2s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
