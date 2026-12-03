const MUDAE_UPLOAD_ID_RE = /\/uploads\/(\d+)\//i
const BRACKET_TAG_RE = /\s*(?:\{[^}]*}|\([^)]*\))\s*/g
const MUDAE_HOSTS = new Set(['mudae.net', 'www.mudae.net'])
const MUDAE_CHAR_PATH_RE = /^\/character\/\d+\/([^/]+)\/?$/i

/**
 * Extracts the numeric character upload ID from a standard Mudae image URL,
 * or returns null for custom/non-standard URLs.
 */
export function extractMudaeCharId(imageUrl?: string | null): string | null {
  if (!imageUrl) return null
  const match = imageUrl.match(MUDAE_UPLOAD_ID_RE)
  return match?.[1] ?? null
}

/**
 * Strips {bracket} and (paren) disambiguators for clear-name matching and $mmip helpers.
 */
export function stripBrackets(name: string): string {
  return name.replace(BRACKET_TAG_RE, ' ').replace(/\s+/g, ' ').trim()
}

function uncurlBrackets(name: string): string {
  return name
    .replace(/\{([^}]*)}/g, '($1)')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Extracts, decodes, and un-curls (`{...}` -> `(...)`) a character name
 * strictly from a pasted Mudae character page URL. Returns '' otherwise.
 */
export function parseMudaeCharacterInput(rawInput: string): string {
  const trimmed = rawInput.trim()
  if (!trimmed) return ''

  if (!/^https?:\/\//i.test(trimmed)) {
    return ''
  }

  try {
    const url = new URL(trimmed)
    if (!MUDAE_HOSTS.has(url.hostname.toLowerCase())) {
      return ''
    }

    const match = url.pathname.match(MUDAE_CHAR_PATH_RE)
    const rawSlug = match?.[1]
    if (!rawSlug) return ''

    let decoded = rawSlug
    try {
      decoded = decodeURIComponent(rawSlug)
    } catch {
      return ''
    }

    return uncurlBrackets(decoded)
  } catch {
    return ''
  }
}
