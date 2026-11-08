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
])

const isoDateTimeSchema = z.iso.datetime({ offset: true })

export const sessionStartEventSchema = z.strictObject({
  type: z.literal("session.start"),
  context: z.string().max(MAX_CONTEXT_CHARS).optional(),
})

export const answerRequestEventSchema = z.strictObject({
  type: z.literal("answer.request"),
  question: z.string().optional(),
})

export const sessionStopEventSchema = z.strictObject({
  type: z.literal("session.stop"),
})

export const sessionStartedEventSchema = z.strictObject({
  type: z.literal("session.started"),
  sessionId: z.string().min(1),
  startedAt: isoDateTimeSchema,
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
  answerRequestEventSchema,
  sessionStopEventSchema,
])

export const serverEventSchema = z.discriminatedUnion("type", [
  sessionStartedEventSchema,
  transcriptPartialEventSchema,
  transcriptFinalEventSchema,
  answerStartedEventSchema,
  answerDeltaEventSchema,
  answerDoneEventSchema,
  errorEventSchema,
  sessionEndedEventSchema,
])

export type ErrorCode = z.infer<typeof errorCodeSchema>
export type ClientEvent = z.infer<typeof clientEventSchema>
export type ServerEvent = z.infer<typeof serverEventSchema>
export type SessionStartedEvent = z.infer<typeof sessionStartedEventSchema>
export type SessionEndedEvent = z.infer<typeof sessionEndedEventSchema>
export type ErrorEvent = z.infer<typeof errorEventSchema>
