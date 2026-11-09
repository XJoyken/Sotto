import { useState } from "react"

import {
  MAX_QUESTIONS_PER_REQUEST,
  unansweredAction,
} from "@/lib/unansweredQuestions"

type UnansweredQuestionsProps = {
  questions: string[]
  selectedQuestions: readonly string[]
  canSend: boolean
  onToggleQuestion: (question: string) => void
  onSendQuestions: (questions: readonly string[]) => void
}

const secondaryButtonClass =
  "inline-flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-4 text-sm font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50"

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
  const action = unansweredAction(questions, selectedQuestions)
  const selectionFull = selectedQuestions.length >= MAX_QUESTIONS_PER_REQUEST

  return (
    <section
      data-testid="unanswered-questions"
      aria-label="Неотвеченные вопросы"
      className="space-y-3 border-t border-border pt-3"
    >
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        aria-controls="unanswered-questions-list"
        className="flex w-full items-center justify-between gap-3 rounded-md py-2 text-left text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        <span data-testid="unanswered-questions-count" aria-live="polite">
          Неотвеченные вопросы ({questions.length})
        </span>
        <span aria-hidden="true" className="text-xs text-muted-foreground">
          {expanded ? "Свернуть" : "Развернуть"}
        </span>
      </button>

      {expanded && (
        <div id="unanswered-questions-list" className="space-y-3">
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
                    className="mt-0.5 h-6 w-6 shrink-0 rounded border-input accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                  />
                  <button
                    type="button"
                    onClick={() => onSendQuestions([question])}
                    disabled={!canSend}
                    className="min-h-11 min-w-0 flex-1 break-words rounded-md py-1 text-left text-sm underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-60"
                  >
                    {question}
                  </button>
                </li>
              )
            })}
          </ul>
          <button
            type="button"
            onClick={() => onSendQuestions(action.questions)}
            disabled={!canSend}
            className={secondaryButtonClass}
          >
            {action.label}
          </button>
        </div>
      )}
    </section>
  )
}
