import { z } from "zod"

export const MAX_CONTEXT_CHARS = 4000

export const errorCodeSchema = z.enum([
  "invalid_event",
  "invalid_audio",
  "asr_failed",
  "llm_failed",
  "rate_limited",
  "no_question",
  "answer_in_progress",
  "session_limit",
  "session_not_found",
])

const isoDateTimeSchema = z.iso.datetime({ offset: true })

export const sessionStartEventSchema = z.strictObject({
  type: z.literal("session.start"),
  context: z.string().max(MAX_CONTEXT_CHARS).optional(),
})

export const sessionRestoreEventSchema = z.strictObject({
  type: z.literal("session.restore"),
  sessionId: z.string().min(1),
})

export const sessionResetEventSchema = z.strictObject({
  type: z.literal("session.reset"),
})

export const answerRequestEventSchema = z.strictObject({
  type: z.literal("answer.request"),
  question: z.string().optional(),
})

export const sessionStopEventSchema = z.strictObject({
  type: z.literal("session.stop"),
})

export const sessionContextEventSchema = z.strictObject({
  type: z.literal("session.context"),
  context: z.string().max(MAX_CONTEXT_CHARS),
})

export const sessionStartedEventSchema = z.strictObject({
  type: z.literal("session.started"),
  sessionId: z.string().min(1),
  startedAt: isoDateTimeSchema,
  context: z.string().max(MAX_CONTEXT_CHARS).nullable(),
  restored: z.boolean(),
})

export const sessionPausedEventSchema = z.strictObject({
  type: z.literal("session.paused"),
  sessionId: z.string().min(1),
})

export const transcriptPartialEventSchema = z.strictObject({
  type: z.literal("transcript.partial"),
  segmentId: z.string().min(1),
  text: z.string(),
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
})

export const transcriptFinalEventSchema = z.strictObject({
  type: z.literal("transcript.final"),
  segmentId: z.string().min(1),
  text: z.string(),
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
  replay: z.boolean().optional(),
})

export const answerStartedEventSchema = z.strictObject({
  type: z.literal("answer.started"),
  answerId: z.string().min(1),
  question: z.string(),
})

export const answerDeltaEventSchema = z.strictObject({
  type: z.literal("answer.delta"),
  answerId: z.string().min(1),
  text: z.string(),
})

export const answerDoneEventSchema = z.strictObject({
  type: z.literal("answer.done"),
  answerId: z.string().min(1),
  text: z.string(),
})

export const answerRecordSchema = z.strictObject({
  answerId: z.string().min(1),
  question: z.string(),
  status: z.enum(["done", "error"]),
  text: z.string().nullable(),
  error: z.string().nullable(),
  createdAt: isoDateTimeSchema,
})

export const answerHistoryEventSchema = z.strictObject({
  type: z.literal("answer.history"),
  answers: z.array(answerRecordSchema),
})

export const errorEventSchema = z.strictObject({
  type: z.literal("error"),
  code: errorCodeSchema,
  message: z.string(),
  recoverable: z.boolean(),
})

export const sessionEndedEventSchema = z.strictObject({
  type: z.literal("session.ended"),
  sessionId: z.string().min(1),
  durationMs: z.number().int().nonnegative(),
})

export const clientEventSchema = z.discriminatedUnion("type", [
  sessionStartEventSchema,
  sessionRestoreEventSchema,
  sessionResetEventSchema,
  answerRequestEventSchema,
  sessionStopEventSchema,
  sessionContextEventSchema,
])

export const serverEventSchema = z.discriminatedUnion("type", [
  sessionStartedEventSchema,
  sessionPausedEventSchema,
  transcriptPartialEventSchema,
  transcriptFinalEventSchema,
  answerStartedEventSchema,
  answerDeltaEventSchema,
  answerDoneEventSchema,
  answerHistoryEventSchema,
  errorEventSchema,
  sessionEndedEventSchema,
])

export type ErrorCode = z.infer<typeof errorCodeSchema>
export type ClientEvent = z.infer<typeof clientEventSchema>
export type ServerEvent = z.infer<typeof serverEventSchema>
export type SessionStartedEvent = z.infer<typeof sessionStartedEventSchema>
export type SessionPausedEvent = z.infer<typeof sessionPausedEventSchema>
export type SessionEndedEvent = z.infer<typeof sessionEndedEventSchema>
export type AnswerHistoryEvent = z.infer<typeof answerHistoryEventSchema>
export type AnswerRecord = z.infer<typeof answerRecordSchema>
export type ErrorEvent = z.infer<typeof errorEventSchema>
