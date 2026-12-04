<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useCharacterStore } from '@/stores/character'
import { useAlerts } from '@/composables/alerts'
import { extractMudaeCharId, stripBrackets, parseMudaeCharacterInput } from '@/utils/mudae'
import CharacterCard from './CharacterCard.vue'

const emit = defineEmits<{
  (e: 'close'): void
}>()

const characterStore = useCharacterStore()
const alerts = useAlerts()

// --- Mode Detection ---
const isQueueMode = computed(
  () => !characterStore.fixMergeTargetId && characterStore.pendingMerges.length > 0,
)

// --- Manual Mode State ---
const activeTab = ref<'merge' | 'url' | 'mmip'>('merge')
const urlInput = ref('')
const mmipNameInput = ref('')
const mergeSearch = ref('')
const copiedMmip = ref(false)

const targetChar = computed(() =>
  characterStore.fixMergeTargetId
    ? (characterStore.characters.find((c) => c.id === characterStore.fixMergeTargetId) ?? null)
    : null,
)

const targetMudaeId = computed(() => extractMudaeCharId(targetChar.value?.imageUrl))
const targetClearName = computed(() =>
  targetChar.value ? stripBrackets(targetChar.value.originalName) : '',
)
const mmipCommand = computed(() => `$mmip ${targetClearName.value}`)
const parsedPreviewName = computed(() => parseMudaeCharacterInput(urlInput.value))

// Auto-suggested duplicates for Path 3 (Smart Merge)
const smartCandidates = computed(() => {
  const c = targetChar.value
  if (!c) return []

  const myClear = stripBrackets(c.originalName).toLowerCase()
  const myFullLower = c.originalName.trim().toLowerCase()
  const myId = extractMudaeCharId(c.imageUrl)
  const query = mergeSearch.value.trim().toLowerCase()

  return characterStore.characters
    .filter((other) => other.id !== c.id)
    .map((other) => {
      const otherId = extractMudaeCharId(other.imageUrl)
      const sameCharId = Boolean(myId && otherId && myId === otherId)
      const sameFullName =
        Boolean(myFullLower) && other.originalName.trim().toLowerCase() === myFullLower
      const sameCleanedAndSeries =
        Boolean(myClear) &&
        c.series !== 'Unknown Series' &&
        other.series === c.series &&
        stripBrackets(other.originalName).toLowerCase() === myClear

      let score = 0
      if (sameCharId) score = 3
      else if (sameFullName) score = 2
      else if (sameCleanedAndSeries) score = 1

      return { char: other, score }
    })
    .filter(({ char, score }) => {
      if (query) {
        return (
          char.name.toLowerCase().includes(query) ||
          char.originalName.toLowerCase().includes(query) ||
          char.series.toLowerCase().includes(query)
        )
      }
      return score > 0
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 20)
})

watch(
  () => characterStore.fixMergeTargetId,
  (id) => {
    urlInput.value = ''
    mmipNameInput.value = ''
    mergeSearch.value = ''
    copiedMmip.value = false
    if (id) {
      activeTab.value = smartCandidates.value.length > 0 ? 'merge' : 'url'
    }
  },
  { immediate: true },
)

// --- Manual Mode Actions ---
const copyMmip = async () => {
  await navigator.clipboard.writeText(mmipCommand.value)
  copiedMmip.value = true
  setTimeout(() => (copiedMmip.value = false), 1800)
}

const commitManualName = (rawValue: string, fromUrl = false) => {
  if (!targetChar.value) return
  const parsed = fromUrl ? parseMudaeCharacterInput(rawValue) : rawValue.trim()
  if (!parsed) return

  if (characterStore.updateOriginalName(targetChar.value.id, parsed)) {
    alerts.showSuccess(`Updated original name to "${parsed}".`)
    emit('close')
  }
}

const commitManualMerge = (incomingId: string) => {
  if (!targetChar.value) return
  const incoming = characterStore.characters.find((c) => c.id === incomingId)
  if (characterStore.absorbCharacter(targetChar.value.id, incomingId)) {
    alerts.showSuccess(
      `Merged "${incoming?.originalName ?? 'duplicate'}" into ${targetChar.value.name}.`,
    )
    emit('close')
  }
}

// --- Auto-Proc Queue Mode ---
const currentSuggestion = computed(() => characterStore.pendingMerges[0] ?? null)

const queueExisting = computed(() =>
  currentSuggestion.value
    ? (characterStore.characters.find((c) => c.id === currentSuggestion.value!.existingId) ?? null)
    : null,
)

const queueIncoming = computed(() =>
  currentSuggestion.value
    ? (characterStore.characters.find((c) => c.id === currentSuggestion.value!.incomingId) ?? null)
    : null,
)

const reasonLabel = computed(() => {
  switch (currentSuggestion.value?.reason) {
    case 'likely-rename':
      return { text: 'Likely Rename (Same Mudae ID)', cls: 'badge-green' }
    case 'possible-bracket':
      return { text: 'Possible Bracket Change', cls: 'badge-blue' }
    case 'unsure':
      return { text: 'Unsure (Different Mudae IDs)', cls: 'badge-warn' }
    default:
      return { text: 'Suggested Merge', cls: 'badge-blue' }
  }
})

const handleQueueMerge = () => {
  if (!currentSuggestion.value || !queueIncoming.value) return
  const newName = queueIncoming.value.originalName
  characterStore.absorbCharacter(
    currentSuggestion.value.existingId,
    currentSuggestion.value.incomingId,
  )
  alerts.showSuccess(`Merged into "${newName}".`)
}

const handleQueueSkip = () => {
  if (!currentSuggestion.value) return
  characterStore.dismissSuggestedMerge(currentSuggestion.value.id)
}
</script>

<template>
  <!-- MODE A: AUTO-PROC FLANKED THUMBS QUEUE -->
  <div v-if="isQueueMode && queueExisting && queueIncoming" class="flanked-wrapper">
    <div class="card-slot">
      <span class="slot-tag keep">Keep Rank</span>
      <CharacterCard :character="queueExisting" :readonly="true" />
      <div class="slot-meta">
        <span>{{ queueExisting.series }}</span>
        <span class="stat-line">&mu; {{ queueExisting.mu.toFixed(1) }}</span>
      </div>
    </div>

    <div class="fix-modal">
      <div class="modal-header">
        <div class="header-top">
          <h3>🔀 Suggested Merge (1 / {{ characterStore.pendingMerges.length }})</h3>
          <button class="close-icon" @click="emit('close')">✕</button>
        </div>
        <span class="reason-badge" :class="reasonLabel.cls">{{ reasonLabel.text }}</span>
      </div>

      <div class="diff-box">
        <div><span class="diff-label">Old Name:</span> {{ queueExisting.originalName }}</div>
        <div><span class="diff-label">New Name:</span> {{ queueIncoming.originalName }}</div>
        <p class="diff-hint">
          Merging keeps the left card's rank, OpenSkill rating, custom name, and links while
          adopting the right card's fresh name &amp; image.
        </p>
      </div>

      <div class="queue-actions">
        <button class="btn primary" @click="handleQueueMerge">← Absorb &amp; Merge</button>
        <button class="btn secondary" @click="handleQueueSkip">Keep Both</button>
        <button class="btn ghost" @click="emit('close')">Dismiss All</button>
      </div>
    </div>

    <div class="card-slot">
      <span class="slot-tag incoming">New Import</span>
      <CharacterCard :character="queueIncoming" :readonly="true" />
      <div class="slot-meta">
        <span>{{ queueIncoming.series }}</span>
        <span class="stat-line">&mu; {{ queueIncoming.mu.toFixed(1) }}</span>
      </div>
    </div>
  </div>

  <!-- MODE B: MANUAL FIX / MERGE (THUMB + PANEL) -->
  <div v-else-if="targetChar" class="manual-wrapper">
    <div class="card-slot">
      <CharacterCard :character="targetChar" :readonly="true" />
      <div class="slot-meta">
        <span v-if="targetChar.originalName !== targetChar.name">
          {{ targetChar.originalName }}
        </span>
        <span>{{ targetChar.series }}</span>
      </div>
    </div>

    <div class="fix-modal">
      <div class="modal-header">
        <div class="header-top">
          <h3>🔧 Fix Name / Merge Duplicate</h3>
          <button class="close-icon" @click="emit('close')">✕</button>
        </div>
        <p class="subtitle">
          Fix renamed Mudae characters or absorb a newly imported duplicate without losing rank.
        </p>
      </div>

      <div class="tab-bar">
        <button :class="{ active: activeTab === 'merge' }" @click="activeTab = 'merge'">
          Smart Merge ({{ smartCandidates.length }})
        </button>
        <button :class="{ active: activeTab === 'url' }" @click="activeTab = 'url'">
          Mudae URL
        </button>
        <button :class="{ active: activeTab === 'mmip' }" @click="activeTab = 'mmip'">
          $mmip Helper
        </button>
      </div>

      <!-- Path 3: Smart Absorb -->
      <div v-if="activeTab === 'merge'" class="tab-body">
        <input
          v-model="mergeSearch"
          type="text"
          class="modal-input"
          placeholder="Search roster by name or series..."
        />
        <div v-if="smartCandidates.length === 0" class="empty-hint">
          No automatic duplicates found. Type above to search any character in your roster.
        </div>
        <div v-else class="candidate-list">
          <div
            v-for="{ char } in smartCandidates"
            :key="char.id"
            class="candidate-row"
            @click="commitManualMerge(char.id)"
          >
            <img :src="char.imageUrl" :alt="char.name" class="mini-thumb" />
            <div class="candidate-info">
              <span class="candidate-name">{{ char.originalName }}</span>
              <span class="candidate-series">{{ char.series }}</span>
            </div>
            <button class="btn primary btn-sm">Absorb</button>
          </div>
        </div>
      </div>

      <!-- Path 1: Paste Mudae URL -->
      <div v-else-if="activeTab === 'url'" class="tab-body">
        <a
          v-if="targetMudaeId"
          :href="`https://mudae.net/character/${targetMudaeId}`"
          target="_blank"
          rel="noopener noreferrer"
          class="btn secondary link-btn"
        >
          ↗ Open Character on mudae.net
        </a>
        <label class="field-label">Paste character page URL:</label>
        <input
          v-model="urlInput"
          type="text"
          class="modal-input"
          :placeholder="`https://mudae.net/character/${targetMudaeId}/...`"
          @keydown.enter="commitManualName(urlInput, true)"
        />
        <div v-if="parsedPreviewName" class="preview-line">
          Extracted name: <strong>{{ parsedPreviewName }}</strong>
        </div>
        <div v-if="urlInput && !parsedPreviewName" class="error-hint">
          Invalid Mudae character URL. Make sure it starts with
          <code>https://mudae.net/character/{{ targetMudaeId }}</code>
        </div>
        <button
          class="btn primary"
          :disabled="!parsedPreviewName"
          @click="commitManualName(urlInput, true)"
        >
          Save Original Name
        </button>
      </div>

      <!-- Path 2: Discord $mmip Helper -->
      <div v-else class="tab-body">
        <label class="field-label">1. Run this in Discord:</label>
        <div class="copy-row">
          <code class="cmd-box">{{ mmipCommand }}</code>
          <button class="btn secondary btn-sm" @click="copyMmip">
            {{ copiedMmip ? 'Copied!' : 'Copy' }}
          </button>
        </div>
        <label class="field-label"
          >2. Browse for the correct character and paste in the exact name returned by Mudae:</label
        >
        <input
          v-model="mmipNameInput"
          type="text"
          class="modal-input"
          placeholder="Exact character name..."
          @keydown.enter="commitManualName(mmipNameInput, false)"
        />
        <button
          class="btn primary"
          :disabled="!mmipNameInput.trim()"
          @click="commitManualName(mmipNameInput, false)"
        >
          Save Original Name
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.manual-wrapper,
.flanked-wrapper {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 20px;
  max-width: 96vw;
}

.card-slot {
  position: relative;
  width: clamp(205px, 18vw, 245px);
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.card-slot :deep(.character-card-thumb) {
  width: 100% !important;
  border-radius: 10px;
  border-color: #4e5058;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.6);
  pointer-events: none;
  cursor: default;
}

.card-slot :deep(.thumb-name) {
  font-size: 1rem;
  font-weight: 500;
  padding: 3px 6px;
}

.slot-tag {
  position: absolute;
  top: 8px;
  left: 8px;
  z-index: 2;
  font-size: 10px;
  font-weight: 700;
  padding: 3px 8px;
  border-radius: 10px;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.45);
}
.slot-tag.keep {
  background-color: #23a55a;
  color: white;
}
.slot-tag.incoming {
  background-color: #5865f2;
  color: white;
}

.slot-meta {
  width: 100%;
  box-sizing: border-box;
  background-color: rgba(30, 31, 34, 0.92);
  border: 1px solid #4e5058;
  border-radius: 6px;
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  font-size: 11px;
  color: #dbdee1;
  text-align: center;
}
.slot-meta span {
  max-width: 100%;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.fix-modal {
  background-color: #2b2d31;
  padding: 20px;
  border-radius: 8px;
  color: #dbdee1;
  width: min(480px, 92vw);
  max-height: 85vh;
  display: flex;
  flex-direction: column;
  gap: 14px;
  border: 1px solid #4e5058;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.6);
  box-sizing: border-box;
}

.stat-line {
  font-family: monospace;
}

.header-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 6px;
}

.header-top h3 {
  margin: 0;
  color: white;
}

.close-icon {
  background: transparent;
  border: none;
  color: #949ba4;
  font-size: 16px;
  cursor: pointer;
}
.close-icon:hover {
  color: white;
}

.subtitle {
  font-size: 13px;
  color: #949ba4;
  margin: 0;
}

.tab-bar {
  display: flex;
  gap: 4px;
  background-color: #1e1f22;
  padding: 4px;
  border-radius: 6px;
}

.tab-bar button {
  flex: 1;
  background: transparent;
  border: none;
  color: #949ba4;
  padding: 7px 6px;
  border-radius: 4px;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition:
    background-color 0.15s,
    color 0.15s;
}

.tab-bar button:hover {
  color: #dbdee1;
}

.tab-bar button.active {
  background-color: #5865f2;
  color: white;
}

.tab-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.field-label {
  font-size: 12px;
  color: #949ba4;
}

.modal-input {
  width: 100%;
  box-sizing: border-box;
  background-color: #1e1f22;
  border: 1px solid #4e5058;
  color: white;
  padding: 8px 12px;
  border-radius: 4px;
  font-family: inherit;
  font-size: 13px;
  outline: none;
}
.modal-input:focus {
  border-color: #5865f2;
}

.copy-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.cmd-box {
  flex: 1;
  background-color: #1e1f22;
  border: 1px solid #4e5058;
  padding: 8px 10px;
  border-radius: 4px;
  font-size: 12px;
  color: #00e5ff;
  overflow-x: auto;
}

.candidate-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 240px;
  overflow-y: auto;
  padding-right: 4px;
}

.candidate-row {
  display: flex;
  align-items: center;
  gap: 12px;
  background-color: #1e1f22;
  border: 1px solid transparent;
  padding: 8px 10px;
  border-radius: 6px;
  cursor: pointer;
  transition:
    background-color 0.15s,
    border-color 0.15s;
}

.candidate-row:hover {
  background-color: #232428;
  border-color: #4e5058;
}

.mini-thumb {
  width: 32px;
  height: 44px;
  object-fit: cover;
  border-radius: 4px;
  background: #2b2d31;
}

.candidate-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.candidate-name {
  font-weight: 600;
  color: white;
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.candidate-series {
  font-size: 12px;
  color: #949ba4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.reason-badge {
  display: inline-block;
  font-size: 11px;
  font-weight: 700;
  padding: 3px 8px;
  border-radius: 10px;
}
.badge-green {
  background-color: rgba(35, 165, 90, 0.2);
  color: #4ade80;
}
.badge-blue {
  background-color: rgba(88, 101, 242, 0.25);
  color: #93a0ff;
}
.badge-warn {
  background-color: rgba(240, 178, 50, 0.2);
  color: #facc15;
}

.diff-box {
  background-color: #1e1f22;
  padding: 12px;
  border-radius: 6px;
  font-size: 13px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.diff-label {
  color: #949ba4;
  margin-right: 4px;
}

.diff-hint,
.empty-hint,
.error-hint,
.preview-line {
  font-size: 12px;
  color: #949ba4;
  margin: 4px 0 0;
}

.queue-actions {
  display: flex;
  gap: 8px;
}

.btn {
  font-family: inherit;
  font-weight: 600;
  font-size: 13px;
  padding: 8px 14px;
  border-radius: 4px;
  border: none;
  cursor: pointer;
  white-space: nowrap;
  text-align: center;
  text-decoration: none;
}

.btn.primary {
  background-color: #5865f2;
  color: white;
}
.btn.primary:hover:not(:disabled) {
  background-color: #4752c4;
}
.btn.primary:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn.secondary {
  background-color: #4e5058;
  color: #dbdee1;
}
.btn.secondary:hover {
  background-color: #6d6f78;
}

.btn.ghost {
  background: transparent;
  color: #949ba4;
}
.btn.ghost:hover {
  color: white;
}

.btn-sm {
  padding: 6px 10px;
  font-size: 12px;
}

@media (max-width: 720px) {
  .manual-wrapper,
  .flanked-wrapper {
    flex-direction: column;
    align-items: center;
  }

  .card-slot {
    width: 140px;
  }
}
</style>
