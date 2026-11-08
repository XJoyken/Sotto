/** Heuristic for deciding whether a final transcript phrase is a question. */

export const MAX_QUESTION_CHARS = 300
export const AUTO_ANSWER_DEDUP_MS = 10_000

const SINGLE_WORDS = new Set([
  "почему",
  "как",
  "кто",
  "когда",
  "где",
  "зачем",
  "какой",
  "какая",
  "какие",
  "why",
  "how",
  "what",
  "who",
  "when",
  "where",
])

const PHRASES = [
  "что такое",
  "каким образом",
  "чем отличается",
  "what is",
  "difference",
]

export function looksLikeQuestion(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed === "" || trimmed.length > MAX_QUESTION_CHARS) {
    return false
  }
  if (trimmed.endsWith("?")) {
    return true
  }

  const lower = trimmed.toLowerCase()
  if (PHRASES.some((phrase) => lower.includes(phrase))) {
    return true
  }

  const tokens = lower.match(/[\p{L}\p{N}]+/gu) ?? []
  return tokens.some((token) => SINGLE_WORDS.has(token))
}

export function normalizeQuestion(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
}
