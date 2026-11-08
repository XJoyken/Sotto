import { Badge } from "@/components/ui/badge"
import { presentAnswer } from "@/lib/answerMarkers"
import type { AnswerRecord } from "@/lib/contracts"

export type StreamingAnswer = {
  answerId: string
  question: string
  text: string
  startedAt: string
}

type AnswerHistoryProps = {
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
  variant: "streaming"
  answer: StreamingAnswer
  copied: boolean
  onCopy: () => void
}

type HistoryAnswerCardProps = {
  variant: "history"
  answer: AnswerRecord
  expanded: boolean
  copied: boolean
  onToggle: () => void
  onCopy: () => void
}

type AnswerCardProps = StreamingAnswerCardProps | HistoryAnswerCardProps

function AnswerCard(props: AnswerCardProps) {
  const streaming = props.variant === "streaming"
  const presented = presentAnswer(
    props.variant === "streaming" ? props.answer.text : (props.answer.text ?? ""),
  )
  const createdAt =
    props.variant === "streaming"
      ? props.answer.startedAt
      : props.answer.createdAt
  const status = props.variant === "streaming" ? "streaming" : props.answer.status
  const expanded = props.variant === "streaming" ? true : props.expanded
  const error = props.variant === "streaming" ? null : props.answer.error
  const time = formatAnswerTime(createdAt)
  const canCopy = status !== "error" && presented.text !== ""
  const question = (
    <span
      className={
        streaming
          ? "text-xs text-muted-foreground"
          : "break-words text-sm font-medium"
      }
    >
      Вопрос: {props.answer.question}
    </span>
  )
  const timeLabel =
    time !== null ? (
      <time
        dateTime={createdAt}
        data-testid={`answer-time-${props.answer.answerId}`}
        className="text-xs tabular-nums text-muted-foreground"
      >
        {time}
      </time>
    ) : null

  return (
    <article
      data-testid={streaming ? "answer" : `answer-${props.answer.answerId}`}
      data-status={status}
      data-general={presented.isGeneral}
      className="space-y-3 rounded-lg border bg-muted/30 px-4 py-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        {props.variant === "streaming" ? (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            {question}
            {timeLabel}
          </div>
        ) : (
          <button
            type="button"
            onClick={props.onToggle}
            aria-expanded={expanded}
            aria-label={`${expanded ? "Свернуть" : "Развернуть"} ответ: ${props.answer.question}`}
            className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-left"
          >
            {question}
            {timeLabel}
            <span aria-hidden="true" className="text-xs text-muted-foreground">
              {expanded ? "Свернуть" : "Развернуть"}
            </span>
          </button>
        )}
        {presented.isGeneral && (
          <Badge variant="secondary" data-testid="general-answer-badge">
            Общий ответ
          </Badge>
        )}
      </div>

      {streaming && (
        <div aria-live="polite" className="space-y-1">
          <p className="whitespace-pre-wrap break-words text-sm text-foreground">
            {presented.text}
            <span aria-hidden="true" className="ml-0.5 animate-pulse">
              ▍
            </span>
          </p>
        </div>
      )}

      {!streaming && expanded && status === "done" && (
        <p className="whitespace-pre-wrap break-words text-sm text-foreground">
          {presented.text}
        </p>
      )}

      {!streaming && expanded && status === "error" && error !== null && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      )}

      {status !== "error" && (
        <div className="flex flex-wrap gap-2 text-sm">
          <button
            type="button"
            onClick={props.onCopy}
            disabled={!canCopy}
            className={secondaryButtonClass}
          >
            {props.copied ? "Скопировано" : "Копировать"}
          </button>
        </div>
      )}
    </article>
  )
}

export function AnswerHistory({
  streaming,
  answers,
  expandedAnswerIds,
  copiedAnswerId,
  onToggleAnswer,
  onCopyAnswer,
}: AnswerHistoryProps) {
  const empty = streaming === null && answers.length === 0

  return (
    <section
      data-testid="answer-history"
      aria-label="Ответы"
      className="space-y-3"
    >
      {streaming !== null && (
        <AnswerCard
          variant="streaming"
          answer={streaming}
          copied={copiedAnswerId === streaming.answerId}
          onCopy={() => onCopyAnswer(streaming.answerId, streaming.text)}
        />
      )}

      {answers.map((answer) => (
        <AnswerCard
          key={answer.answerId}
          variant="history"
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
