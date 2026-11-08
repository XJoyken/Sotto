/** Questions heard in the transcript that have not been answered yet. */

export const MAX_QUESTIONS_PER_REQUEST = 3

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

/** Add a question unless it is empty or already pending. */
export function addPendingQuestion(pending: string[], question: string): string[] {
  const trimmed = question.trim()
  const key = questionKey(trimmed)
  if (key === "" || pending.some((item) => questionKey(item) === key)) {
    return pending
  }
  return [...pending, trimmed]
}

export type PendingBatch = {
  question: string
  remaining: string[]
}

/**
 * Take up to the last three pending questions for one request, one per line.
 * Earlier questions stay pending for the next press of "Спросить".
 */
export function takePendingBatch(pending: string[]): PendingBatch | null {
  if (pending.length === 0) {
    return null
  }
  const first = Math.max(0, pending.length - MAX_QUESTIONS_PER_REQUEST)
  return {
    question: pending.slice(first).join("\n"),
    remaining: pending.slice(0, first),
  }
}
