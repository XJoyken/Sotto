import { Badge } from "@/components/ui/badge"
import { presentAnswer } from "@/lib/answerMarkers"
import type { AnswerRecord } from "@/lib/contracts"

export type StreamingAnswer = {
  answerId: string
  question: string
  text: string
  startedAt: string
}

type AnswerFeedProps = {
  streaming: StreamingAnswer | null
  answers: AnswerRecord[]
  expandedAnswerIds: ReadonlySet<string>
  copiedAnswerId: string | null
  onToggleAnswer: (answerId: string) => void
  onCopyAnswer: (answerId: string, text: string | null) => void
}

const secondaryButtonClass =
  "inline-flex min-h-9 items-center justify-center rounded-lg border bg-background px-3 text-sm font-medium shadow-sm transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50"

function formatAnswerTime(createdAt: string): string | null {
  const date = new Date(createdAt)
  if (Number.isNaN(date.getTime())) {
    return null
  }
  return new Intl.DateTimeFormat("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(date)
}

type StreamingAnswerCardProps = {
  answer: StreamingAnswer
  copied: boolean
  onCopy: () => void
}

function StreamingAnswerCard({
  answer,
  copied,
  onCopy,
}: StreamingAnswerCardProps) {
  const presented = presentAnswer(answer.text)
  const time = formatAnswerTime(answer.startedAt)

  return (
    <article
      data-testid="answer"
      data-status="streaming"
      data-general={presented.isGeneral}
      className="space-y-3 rounded-lg border bg-muted/30 px-4 py-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs text-muted-foreground">Вопрос: {answer.question}</p>
        {time !== null && (
          <time
            dateTime={answer.startedAt}
            data-testid={`answer-time-${answer.answerId}`}
            className="text-xs tabular-nums text-muted-foreground"
          >
            {time}
          </time>
        )}
        {presented.isGeneral && (
          <Badge variant="secondary" data-testid="general-answer-badge">
            Общий ответ
          </Badge>
        )}
      </div>
      <div aria-live="polite" className="space-y-1">
        <p className="whitespace-pre-wrap break-words text-sm text-foreground">
          {presented.text}
          <span aria-hidden="true" className="ml-0.5 animate-pulse">
            ▍
          </span>
        </p>
      </div>
      <div className="flex flex-wrap gap-2 text-sm">
        <button
          type="button"
          onClick={onCopy}
          disabled={presented.text === ""}
          className={secondaryButtonClass}
        >
          {copied ? "Скопировано" : "Копировать"}
        </button>
      </div>
    </article>
  )
}

type HistoryAnswerCardProps = {
  answer: AnswerRecord
  expanded: boolean
  copied: boolean
  onToggle: () => void
  onCopy: () => void
}

function HistoryAnswerCard({
  answer,
  expanded,
  copied,
  onToggle,
  onCopy,
}: HistoryAnswerCardProps) {
  const presented = presentAnswer(answer.text ?? "")
  const time = formatAnswerTime(answer.createdAt)
  const canCopy = answer.status === "done" && presented.text !== ""

  return (
    <article
      data-testid={`answer-${answer.answerId}`}
      data-status={answer.status}
      data-general={presented.isGeneral}
      className="space-y-3 rounded-lg border bg-muted/30 px-4 py-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-label={`${expanded ? "Свернуть" : "Развернуть"} ответ: ${answer.question}`}
          className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-left"
        >
          <span className="break-words text-sm font-medium">
            Вопрос: {answer.question}
          </span>
          {time !== null && (
            <time
              dateTime={answer.createdAt}
              data-testid={`answer-time-${answer.answerId}`}
              className="text-xs tabular-nums text-muted-foreground"
            >
              {time}
            </time>
          )}
          <span aria-hidden="true" className="text-xs text-muted-foreground">
            {expanded ? "Свернуть" : "Развернуть"}
          </span>
        </button>
        {presented.isGeneral && (
          <Badge variant="secondary" data-testid="general-answer-badge">
            Общий ответ
          </Badge>
        )}
      </div>

      {expanded && answer.status === "done" && (
        <p className="whitespace-pre-wrap break-words text-sm text-foreground">
          {presented.text}
        </p>
      )}

      {expanded && answer.status === "error" && answer.error !== null && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {answer.error}
        </p>
      )}

      <div className="flex flex-wrap gap-2 text-sm">
        <button
          type="button"
          onClick={onCopy}
          disabled={!canCopy}
          className={secondaryButtonClass}
        >
          {copied ? "Скопировано" : "Копировать"}
        </button>
      </div>
    </article>
  )
}

export function AnswerFeed({
  streaming,
  answers,
  expandedAnswerIds,
  copiedAnswerId,
  onToggleAnswer,
  onCopyAnswer,
}: AnswerFeedProps) {
  const empty = streaming === null && answers.length === 0

  return (
    <section
      data-testid="answer-feed"
      aria-label="Ответы"
      className="space-y-3"
    >
      {streaming !== null && (
        <StreamingAnswerCard
          answer={streaming}
          copied={copiedAnswerId === streaming.answerId}
          onCopy={() => onCopyAnswer(streaming.answerId, streaming.text)}
        />
      )}

      {answers.map((answer) => (
        <HistoryAnswerCard
          key={answer.answerId}
          answer={answer}
          expanded={expandedAnswerIds.has(answer.answerId)}
          copied={copiedAnswerId === answer.answerId}
          onToggle={() => onToggleAnswer(answer.answerId)}
          onCopy={() => onCopyAnswer(answer.answerId, answer.text)}
        />
      ))}

      {empty && (
        <p className="text-sm text-muted-foreground">Ответы появятся здесь.</p>
      )}
    </section>
  )
}
