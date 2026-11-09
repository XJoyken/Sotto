import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

import { describe, expect, it } from "vitest"

import { clientEventSchema, serverEventSchema } from "@/lib/contracts"

const contractsDir = resolve(process.cwd(), "../../contracts")

const expectedClientTypes = [
  "answer.request",
  "session.context",
  "session.reset",
  "session.restore",
  "session.start",
  "session.stop",
]
const expectedServerTypes = [
  "answer.delta",
  "answer.done",
  "answer.history",
  "answer.started",
  "error",
  "session.ended",
  "session.paused",
  "session.started",
  "transcript.final",
  "transcript.partial",
]

function loadFixtures(kind: "client" | "server"): Record<string, unknown> {
  const directory = join(contractsDir, kind)
  return Object.fromEntries(
    readdirSync(directory)
      .filter((name) => name.endsWith(".json"))
      .map((name) => [
        name.replace(/\.json$/, ""),
        JSON.parse(readFileSync(join(directory, name), "utf8")) as unknown,
      ]),
  )
}

describe("shared WebSocket contract fixtures", () => {
  it("validates every client fixture and covers every client event", () => {
    const fixtures = loadFixtures("client")

    expect(Object.keys(fixtures).sort()).toEqual(expectedClientTypes)

    for (const [name, payload] of Object.entries(fixtures)) {
      const result = clientEventSchema.safeParse(payload)
      if (!result.success) {
        throw new Error(`Fixture ${name} failed validation: ${result.error.message}`)
      }
      expect(result.data.type).toBe(name)
    }
  })

  it("validates every server fixture and covers every server event", () => {
    const fixtures = loadFixtures("server")

    expect(Object.keys(fixtures).sort()).toEqual(expectedServerTypes)

    for (const [name, payload] of Object.entries(fixtures)) {
      const result = serverEventSchema.safeParse(payload)
      if (!result.success) {
        throw new Error(`Fixture ${name} failed validation: ${result.error.message}`)
      }
      expect(result.data.type).toBe(name)
    }
  })

  it("rejects events that drift from the contract", () => {
    expect(clientEventSchema.safeParse({ type: "unknown.event" }).success).toBe(false)
    expect(
      clientEventSchema.safeParse({ type: "session.start", context: "x".repeat(4001) })
        .success,
    ).toBe(false)
    expect(
      clientEventSchema.safeParse({ type: "session.start", unexpected: true }).success,
    ).toBe(false)
    expect(
      clientEventSchema.safeParse({ type: "session.restore", sessionId: "" }).success,
    ).toBe(false)
    expect(clientEventSchema.safeParse({ type: "session.restore" }).success).toBe(false)
    expect(
      clientEventSchema.safeParse({ type: "session.reset", unexpected: true }).success,
    ).toBe(false)
    expect(
      clientEventSchema.safeParse({ type: "session.context" }).success,
    ).toBe(false)
    expect(
      clientEventSchema.safeParse({
        type: "session.context",
        context: "x".repeat(4001),
      }).success,
    ).toBe(false)
    expect(
      clientEventSchema.safeParse({
        type: "session.context",
        context: "Тема",
        unexpected: true,
      }).success,
    ).toBe(false)
    expect(
      serverEventSchema.safeParse({
        type: "session.started",
        sessionId: "example",
        startedAt: "not-a-date",
      }).success,
    ).toBe(false)
    expect(
      serverEventSchema.safeParse({
        type: "session.started",
        sessionId: "example",
        startedAt: "2026-01-01T10:00:00Z",
        restored: false,
      }).success,
    ).toBe(false)
    expect(
      serverEventSchema.safeParse({
        type: "transcript.final",
        segmentId: "segment-1",
        text: "Вопрос?",
        startMs: 0,
        endMs: 1_000,
        replay: true,
      }).success,
    ).toBe(true)
    expect(
      serverEventSchema.safeParse({
        type: "transcript.final",
        segmentId: "segment-1",
        text: "Вопрос?",
        startMs: 0,
        endMs: 1_000,
        replay: "yes",
      }).success,
    ).toBe(false)
    expect(
      serverEventSchema.safeParse({ type: "session.paused", sessionId: "" }).success,
    ).toBe(false)
    expect(
      serverEventSchema.safeParse({
        type: "session.ended",
        sessionId: "example",
        durationMs: -1,
      }).success,
    ).toBe(false)
    expect(
      serverEventSchema.safeParse({
        type: "answer.history",
        answers: [
          {
            answerId: "answer-1",
            question: "Вопрос",
            status: "pending",
            text: "Ответ",
            error: null,
            createdAt: "2026-01-01T10:00:00Z",
          },
        ],
      }).success,
    ).toBe(false)
  })
})
