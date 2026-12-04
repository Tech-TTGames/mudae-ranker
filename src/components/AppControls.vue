<script setup lang="ts">
import { ref, computed } from 'vue'
import { useCharacterStore } from '@/stores/character'
import { useRankStore } from '@/stores/rank'
import { useSyncStore } from '@/stores/sync'
import { useProfileStore } from '@/stores/profile'
import { useAlerts } from '@/composables/alerts'
import {
  generateExportNotesCommand,
  generateExportSortCommand,
  exportCharactersToJson,
  exportFullAppStateToJson,
  exportWorkspaceToJson,
  isWorkspaceBackup,
  isFullProfileBackup,
  slugifyFilename,
} from '@/utils/io'
import { AppMode } from '@/types/app'
import TierConfigModal from './TierConfigModal.vue'
import ProfileManagerModal from './ProfileManagerModal.vue'
import FixMergeModal from './FixMergeModal.vue'

const characterStore = useCharacterStore()
const rankStore = useRankStore()
const syncStore = useSyncStore()
const profileStore = useProfileStore()
const alerts = useAlerts()

// --- Local State ---
const showTierModal = ref(false)
const showProfileModal = ref(false)
const fileInputRef = ref<HTMLInputElement | null>(null)

// Computed helpers based on store state
const hasCharacters = computed(() => characterStore.characters.length > 0)
const flaggedCount = computed(() => characterStore.flaggedCharacters.length)
const isCloudConnected = computed(() => !!syncStore.githubToken)
const activeProfileName = computed(() => profileStore.activeProfile?.name || 'Main Roster')

const handleQuickSwitchProfile = async (profileId: string) => {
  if (profileId === profileStore.activeProfileId) return
  const target = profileStore.profiles.find((p) => p.id === profileId)
  if (!target) return
  await profileStore.switchProfile(profileId)
  alerts.showSuccess(`Switched to "${target.name}".`)
}

const handleQuickNewProfile = async () => {
  const name = await alerts.promptAction('Enter a name for your new profile:', 'New Profile')
  if (name && name.trim()) {
    await profileStore.createProfile(name.trim())
    alerts.showSuccess(`Created "${name.trim()}"!`)
  }
}

const handleStartPreRank = async () => {
  const activeCount = characterStore.unskippedCharacters.length
  if (activeCount < 2) {
    alerts.showError('You need at least 2 un-skipped characters to rank!')
    return
  }

  // Calculate estimated match counts using the exact math from the store
  const baseRounds = Math.ceil(Math.log2(activeCount))
  const quickMatches = Math.ceil((activeCount * Math.max(2, baseRounds)) / 2)
  const balancedMatches = Math.ceil((activeCount * Math.max(3, baseRounds + 1)) / 2)
  const thoroughMatches = Math.ceil((activeCount * Math.max(4, baseRounds + 3)) / 2)

  const options = {
    quick: `Quick (~${quickMatches} matches)`,
    balanced: `Balanced (~${balancedMatches} matches)`,
    thorough: `Thorough (~${thoroughMatches} matches)`,
  }

  const choice = await alerts.promptChoice(
    'Select ranking intensity. Higher intensity takes longer but is more accurate.',
    options,
    'Pre-Rank Intensity',
  )

  if (choice === 'quick' || choice === 'balanced' || choice === 'thorough') {
    rankStore.startRankMode(choice)
  }
}

// --- Unified Raw Data Ingestion (Supports Text, Character[], Full Profile, and Full Workspace) ---
const ingestRawString = async (rawText: string) => {
  try {
    let maybeJson: object | null = null
    try {
      const parsed: unknown = JSON.parse(rawText)
      if (parsed && typeof parsed === 'object') {
        maybeJson = parsed
      }
    } catch {
      // Not JSON; fall through to standard Mudae text parser
    }

    if (maybeJson) {
      if (isWorkspaceBackup(maybeJson)) {
        const confirmed = await alerts.confirmAction(
          `Restore full workspace backup containing ${maybeJson.profiles.length} profile(s)? This will replace your current local workspace.`,
          'Restore Workspace Backup',
        )
        if (confirmed) {
          await profileStore.importWorkspace(maybeJson)
          alerts.showSuccess(`Restored ${maybeJson.profiles.length} profile(s)!`)
        }
        return
      }

      if (isFullProfileBackup(maybeJson)) {
        if (hasCharacters.value) {
          const confirmed = await alerts.confirmAction(
            `Replace "${activeProfileName.value}" with this Full Profile backup (${maybeJson.characters?.length ?? 0} character(s), tiers & state)?`,
            'Restore Full Profile',
          )
          if (!confirmed) return
        }

        await profileStore.importFullProfile(maybeJson)
        alerts.showSuccess(`Restored profile into "${activeProfileName.value}"!`)
        return
      }
    }

    const importedCount = characterStore.parseInputField(rawText)
    if (importedCount === 0) {
      alerts.showWarning('No characters were found in the provided input.')
      return
    }
    await profileStore.persistActiveProfile()
    alerts.showSuccess(`Imported ${importedCount} character(s) successfully!`)
  } catch (error) {
    console.error(error)
    alerts.showError(
      error instanceof Error
        ? error.message
        : 'Failed to parse input data. Check the console for details.',
    )
  }
}

const handleParseInput = async () => {
  const inputData = await alerts.promptTextArea(
    'Paste a previous JSON export (Characters, Full Profile, or Workspace) or results from $mmi-s / $mmai-s here.\n\nSuggested commands: $mmi-s and then after importing order $mmai-s to add series data.',
    `Import into "${activeProfileName.value}"`,
    'Paste data here...',
  )

  if (inputData) {
    await ingestRawString(inputData)
  }
}

const triggerFileUpload = () => {
  fileInputRef.value?.click()
}

const handleFileSelected = async (event: Event) => {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return

  try {
    const text = await file.text()
    await ingestRawString(text)
  } finally {
    input.value = ''
  }
}

// --- Mass Actions ---
const handleMassSkip = (skip: boolean) => {
  if (flaggedCount.value === 0) {
    alerts.showError(
      `You must flag characters first to set them to ${skip ? 'Manual' : 'Auto'}-Rank.`,
    )
    return
  }

  const count = characterStore.massToggleSkip(skip)
  alerts.showSuccess(`Set ${count} characters to ${skip ? 'Manual' : 'Auto'}-Rank.`)
}

const handleMassEditNotes = async () => {
  const note = await alerts.promptAction(
    'Enter a note to apply to all target characters (leave blank to clear):',
    'Mass Edit Notes',
  )
  if (note !== null) {
    const count = characterStore.massEditNotes(note)
    alerts.showSuccess(`Updated notes for ${count} characters.`)
  }
}

const handleMassLink = async () => {
  if (flaggedCount.value === 0) {
    alerts.showError('You must flag characters first to link them.')
    return
  }

  const target = await alerts.promptAction(
    'Enter the EXACT character name to link these characters behind:',
    'Mass Link After',
  )
  if (target) {
    const count = characterStore.massLinkAfter(target)
    if (count > 0) alerts.showSuccess(`Linked ${count} characters after ${target}.`)
    else alerts.showWarning('Target character not found.')
  }
}

const handleMassInsert = () => {
  if (flaggedCount.value === 0) {
    alerts.showError('You must flag characters first to insert them into placement matches.')
    return
  }

  const targetCount = characterStore.bulkActionTargetList.length
  if (targetCount === 0) {
    alerts.showError('No characters found to insert into placement matches.')
    return
  }

  const started = rankStore.massInsert()
  if (started) {
    alerts.showSuccess(`Started placement matches for ${targetCount} character(s)!`)
  } else {
    alerts.showError('Failed to start placement matches. Check character list.')
  }
}

const handleMassTransfer = async () => {
  if (flaggedCount.value === 0) {
    alerts.showError('You must flag characters first to transfer them.')
    return
  }

  const otherProfiles = profileStore.profiles.filter((p) => p.id !== profileStore.activeProfileId)
  let targetChoice = '__NEW__'

  if (otherProfiles.length > 0) {
    const options: Record<string, string> = {}
    for (const p of otherProfiles) {
      options[p.id] = `${p.name} (${p.characterCount})`
    }
    options.__NEW__ = '➕ Create New Profile...'

    const picked = await alerts.promptChoice(
      `Choose a destination profile for ${flaggedCount.value} selected character(s):`,
      options,
      'Transfer to Profile',
    )
    if (!picked) return
    targetChoice = picked
  }

  let targetName = ''
  if (targetChoice === '__NEW__') {
    const newName = await alerts.promptAction(
      'Enter a name for the new destination profile:',
      'New Profile',
    )
    if (!newName || !newName.trim()) return
    targetName = newName.trim()
  } else {
    targetName = otherProfiles.find((p) => p.id === targetChoice)?.name || 'Profile'
  }

  const mode = await alerts.promptChoice(
    `How should ${flaggedCount.value} character(s) be transferred to "${targetName}"?`,
    {
      move: `Move (remove from "${activeProfileName.value}")`,
      copy: `Copy (keep in "${activeProfileName.value}")`,
    },
    'Transfer Mode',
  )
  if (mode !== 'move' && mode !== 'copy') return

  const result = await profileStore.transferFlaggedCharacters({
    targetProfileId: targetChoice === '__NEW__' ? null : targetChoice,
    newProfileName: targetChoice === '__NEW__' ? targetName : undefined,
    mode,
  })

  if (!result) return

  if (result.transferred === 0) {
    alerts.showWarning(
      `All ${result.skipped} selected character(s) already exist in "${result.targetName}".`,
    )
    return
  }

  const verb = mode === 'move' ? 'Moved' : 'Copied'
  const skippedSuffix =
    result.skipped > 0
      ? ` (${result.skipped} duplicate(s) skipped${mode === 'move' ? ' & left selected' : ''})`
      : ''
  alerts.showSuccess(
    `${verb} ${result.transferred} character(s) to "${result.targetName}"!${skippedSuffix}`,
  )
}

const handleDeleteSelected = async () => {
  const confirmed = await alerts.confirmAction(
    'Are you sure you want to delete all selected characters? This cannot be undone.',
    'Delete Selected',
  )
  if (confirmed) {
    characterStore.massDeleteFlagged()
    alerts.showSuccess('Selected characters deleted.')
  }
}

const handleResetMatchCounts = async () => {
  const confirmed = await alerts.confirmAction(
    'Are you sure you want to reset all match histories to 0? Their OpenSkill evaluations will remain unchanged.',
    'Reset Match Counts',
  )
  if (confirmed) {
    characterStore.massResetMatchCounts()
    rankStore.undoStack = []

    alerts.showSuccess('All match counts have been reset to 0.')
  }
}

// --- Export Flows ---
const handleExportCharactersJSON = () => {
  const slug = slugifyFilename(activeProfileName.value)
  exportCharactersToJson(characterStore.characters, `mudae-${slug}-characters.json`)
  alerts.showSuccess('Characters JSON downloaded!')
}

const handleExportFullProfileJSON = () => {
  const slug = slugifyFilename(activeProfileName.value)
  const persistedMode = rankStore.mode === AppMode.Placement ? AppMode.Edit : rankStore.mode
  const persistedLastMode =
    rankStore.lastRankMode === AppMode.Placement ? null : rankStore.lastRankMode
  const persistedInProgress = persistedMode !== AppMode.Edit || persistedLastMode !== null

  exportFullAppStateToJson(
    characterStore.characters,
    persistedMode,
    persistedInProgress,
    characterStore.tierConfig,
    syncStore.deviceId,
    `mudae-${slug}-full.json`,
    persistedLastMode,
    rankStore.maxSwissRounds,
  )
  alerts.showSuccess('Full Profile JSON downloaded!')
}

const handleExportWorkspaceJSON = async () => {
  try {
    const backup = await profileStore.exportWorkspace()
    const dateTag = new Date().toISOString().slice(0, 10)
    exportWorkspaceToJson(backup, `mudae-workspace-${dateTag}.json`)
    alerts.showSuccess(`Exported full workspace (${backup.profiles.length} profiles)!`)
  } catch (error: unknown) {
    console.error(error)
    alerts.showError(error instanceof Error ? error.message : 'Failed to export workspace backup.')
  }
}

const handleExportSort = async () => {
  const flagged = characterStore.flaggedCharacters
  const targetList = flagged.length > 0 ? flagged : characterStore.characters

  try {
    const output = generateExportSortCommand(targetList, flagged.length > 0)
    const wantsToCopy = await alerts.displayExportText(
      output,
      'Export Sort ($smp)',
      'Copy your $smp command(s).',
    )
    if (wantsToCopy) copyToClipboard(output)
  } catch (error: unknown) {
    alerts.showError(error instanceof Error ? error.message : String(error))
  }
}

const handleExportNotes = async () => {
  const flagged = characterStore.flaggedCharacters
  const targetList = flagged.length > 0 ? flagged : characterStore.characters

  try {
    const output = generateExportNotesCommand(targetList)
    const wantsToCopy = await alerts.displayExportText(
      output,
      'Export Notes ($note)',
      'Copy your $note command(s).',
    )
    if (wantsToCopy) copyToClipboard(output)
  } catch (error: unknown) {
    alerts.showError(error instanceof Error ? error.message : String(error))
  }
}

const copyToClipboard = (text: string) => {
  navigator.clipboard
    .writeText(text)
    .then(() => alerts.showSuccess('Copied to clipboard!'))
    .catch(() => alerts.showError('Failed to copy.'))
}

// --- System Actions ---
const handleReset = async () => {
  const confirmed = await alerts.confirmAction(
    `Are you sure you want to completely wipe the roster in "${activeProfileName.value}"? Other profiles will not be affected.`,
    '⚠️ Reset Active Profile',
  )
  if (confirmed) {
    rankStore.resetSessionState()
    characterStore.closeFixMerge()
    characterStore.characters = []
    await profileStore.persistActiveProfile()
    alerts.showSuccess(`"${activeProfileName.value}" roster reset.`)
  }
}

const toggleCloudSync = async () => {
  if (isCloudConnected.value) {
    const confirmed = await alerts.confirmAction('Disconnect from GitHub Cloud Sync?', 'Disconnect')
    if (confirmed) {
      syncStore.clearCredentials()
      alerts.showSuccess('Disconnected from Cloud.')
    }
  } else {
    await profileStore.persistActiveProfile()
    syncStore.redirectToGitHub()
  }
}
</script>

<template>
  <div class="controls-container" :inert="!profileStore.isReady">
    <!-- IO / Parsing Group -->
    <div class="dropdown">
      <button class="btn parse-btn">📥 Import ▾</button>
      <div class="dropdown-content">
        <button @click="handleParseInput">📋 Paste Text / JSON</button>
        <button @click="triggerFileUpload">📂 Upload JSON / TXT File</button>
      </div>
    </div>
    <input
      ref="fileInputRef"
      type="file"
      accept=".json,.txt"
      style="display: none"
      @change="handleFileSelected"
    />

    <!-- Ranking Dropdown -->
    <div class="dropdown">
      <button class="btn rank-btn" :disabled="!hasCharacters">⚔️ Ranking ▾</button>
      <div class="dropdown-content">
        <button :disabled="!hasCharacters" @click="handleStartPreRank">Pre-Rank (Finite)</button>
        <button
          :disabled="!hasCharacters || !rankStore.isRankingInProgress"
          @click="rankStore.resumeRankMode()"
        >
          Resume Ranking
        </button>
        <button :disabled="!hasCharacters" @click="rankStore.startEndlessRank()">
          ∞ Endless Rank
        </button>
      </div>
    </div>

    <button
      class="btn secondary"
      :class="{ 'btn-active-cyan': characterStore.isFlagMode }"
      @click="characterStore.isFlagMode = !characterStore.isFlagMode"
    >
      {{ characterStore.isFlagMode ? '🚩 Flagging Mode' : '🖱️ Interactive Mode' }}
    </button>

    <!-- Mass Actions Dropdown -->
    <div class="dropdown">
      <button class="btn secondary" :disabled="!hasCharacters">📦 Mass Actions ▾</button>
      <div class="dropdown-content">
        <button :disabled="flaggedCount === 0" @click="handleMassInsert">
          📥 Mass Insert (Placement Matches)
        </button>
        <button @click="handleMassEditNotes">✏️ Edit Local Notes</button>
        <button @click="showTierModal = true">📊 Auto-Stratify Notes</button>
        <button :disabled="flaggedCount === 0" @click="handleMassSkip(true)">
          ⏭️ Set to Manual Rank
        </button>
        <button :disabled="flaggedCount === 0" @click="handleMassSkip(false)">
          ⏪ Set to Auto-Rank
        </button>
        <button :disabled="flaggedCount === 0" @click="handleMassLink">🔗 Mass Follow-Me</button>
        <button :disabled="flaggedCount === 0" @click="handleMassTransfer">
          🗂️ Transfer to Profile...
        </button>
        <hr class="dropdown-divider" />
        <button @click="characterStore.massFlagVisible()">👁️ Flag All Visible</button>
        <button :disabled="flaggedCount === 0" @click="characterStore.clearAllFlags()">
          ❌ Clear Selection
        </button>
        <button class="text-danger" @click="handleResetMatchCounts">
          🔄 Reset All Match Counts
        </button>
        <button :disabled="flaggedCount === 0" class="text-danger" @click="handleDeleteSelected">
          🗑️ Delete Selected
        </button>
      </div>
    </div>

    <!-- Selection Indicator -->
    <span v-if="flaggedCount > 0" class="selection-indicator"> {{ flaggedCount }} Selected </span>

    <!-- View & Exports Dropdown -->
    <div class="dropdown">
      <button class="btn secondary">📤 Exports ▾</button>
      <div class="dropdown-content export-dropdown">
        <button :disabled="!hasCharacters" @click="handleExportSort">🔀 Export Sort ($smp)</button>
        <button :disabled="!hasCharacters" @click="handleExportNotes">
          📝 Export Notes ($note)
        </button>
        <hr class="dropdown-divider" />
        <button :disabled="!hasCharacters" @click="handleExportCharactersJSON">
          📄 Characters JSON (Roster Only)
        </button>
        <button @click="handleExportFullProfileJSON">📦 Full Profile JSON (+ Tiers & State)</button>
        <button @click="handleExportWorkspaceJSON">🗄️ Full Workspace Backup (All Profiles)</button>
      </div>
    </div>

    <div class="search-wrapper">
      <input
        type="text"
        v-model="characterStore.searchQuery"
        class="search-input"
        placeholder="Search roster..."
      />
      <button
        v-if="characterStore.searchQuery"
        class="search-clear-btn"
        title="Clear search"
        @click="characterStore.searchQuery = ''"
      >
        ✕
      </button>
    </div>

    <!-- System Actions -->
    <div class="control-group system-group">
      <!-- Profile Switcher Dropdown -->
      <div class="dropdown">
        <button class="btn primary" title="Switch or Manage Profiles">
          🗂️ {{ activeProfileName }} ({{ characterStore.characters.length }}) ▾
        </button>
        <div class="dropdown-content profile-dropdown">
          <button
            v-for="p in profileStore.profiles"
            :key="p.id"
            :class="{ 'active-profile-item': p.id === profileStore.activeProfileId }"
            @click="handleQuickSwitchProfile(p.id)"
          >
            <span>{{ p.id === profileStore.activeProfileId ? '● ' : '' }}{{ p.name }}</span>
            <span class="profile-count">{{ p.characterCount }}</span>
          </button>
          <hr class="dropdown-divider" />
          <button @click="handleQuickNewProfile">➕ Quick New Profile</button>
          <button @click="showProfileModal = true">⚙️ Manage Profiles...</button>
        </div>
      </div>
      <button
        class="btn sync-btn"
        :class="{ connected: isCloudConnected, disconnected: !isCloudConnected }"
        :disabled="syncStore.isSyncing"
        @click="toggleCloudSync"
        :title="isCloudConnected ? 'Disconnect GitHub Sync' : 'Connect to GitHub Gist'"
      >
        {{
          syncStore.isSyncing
            ? '🔄 Syncing...'
            : isCloudConnected
              ? '🟢 Cloud Connected'
              : '⚪ Local Save'
        }}
      </button>

      <button class="btn danger-btn" @click="handleReset">⚠️ Reset</button>
    </div>
  </div>

  <div v-if="showTierModal" class="modal-overlay" @click.self="showTierModal = false">
    <TierConfigModal @close="showTierModal = false" />
  </div>

  <div v-if="showProfileModal" class="modal-overlay" @click.self="showProfileModal = false">
    <ProfileManagerModal @close="showProfileModal = false" />
  </div>

  <div
    v-if="characterStore.isFixMergeOpen"
    class="modal-overlay"
    @click.self="characterStore.closeFixMerge()"
  >
    <FixMergeModal @close="characterStore.closeFixMerge()" />
  </div>
</template>

<style scoped>
.controls-container {
  position: sticky;
  top: 8px;
  z-index: 500;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  background-color: rgba(30, 31, 34, 0.9);
  backdrop-filter: blur(10px);
  border: 1px solid rgba(255, 255, 255, 0.08);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
  padding: 12px 16px;
  border-radius: 8px;
  gap: 12px;
  margin-bottom: 20px;
}

.controls-container[inert] {
  opacity: 0.6;
  pointer-events: none;
}

.control-group {
  display: flex;
  align-items: center;
  gap: 8px;
}

.system-group {
  margin-left: auto;
}

.btn {
  font-family: inherit;
  font-weight: 600;
  font-size: 13px;
  padding: 8px 14px;
  border-radius: 4px;
  border: none;
  cursor: pointer;
  transition:
    background-color 0.2s,
    transform 0.1s;
  white-space: nowrap;
}

.btn:active:not(:disabled) {
  transform: translateY(1px);
}
.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn.primary {
  background-color: #5865f2;
  color: white;
}
.btn.primary:hover:not(:disabled) {
  background-color: #4752c4;
}

.btn.secondary {
  background-color: #4e5058;
  color: white;
}
.btn.secondary:hover:not(:disabled) {
  background-color: #6d6f78;
}

.btn.rank-btn,
.btn.parse-btn {
  background-color: #23a559;
  color: white;
}
.btn.rank-btn:hover:not(:disabled),
.btn.parse-btn:hover:not(:disabled) {
  background-color: #1a7c43;
}

.btn.danger-btn {
  background-color: #da373c;
  color: white;
}
.btn.danger-btn:hover:not(:disabled) {
  background-color: #a1282a;
}

.btn.sync-btn {
  border: 1px solid transparent;
}
.btn.sync-btn.connected {
  background-color: rgba(35, 165, 89, 0.15);
  color: #23a559;
  border-color: #23a559;
}
.btn.sync-btn.disconnected {
  background-color: rgba(148, 155, 164, 0.1);
  color: #949ba4;
  border-color: #4e5058;
}

.btn.btn-active-cyan {
  background-color: #00b0f4;
  color: white;
}
.btn.btn-active-cyan:hover:not(:disabled) {
  background-color: #008ebf;
}

.dropdown {
  position: relative;
  display: inline-block;
}

.dropdown-content {
  display: none;
  position: absolute;
  background-color: #2b2d31;
  min-width: 200px;
  box-shadow: 0 8px 16px 0 rgba(0, 0, 0, 0.4);
  border-radius: 6px;
  padding: 6px;
  z-index: 100;
  top: 100%;
  left: 0;
  margin-top: 4px;
  border: 1px solid #1e1f22;
}

.profile-dropdown {
  min-width: 240px;
  left: auto;
  right: 0;
}

.export-dropdown {
  min-width: 250px;
}

.dropdown:hover .dropdown-content {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dropdown-content button {
  background: transparent;
  color: #dbdee1;
  border: none;
  padding: 8px 12px;
  text-align: left;
  border-radius: 4px;
  cursor: pointer;
  font-size: 13px;
  transition: background 0.1s;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  white-space: nowrap;
}

.dropdown-content button:hover:not(:disabled) {
  background-color: #404249;
}

.dropdown-content button:disabled {
  color: #80848e;
  cursor: not-allowed;
}

.active-profile-item {
  color: #fff !important;
  font-weight: 600;
  background-color: rgba(88, 101, 242, 0.2) !important;
}

.profile-count {
  font-size: 11px;
  color: #949ba4;
  background: #1e1f22;
  padding: 1px 6px;
  border-radius: 8px;
}

.dropdown-content::before {
  content: '';
  position: absolute;
  top: -10px;
  left: 0;
  width: 100%;
  height: 10px;
  background: transparent;
}

.text-danger {
  color: #fa777c !important;
}
.text-danger:hover:not(:disabled) {
  background-color: rgba(218, 55, 60, 0.15) !important;
}

.dropdown-divider {
  border: none;
  border-top: 1px solid #4e5058;
  margin: 4px 0;
}

.selection-indicator {
  background-color: #5865f2;
  color: white;
  font-size: 12px;
  font-weight: bold;
  padding: 4px 8px;
  border-radius: 12px;
}

.modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  width: 100vw;
  height: 100vh;
  background: rgba(0, 0, 0, 0.6);
  display: flex;
  justify-content: center;
  align-items: center;
  z-index: 9999;
}

.search-input {
  width: 100%;
  box-sizing: border-box;
  background-color: #1e1f22;
  color: #dbdee1;
  border: 1px solid #4e5058;
  border-radius: 4px;
  padding: 8px 28px 8px 12px;
  font-size: 13px;
  outline: none;
  min-width: 220px;
  font-family: inherit;
}

.search-input:focus {
  border-color: #5865f2;
}

.search-wrapper {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: 1 1 220px;
  max-width: 420px;
}

.search-wrapper .search-input {
  padding-right: 28px;
}

.search-clear-btn {
  position: absolute;
  right: 6px;
  background: transparent;
  border: none;
  color: #949ba4;
  cursor: pointer;
  font-size: 12px;
  padding: 2px 4px;
  line-height: 1;
}

.search-clear-btn:hover {
  color: #fff;
}
</style>
