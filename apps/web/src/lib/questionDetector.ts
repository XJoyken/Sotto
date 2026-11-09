/** Heuristics for focusing the question inside a transcript phrase. */

export const MAX_QUESTION_CHARS = 300
export const AUTO_ANSWER_DEDUP_MS = 10_000
export const FOCUS_SENTENCE_WINDOW = 2
export const FOCUS_CONTEXT_MIN_WORDS = 2

const SENTENCE_BOUNDARY = /(?<=[.!?…]["»”)\]]*)\s+|\n+/u
const WORD = /[\p{L}\p{N}]+/gu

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

/** Split a phrase into sentences, keeping each sentence's punctuation. */
export function splitSentences(text: string): string[] {
  return text
    .split(SENTENCE_BOUNDARY)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "")
}

function isQuestionSentence(sentence: string): boolean {
  const trimmed = sentence.trim()
  if (trimmed === "" || trimmed.length > MAX_QUESTION_CHARS) {
    return false
  }
  if (trimmed.includes("?")) {
    return true
  }

  const lower = trimmed.toLowerCase()
  if (PHRASES.some((phrase) => lower.includes(phrase))) {
    return true
  }

  const tokens = lower.match(WORD) ?? []
  return tokens.some((token) => SINGLE_WORDS.has(token))
}

function needsContext(question: string): boolean {
  return (question.match(WORD) ?? []).length <= FOCUS_CONTEXT_MIN_WORDS
}

/**
 * Find the question at the end of a final phrase.
 *
 * Only the last two sentences are inspected, so a long monologue can carry a
 * question at its tail without sending the whole monologue to the model. A
 * very short question borrows the previous sentence for context.
 */
export function focusQuestion(text: string): string | null {
  const sentences = splitSentences(text)
  const firstCandidate = Math.max(0, sentences.length - FOCUS_SENTENCE_WINDOW)

  for (let index = sentences.length - 1; index >= firstCandidate; index -= 1) {
    const sentence = sentences[index]
    if (!isQuestionSentence(sentence)) {
      continue
    }
    const previous = index > 0 ? sentences[index - 1] : null
    if (previous !== null && needsContext(sentence)) {
      return `${previous} ${sentence}`
    }
    return sentence
  }
  return null
}

/** True when the end of the phrase contains a question. */
export function looksLikeQuestion(text: string): boolean {
  return focusQuestion(text) !== null
}

const LEADING_CONJUNCTIONS = new Set(["и", "а", "но", "или"])

function startsWithQuestionWord(sentence: string): boolean {
  const tokens = sentence.toLowerCase().match(WORD) ?? []
  const first = tokens[0]
  if (first === undefined) {
    return false
  }
  if (LEADING_CONJUNCTIONS.has(first)) {
    return tokens.length > 1 && SINGLE_WORDS.has(tokens[1])
  }
  return SINGLE_WORDS.has(first)
}

/** A stricter check for list candidates: only a real question sentence. */
function isQuestionCandidate(sentence: string): boolean {
  const trimmed = sentence.trim()
  if (trimmed === "" || trimmed.length > MAX_QUESTION_CHARS) {
    return false
  }
  if (trimmed.includes("?")) {
    return true
  }
  const lower = trimmed.toLowerCase()
  if (PHRASES.some((phrase) => lower.includes(phrase))) {
    return true
  }
  return startsWithQuestionWord(trimmed)
}

/** Normalize a question for comparison and deduplication. */
export function normalizeQuestionText(text: string): string {
  return text
    .trim()
    .replace(/\s+/gu, " ")
    .toLocaleLowerCase("ru-RU")
    .replace(/[.!?…]+$/u, "")
    .trim()
}

function questionClauses(sentence: string): string[] {
  const clauses = sentence
    .split(/[,;]\s*/u)
    .map((clause) => clause.trim())
    .filter((clause) => clause !== "")
  if (clauses.length <= 1) {
    return [sentence]
  }
  if (sentence.includes("?") || isQuestionCandidate(clauses[0] ?? "")) {
    return clauses
  }
  return [sentence]
}

/**
 * Every question sentence inside one final phrase.
 *
 * A phrase can carry several questions, either separated by question marks or
 * by commas. Each one belongs in the unanswered list separately.
 */
export function extractQuestions(text: string): string[] {
  const questions: string[] = []
  for (const sentence of splitSentences(text)) {
    for (const clause of questionClauses(sentence)) {
      if (!isQuestionCandidate(clause)) {
        continue
      }
      const key = normalizeQuestionText(clause)
      if (questions.some((item) => normalizeQuestionText(item) === key)) {
        continue
      }
      questions.push(clause)
    }
  }
  return questions
}

/** Join the last ``count`` sentences across transcript phrases. */
export function lastSentences(texts: readonly string[], count = 2): string {
  const wanted = Math.max(1, count)
  const sentences: string[] = []
  for (let index = texts.length - 1; index >= 0 && sentences.length < wanted; index -= 1) {
    sentences.unshift(...splitSentences(texts[index] ?? ""))
  }
  return sentences.slice(-wanted).join(" ")
}
