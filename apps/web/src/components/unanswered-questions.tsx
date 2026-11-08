import { useState } from "react"

import { MAX_QUESTIONS_PER_REQUEST } from "@/lib/unansweredQuestions"

type UnansweredQuestionsProps = {
  questions: string[]
  selectedQuestions: readonly string[]
  canSend: boolean
  onToggleQuestion: (question: string) => void
  onSendQuestions: (questions: readonly string[]) => void
}

const secondaryButtonClass =
  "inline-flex min-h-9 items-center justify-center rounded-lg border bg-background px-3 text-sm font-medium shadow-sm transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50"

/**
 * Collapsible list of questions heard while the assistant was busy. A question
 * text sends only that question, a checkbox marks it for a batch request.
 */
export function UnansweredQuestions({
  questions,
  selectedQuestions,
  canSend,
  onToggleQuestion,
  onSendQuestions,
}: UnansweredQuestionsProps) {
  const [expanded, setExpanded] = useState(true)

  const selectedSet = new Set(selectedQuestions)
  const latestBatch =
    questions.length > MAX_QUESTIONS_PER_REQUEST
      ? questions.slice(-MAX_QUESTIONS_PER_REQUEST)
      : questions
  const actionQuestions =
    selectedQuestions.length > 0 ? selectedQuestions : latestBatch
  const actionLabel =
    selectedQuestions.length > 0
      ? `Ответить на ${selectedQuestions.length}`
      : questions.length > MAX_QUESTIONS_PER_REQUEST
        ? `Ответить на последние ${MAX_QUESTIONS_PER_REQUEST}`
        : "Ответить все"
  const selectionFull = selectedQuestions.length >= MAX_QUESTIONS_PER_REQUEST

  return (
    <section
      data-testid="unanswered-questions"
      aria-label="Неотвеченные вопросы"
      className="rounded-lg border bg-muted/30"
    >
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        aria-controls="unanswered-questions-list"
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm font-medium"
      >
        <span data-testid="unanswered-questions-count" aria-live="polite">
          Неотвеченные вопросы ({questions.length})
        </span>
        <span aria-hidden="true" className="text-xs text-muted-foreground">
          {expanded ? "Свернуть" : "Развернуть"}
        </span>
      </button>

      {expanded && (
        <div
          id="unanswered-questions-list"
          className="space-y-3 border-t px-4 py-3"
        >
          <ul className="space-y-2">
            {questions.map((question) => {
              const checked = selectedSet.has(question)
              return (
                <li key={question} className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!checked && selectionFull}
                    onChange={() => onToggleQuestion(question)}
                    aria-label={`Выбрать вопрос: ${question}`}
                    className="mt-1 h-4 w-4 shrink-0 rounded border-input accent-primary"
                  />
                  <button
                    type="button"
                    onClick={() => onSendQuestions([question])}
                    disabled={!canSend}
                    className="min-w-0 flex-1 break-words text-left text-sm underline-offset-2 hover:underline disabled:pointer-events-none disabled:opacity-60"
                  >
                    {question}
                  </button>
                </li>
              )
            })}
          </ul>
          <button
            type="button"
            onClick={() => onSendQuestions(actionQuestions)}
            disabled={!canSend}
            className={secondaryButtonClass}
          >
            {actionLabel}
          </button>
        </div>
      )}
    </section>
  )
}
