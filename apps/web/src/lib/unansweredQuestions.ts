/** Questions heard in the transcript that have not been answered yet. */

import { normalizeQuestionText } from "./questionDetector"

export const MAX_UNANSWERED_QUESTIONS = 10
export const MAX_QUESTIONS_PER_REQUEST = 5

export const UNANSWERED_BATCH_INSTRUCTION =
  "Ответь на каждый вопрос отдельно, по порядку, с нумерацией:"

/**
 * Comparison key for a question: case, spacing, and trailing punctuation do not
 * make two questions different.
 */
function questionKey(text: string): string {
  return normalizeQuestionText(text)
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

/** Add several questions at once, deduplicating and keeping ten. */
export function addUnansweredQuestions(
  unanswered: string[],
  questions: readonly string[],
): string[] {
  return questions.reduce(addUnansweredQuestion, unanswered)
}

export type UnansweredAction = {
  questions: string[]
  label: string
}

/**
 * The questions the list action sends and the label for its button. A
 * selection wins over the whole list; without one the latest five are sent.
 */
export function unansweredAction(
  unanswered: string[],
  selected: readonly string[],
): UnansweredAction {
  const selectedSet = new Set(selected)
  const selectedQuestions = unanswered.filter((item) => selectedSet.has(item))
  if (selectedQuestions.length > 0) {
    return {
      questions: selectedQuestions,
      label: `Ответить на ${selectedQuestions.length}`,
    }
  }
  return {
    questions: unanswered.slice(-MAX_QUESTIONS_PER_REQUEST),
    label:
      unanswered.length > MAX_QUESTIONS_PER_REQUEST
        ? `Ответить на последние ${MAX_QUESTIONS_PER_REQUEST}`
        : "Ответить все",
  }
}

export type UnansweredBatch = {
  question: string
  remaining: string[]
}

/** Build one numbered request from every chosen question. */
function batchRequest(questions: string[]): string {
  return [UNANSWERED_BATCH_INSTRUCTION, ...questions].join("\n")
}

/**
 * Take the latest up to five unanswered questions for one request. Earlier
 * questions stay unanswered for the next press of "Спросить".
 */
export function takeLatestUnansweredBatch(
  unanswered: string[],
): UnansweredBatch | null {
  return takeSelectedUnansweredBatch(
    unanswered,
    unansweredAction(unanswered, []).questions,
  )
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
