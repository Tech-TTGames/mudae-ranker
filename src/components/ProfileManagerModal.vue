<script setup lang="ts">
import { ref } from 'vue'
import { useProfileStore } from '@/stores/profile'
import { useAlerts } from '@/composables/alerts'
import type { ProfileMeta } from '@/types/app'

const emit = defineEmits<{
  (e: 'close'): void
}>()

const profileStore = useProfileStore()
const alerts = useAlerts()

const newProfileName = ref('')
const editingId = ref<string | null>(null)
const editingName = ref('')

const formatDate = (ts: number) => {
  return new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

const handleCreate = async () => {
  const name = newProfileName.value.trim() || `Profile ${profileStore.profiles.length + 1}`
  await profileStore.createProfile(name)
  newProfileName.value = ''
  alerts.showSuccess(`Created and switched to "${name}"!`)
}

const handleSwitch = async (profile: ProfileMeta) => {
  if (profile.id === profileStore.activeProfileId) return
  await profileStore.switchProfile(profile.id)
  alerts.showSuccess(`Switched to "${profile.name}".`)
  emit('close')
}

const startRename = (profile: ProfileMeta) => {
  editingId.value = profile.id
  editingName.value = profile.name
}

const commitRename = async (profileId: string) => {
  if (editingId.value !== profileId) return
  const trimmed = editingName.value.trim()
  const original = profileStore.profiles.find((p) => p.id === profileId)?.name
  editingId.value = null

  if (trimmed && trimmed !== original) {
    await profileStore.renameProfile(profileId, trimmed)
    alerts.showSuccess('Profile renamed.')
  }
}

const handleDuplicate = async (profile: ProfileMeta) => {
  const copy = await profileStore.duplicateProfile(profile.id)
  if (copy) {
    alerts.showSuccess(`Duplicated as "${copy.name}"!`)
  }
}

const handleDelete = async (profile: ProfileMeta) => {
  const warning =
    profileStore.profiles.length === 1
      ? `Delete "${profile.name}"? Since this is your only profile, a fresh empty profile will be created.`
      : `Are you sure you want to permanently delete "${profile.name}" (${profile.characterCount} characters)?`

  const confirmed = await alerts.confirmAction(warning, 'Delete Profile')
  if (confirmed) {
    await profileStore.deleteProfile(profile.id)
    alerts.showSuccess(`Deleted "${profile.name}".`)
  }
}
</script>

<template>
  <div class="profile-modal">
    <div class="modal-header">
      <div class="header-top">
        <h3>🗂️ Manage Profiles</h3>
        <button class="close-icon" @click="emit('close')">✕</button>
      </div>
      <p class="subtitle">
        Each profile maintains its own isolated roster, OpenSkill ratings, and tier configuration.
      </p>
    </div>

    <div class="create-bar">
      <input
        v-model="newProfileName"
        type="text"
        class="profile-input"
        placeholder="New profile name (e.g. Server A, Waifus, Husbandos)..."
        @keydown.enter="handleCreate"
      />
      <button class="btn primary" @click="handleCreate">➕ New Profile</button>
    </div>

    <div class="profile-list">
      <div
        v-for="profile in profileStore.profiles"
        :key="profile.id"
        class="profile-row"
        :class="{ active: profile.id === profileStore.activeProfileId }"
        role="button"
        tabindex="0"
        :aria-current="profile.id === profileStore.activeProfileId ? 'true' : undefined"
        @click="handleSwitch(profile)"
        @keydown.enter.self="handleSwitch(profile)"
        @keydown.space.self.prevent="handleSwitch(profile)"
      >
        <div class="preview-stack">
          <template v-if="profile.previewImages.length > 0">
            <img
              v-for="(img, idx) in profile.previewImages"
              :key="idx"
              :src="img"
              alt=""
              class="preview-avatar"
            />
          </template>
          <div v-else class="empty-avatar">∅</div>
        </div>

        <div class="profile-info" @click.stop v-if="editingId === profile.id">
          <input
            v-model="editingName"
            type="text"
            class="profile-input rename-input"
            @keydown.enter="commitRename(profile.id)"
            @keydown.esc="editingId = null"
            @blur="commitRename(profile.id)"
            autofocus
          />
        </div>
        <div v-else class="profile-info">
          <div class="profile-title-line">
            <span class="profile-name">{{ profile.name }}</span>
            <span v-if="profile.id === profileStore.activeProfileId" class="active-badge">
              ACTIVE
            </span>
          </div>
          <span class="profile-meta">
            {{ profile.characterCount }} characters • Updated {{ formatDate(profile.updatedAt) }}
          </span>
        </div>

        <div class="profile-actions" @click.stop>
          <button class="icon-btn" title="Rename Profile" @click="startRename(profile)">✏️</button>
          <button class="icon-btn" title="Duplicate Profile" @click="handleDuplicate(profile)">
            📋
          </button>
          <button class="icon-btn danger" title="Delete Profile" @click="handleDelete(profile)">
            ✕
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.profile-modal {
  background-color: #2b2d31;
  padding: 20px;
  border-radius: 8px;
  color: #dbdee1;
  width: min(580px, 92vw);
  max-height: 85vh;
  display: flex;
  flex-direction: column;
  border: 1px solid #4e5058;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.6);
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
  margin-bottom: 16px;
}

.create-bar {
  display: flex;
  gap: 8px;
  margin-bottom: 16px;
}

.profile-input {
  flex: 1;
  background-color: #1e1f22;
  border: 1px solid #4e5058;
  color: white;
  padding: 8px 12px;
  border-radius: 4px;
  font-family: inherit;
  font-size: 13px;
  outline: none;
}
.profile-input:focus {
  border-color: #5865f2;
}

.profile-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow-y: auto;
  padding-right: 4px;
}

.profile-row {
  display: flex;
  align-items: center;
  gap: 12px;
  background-color: #1e1f22;
  border: 1px solid transparent;
  padding: 10px 12px;
  border-radius: 6px;
  cursor: pointer;
  transition:
    background-color 0.15s,
    border-color 0.15s;
}

.profile-row:hover {
  background-color: #232428;
  border-color: #4e5058;
}

.profile-row:focus-visible {
  outline: 2px solid #5865f2;
  outline-offset: 1px;
}

.profile-row.active {
  border-color: #5865f2;
  background-color: rgba(88, 101, 242, 0.1);
}

.preview-stack {
  display: flex;
  align-items: center;
  min-width: 68px;
}

.preview-avatar {
  width: 32px;
  height: 44px;
  object-fit: cover;
  border-radius: 4px;
  border: 1px solid #2b2d31;
  margin-left: -10px;
  background: #2b2d31;
}
.preview-avatar:first-child {
  margin-left: 0;
}

.empty-avatar {
  width: 32px;
  height: 44px;
  border-radius: 4px;
  background-color: #2b2d31;
  color: #80848e;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
}

.profile-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.profile-title-line {
  display: flex;
  align-items: center;
  gap: 8px;
}

.profile-name {
  font-weight: 600;
  color: white;
  font-size: 14px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.active-badge {
  background-color: #5865f2;
  color: white;
  font-size: 10px;
  font-weight: 700;
  padding: 2px 6px;
  border-radius: 10px;
}

.profile-meta {
  font-size: 12px;
  color: #949ba4;
}

.profile-actions {
  display: flex;
  gap: 4px;
}

.icon-btn {
  background-color: #2b2d31;
  border: 1px solid #4e5058;
  color: #dbdee1;
  border-radius: 4px;
  width: 30px;
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  font-size: 13px;
  line-height: 1;
  padding: 0;
  transition:
    background-color 0.15s,
    border-color 0.15s,
    color 0.15s;
}

.icon-btn:hover {
  background-color: #404249;
}

.icon-btn.danger:hover {
  background-color: rgba(218, 55, 60, 0.2);
  border-color: #da373c;
  color: #fa777c;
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
}
.btn.primary {
  background-color: #5865f2;
  color: white;
}
.btn.primary:hover {
  background-color: #4752c4;
}
</style>
