import type { Character } from './character'

export enum AppMode {
  Edit = 0,
  RankFinite = 1,
  Placement = 2,
  Endless = 3,
}

export interface TierConfig {
  label: string
  size: number
}

export interface AppSavePayload {
  appState: {
    rankingInProgress: boolean
    activeMode: AppMode
    lastRankMode?: AppMode | null
    maxSwissRounds?: number
  }
  characters: Character[]
  tierConfig: TierConfig[]
  metadata: {
    timestamp: number
    deviceId: string
  }
}

export interface ProfileMeta {
  id: string
  name: string
  characterCount: number
  previewImages: string[]
  createdAt: number
  updatedAt: number
  deletedAt?: number
}

export interface GistManifest {
  version: 2
  updatedAt: number
  deviceId: string
  activeProfileId: string
  profiles: Record<string, ProfileMeta>
}

export interface WorkspaceBackupPayload {
  type: 'mudae-ranker-workspace'
  version: 2
  exportedAt: number
  deviceId: string
  activeProfileId: string
  profiles: ProfileMeta[]
  saves: Record<string, AppSavePayload>
}

export const DEFAULT_TIER_CONFIG: TierConfig[] = [
  { label: '❤️', size: 15 },
  { label: '⭐', size: 30 },
  { label: '🔼', size: 50 },
  { label: '', size: -1 },
]
