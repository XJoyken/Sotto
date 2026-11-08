/** Questions heard in the transcript that have not been answered yet. */

export const MAX_QUESTIONS_PER_REQUEST = 3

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

/** Add a question unless it is empty or already unanswered. */
export function addUnansweredQuestion(
  unanswered: string[],
  question: string,
): string[] {
  const trimmed = question.trim()
  const key = questionKey(trimmed)
  if (key === "" || unanswered.some((item) => questionKey(item) === key)) {
    return unanswered
  }
  return [...unanswered, trimmed]
}

export type UnansweredBatch = {
  question: string
  remaining: string[]
}

/**
 * Take the latest up to three unanswered questions for one request, prefixed by
 * the instruction to answer each separately and numbered. Earlier questions
 * stay unanswered for the next press of "Спросить".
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
    question: [UNANSWERED_BATCH_INSTRUCTION, ...questions].join("\n"),
    remaining: unanswered.slice(0, first),
  }
}
