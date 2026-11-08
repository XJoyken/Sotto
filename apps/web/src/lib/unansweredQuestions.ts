/** Questions heard in the transcript that have not been answered yet. */

export const MAX_UNANSWERED_QUESTIONS = 10
export const MAX_QUESTIONS_PER_REQUEST = 5

export const UNANSWERED_BATCH_INSTRUCTION =
  "Ответь на каждый вопрос отдельно, по порядку, с нумерацией:"

/**
 * Comparison key for a question: case, spacing, and trailing punctuation do not
 * make two questions different.
 */
function questionKey(text: string): string {
  return text
    .trim()
    .replace(/\s+/gu, " ")
    .toLocaleLowerCase("ru-RU")
    .replace(/[.!?…]+$/u, "")
    .trim()
}

/** Add a question unless it is empty or already unanswered, keeping ten. */
export function addUnansweredQuestion(
  unanswered: string[],
  question: string,
): string[] {
  const trimmed = question.trim()
  const key = questionKey(trimmed)
  if (key === "" || unanswered.some((item) => questionKey(item) === key)) {
    return unanswered
  }
  const next = [...unanswered, trimmed]
  return next.slice(-MAX_UNANSWERED_QUESTIONS)
}

export type UnansweredBatch = {
  question: string
  remaining: string[]
}

/** Build one request from questions: a batch is numbered, a single stays plain. */
function batchRequest(questions: string[]): string {
  if (questions.length === 1) {
    return questions[0]
  }
  return [UNANSWERED_BATCH_INSTRUCTION, ...questions].join("\n")
}

/**
 * Take the latest up to five unanswered questions for one request. Earlier
 * questions stay unanswered for the next press of "Спросить".
 */
export function takeLatestUnansweredBatch(
  unanswered: string[],
): UnansweredBatch | null {
  if (unanswered.length === 0) {
    return null
  }
  const first = Math.max(0, unanswered.length - MAX_QUESTIONS_PER_REQUEST)
  const questions = unanswered.slice(first)
  return {
    question: batchRequest(questions),
    remaining: unanswered.slice(0, first),
  }
}

/**
 * Take exactly the selected unanswered questions, in the order they were heard.
 * Questions that are not selected stay in the list.
 */
export function takeSelectedUnansweredBatch(
  unanswered: string[],
  selected: readonly string[],
): UnansweredBatch | null {
  if (selected.length === 0) {
    return null
  }
  const selectedSet = new Set(selected)
  const questions = unanswered.filter((item) => selectedSet.has(item))
  if (questions.length === 0) {
    return null
  }
  return {
    question: batchRequest(questions),
    remaining: unanswered.filter((item) => !selectedSet.has(item)),
  }
}
