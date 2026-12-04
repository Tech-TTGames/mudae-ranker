import { rating } from 'openskill'
import { CHARACTER_KEYS, type Character } from '@/types/character'
import type { AppSavePayload, TierConfig, WorkspaceBackupPayload } from '@/types/app'
import { AppMode } from '@/types/app'
import { stripBrackets } from './mudae'

/**
 * Strips out unapproved properties (like legacy keys or derived objects)
 * by returning a new object strictly matching the provided keys.
 */
export function pickKeys<T, K extends keyof T>(obj: T, keys: readonly K[]): Pick<T, K> {
  const result = {} as Pick<T, K>

  keys.forEach((key) => {
    if (obj[key] !== undefined) {
      result[key] = obj[key]
    }
  })

  return result
}

export function isWorkspaceBackup(data: unknown): data is WorkspaceBackupPayload {
  if (typeof data !== 'object' || data === null) return false
  const candidate = data as Partial<WorkspaceBackupPayload>

  if (
    candidate.type !== 'mudae-ranker-workspace' ||
    !Array.isArray(candidate.profiles) ||
    typeof candidate.saves !== 'object' ||
    candidate.saves === null ||
    Array.isArray(candidate.saves)
  ) {
    return false
  }

  return candidate.profiles.every(
    (meta) =>
      typeof meta === 'object' &&
      meta !== null &&
      typeof meta.id === 'string' &&
      meta.id.trim() !== '' &&
      typeof meta.name === 'string' &&
      typeof meta.characterCount === 'number' &&
      Array.isArray(meta.previewImages) &&
      typeof meta.createdAt === 'number' &&
      typeof meta.updatedAt === 'number',
  )
}

export function isFullProfileBackup(data: unknown): data is Partial<AppSavePayload> {
  return (
    typeof data === 'object' &&
    data !== null &&
    !Array.isArray(data) &&
    !isWorkspaceBackup(data) &&
    Array.isArray((data as Partial<AppSavePayload>).characters) &&
    ('tierConfig' in data || 'appState' in data)
  )
}

/**
 * PARSE & IMPORT
 * Parses JSON into a WorkspaceBackupPayload, AppSavePayload, or Character[],
 * or cleans raw Mudae Discord text into Characters.
 */
export function parseImportData(
  rawData: string,
  isMerge = false,
): WorkspaceBackupPayload | Partial<AppSavePayload> | Character[] {
  // 1. Attempt JSON Parse First
  try {
    const parsed = JSON.parse(rawData)

    if (isWorkspaceBackup(parsed)) {
      return parsed
    } else if (Array.isArray(parsed)) {
      return parsed as Character[]
    } else if (parsed && Array.isArray(parsed.characters)) {
      return parsed as Partial<AppSavePayload>
    }
  } catch {
    // Fall through to plain text parsing
  }

  // 2. Mudae Discord Text Cleanup
  let initialText = rawData
    .replace(/\r\n?/g, '\n')
    .replace(/\n\n+/g, '\n')
    .replace(/\u200b/g, '')
  initialText = initialText.replace(
    /\[([1-9]|1[0-2]):([0-5][0-9]) [AP]M] BOTMuda(e|maid)( \d+)?: /gi,
    '',
  )
  initialText = initialText.replace(
    /Muda(e|maid \d+)BOTToday at ([1-9]|1[0-2]):([0-5][0-9]) [AP]M/gi,
    '',
  )
  initialText = initialText.replace(/<(https?:\/\/[^>]+)>/gi, '$1')

  // Line-by-line parse (avoids splitting on literal '$' in names/notes/series)
  // Supports all Mudae $numberseparator modes (1..7 + locale defaults):
  // none (1000000), comma (1,000,000), dot (1.000.000), space (U+0020),
  // narrow no-break space (U+202F), no-break/thin spaces, and apostrophes.
  const MUDAE_NUM = String.raw`(?:\d{1,3}(?:[.,'\u2019 \u00a0\u2009\u202f]\d{3})+|\d+)`
  const SERIES_DASH_HEADER_RE = new RegExp(String.raw`^(.+)\s+-\s+${MUDAE_NUM}/${MUDAE_NUM}$`)
  const SERIES_SPACE_HEADER_RE = new RegExp(
    String.raw`^(.+?)(?:\t|\s{2,})${MUDAE_NUM}/${MUDAE_NUM}$`,
  )
  let currentSeries = 'Unknown Series'
  const parsedEntries: Array<{ seriesName: string; rawLine: string }> = []

  for (const rawLine of initialText.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue

    const isCharacterLine = line.includes(' - https:') || line.includes(' | ')
    if (!isCharacterLine) {
      const headerMatch = line.match(SERIES_DASH_HEADER_RE) ?? line.match(SERIES_SPACE_HEADER_RE)
      if (headerMatch?.[1]) {
        currentSeries = headerMatch[1].trim()
        continue
      }
    }

    parsedEntries.push({ seriesName: currentSeries, rawLine: line })
  }

  // Order Preservation Tracking
  const shouldSeedRanks = !isMerge
  const totalCharactersToImport = parsedEntries.length
  const extractedCharacters: Character[] = []

  parsedEntries.forEach(({ seriesName, rawLine: cString }, globalImportIndex) => {
    const imageURLIndex = cString.lastIndexOf(' - https:')
    let characterImage = ''
    let nameAndNotePart = cString

    if (imageURLIndex > 0) {
      characterImage = cString.substring(imageURLIndex + 3).trim()
      nameAndNotePart = cString.substring(0, imageURLIndex).trim()
    }

    let noteText = ''
    const firstPipeIndex = nameAndNotePart.indexOf(' | ')
    if (firstPipeIndex !== -1) {
      noteText = nameAndNotePart.substring(firstPipeIndex + 3).trim()
      nameAndNotePart = nameAndNotePart.substring(0, firstPipeIndex).trim()
    }

    const originalName = nameAndNotePart
    const characterName = stripBrackets(originalName) || originalName

    const MAX_SPREAD = 10.0
    const normalizedPosition =
      totalCharactersToImport > 1
        ? ((totalCharactersToImport - 1 - globalImportIndex) / (totalCharactersToImport - 1)) * 2 -
          1
        : 0

    const rankOffset = shouldSeedRanks ? normalizedPosition * MAX_SPREAD : 0
    const startingMu = 25.0 + rankOffset
    const startingSigma = shouldSeedRanks ? 2.0 : 8.333
    const defaultRating = rating({ mu: startingMu, sigma: startingSigma })

    extractedCharacters.push({
      id: crypto.randomUUID(),
      name: characterName,
      originalName: originalName,
      minimizedName: originalName.toLowerCase().replace(/[^a-z0-9]/g, ''),
      series: seriesName,
      imageUrl: characterImage,
      note: noteText,
      skip: false,
      flag: false,
      linkedTo: '',
      totalMatches: 0,
      endlessMatches: 0,
      placementMatchesLeft: 5,
      mu: startingMu,
      sigma: startingSigma,
      osRating: defaultRating,
    })
  })

  return extractedCharacters
}

export function slugifyFilename(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'profile'
  )
}

/**
 * Helper to trigger a browser file download for any JSON blob.
 */
export function downloadJsonFile(data: unknown, filename: string) {
  const dataStr = JSON.stringify(data, null, 2)
  const blob = new Blob([dataStr], { type: 'application/json' })
  const url = URL.createObjectURL(blob)

  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()

  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/**
 * TIER 1: SIMPLIFIED CHARACTERS EXPORT
 * Serializes a sanitized Character[] array only.
 */
export function exportCharactersToJson(
  characters: Character[],
  filename = 'mudae-characters.json',
) {
  const sanitized = characters.map((c) => pickKeys(c, CHARACTER_KEYS))
  downloadJsonFile(sanitized, filename)
}

/**
 * TIER 2: FULL PROFILE EXPORT
 * Serializes the full active profile save payload (appState, sanitized characters, tierConfig, metadata).
 */
export function exportFullAppStateToJson(
  characters: Character[],
  activeMode: AppMode,
  rankingInProgress: boolean,
  tierConfig: TierConfig[],
  deviceId: string,
  filename = 'mudae-profile-export.json',
  lastRankMode: AppMode | null = null,
  maxSwissRounds?: number,
) {
  const exportData: AppSavePayload = {
    appState: {
      rankingInProgress,
      activeMode,
      lastRankMode,
      maxSwissRounds,
    },
    characters: characters.map((c) => pickKeys(c, CHARACTER_KEYS)),
    tierConfig,
    metadata: {
      timestamp: Date.now(),
      deviceId,
    },
  }

  downloadJsonFile(exportData, filename)
}

/**
 * TIER 3: FULL WORKSPACE EXPORT
 * Serializes every profile and save in IndexedDB into a single master backup JSON.
 */
export function exportWorkspaceToJson(
  workspace: WorkspaceBackupPayload,
  filename = 'mudae-workspace-backup.json',
) {
  downloadJsonFile(workspace, filename)
}

/**
 * MUDAE EXPORT: SORT COMMAND ($smp)
 * Generates the paginated $smp strings based on Discord's 2000-character limit.
 */
export function generateExportSortCommand(targetList: Character[], hasFlagged: boolean): string {
  const total = targetList.length

  if (total === 0) throw new Error('No characters available to export.')

  const firstChar = targetList[0]
  if (!firstChar || firstChar.originalName === undefined) {
    throw new Error("Looks like your characters don't have original names stored.")
  }

  // Ensure they are strictly sorted by rating
  const sortedList = [...targetList].sort((a, b) => {
    const diff = b.mu - a.mu
    if (Math.abs(diff) < 1e-12) {
      return a.originalName.localeCompare(b.originalName)
    }
    return diff
  })

  let output = ''

  // If we are exporting the entire list, we optionally append a $fm command at the top
  if (!hasFlagged) {
    output += `$fm ${sortedList[0]!.originalName}\n\n`
  }

  if (total > 1) {
    const MAX_DISCORD_LENGTH = 2000
    let currentChunk = `$smp ${sortedList[0]!.originalName}`

    for (let i = 1; i < total; i++) {
      const currentChar = sortedList[i]
      if (!currentChar) continue
      const nextAddition = `$${currentChar.originalName}`

      if (currentChunk.length + nextAddition.length > MAX_DISCORD_LENGTH) {
        output += currentChunk + '\n\n'
        const prevChar = sortedList[i - 1]
        currentChunk = `$smp ${prevChar?.originalName ?? ''}${nextAddition}`
      } else {
        currentChunk += nextAddition
      }
    }

    const lastChar = sortedList[total - 1]
    if (currentChunk !== `$smp ${lastChar?.originalName ?? ''}`) {
      output += currentChunk + '\n\n'
    }
  } else if (hasFlagged && total === 1) {
    throw new Error('You need at least 2 characters selected to generate a differential sort.')
  }

  return output.trim()
}

/**
 * MUDAE EXPORT: NOTES COMMAND ($note)
 * Groups characters by note and paginates strings based on Discord's 2000-character limit.
 */
export function generateExportNotesCommand(targetList: Character[]): string {
  if (targetList.length === 0) throw new Error('No characters available to export.')

  const noteGroups: Record<string, string[]> = {}
  targetList.forEach((c) => {
    const rawNote = (c.note || '').trim()
    const note = rawNote.replace(/\$/g, '＄')
    if (note !== '') {
      if (!noteGroups[note]) noteGroups[note] = []
      noteGroups[note].push(c.originalName)
    }
  })

  if (Object.keys(noteGroups).length === 0) {
    throw new Error('None of the targeted characters have notes saved.')
  }

  let output = ''
  const MAX_DISCORD_LENGTH = 2000

  for (const [noteText, names] of Object.entries(noteGroups)) {
    let currentNames: string[] = []
    let currentLength = `$note $${noteText}`.length

    for (const name of names) {
      const nameLen = name.length + (currentNames.length > 0 ? 1 : 0)
      if (currentNames.length > 0 && currentLength + nameLen > MAX_DISCORD_LENGTH) {
        output += `$note ${currentNames.join('$')}$${noteText}\n\n`
        currentNames = [name]
        currentLength = `$note $${noteText}`.length + name.length
      } else {
        currentNames.push(name)
        currentLength += nameLen
      }
    }

    if (currentNames.length > 0) {
      output += `$note ${currentNames.join('$')}$${noteText}\n\n`
    }
  }

  return output.trim()
}
