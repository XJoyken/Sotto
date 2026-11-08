import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { App } from "./App"
import type { SessionStartedEvent } from "./lib/contracts"
import { FakeAudioCapture } from "./test/fakeAudioCapture"
import { FakeSessionClient } from "./test/fakeSessionClient"
import { FakeWakeLock } from "./test/fakeWakeLock"

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ status: "ok", version: "0.1.0" }),
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

function sessionStarted(
  overrides: Partial<Omit<SessionStartedEvent, "type">> = {},
): SessionStartedEvent {
  return {
    type: "session.started",
    sessionId: "session-example-1",
    startedAt: "2026-01-01T10:00:00+00:00",
    context: null,
    restored: false,
    ...overrides,
  }
}

async function renderActiveSession() {
  const client = new FakeSessionClient()
  const capture = new FakeAudioCapture()
  const wakeLock = new FakeWakeLock()
  render(
    <App
      createSessionClient={() => client}
      createAudioCapture={() => capture}
      createWakeLock={() => wakeLock}
    />,
  )
  await screen.findByText("работает")
  act(() => client.setStatus("open"))
  act(() => client.emit(sessionStarted()))
  await screen.findByText("готова")
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Слушать лекцию" }))
  })
  act(() =>
    client.emit(sessionStarted({ sessionId: "session-example-1", restored: true })),
  )
  await screen.findByText("активна")
  return { client, capture, wakeLock }
}

function emitTranscript(
  client: FakeSessionClient,
  segmentId: string,
  text: string,
): void {
  act(() =>
    client.emit({
      type: "transcript.final",
      segmentId,
      text,
      startMs: 1_000,
      endMs: 2_000,
    }),
  )
}

function answeredRequests(client: FakeSessionClient) {
  return client.sentEvents.filter((event) => event.type === "answer.request")
}

describe("unanswered questions", () => {
  it("collects questions heard while an answer is being prepared and shows the counter", async () => {
    const { client } = await renderActiveSession()

    emitTranscript(client, "segment-auto", "Почему небо голубое?")
    expect(answeredRequests(client)).toEqual([
      { type: "answer.request", question: "Почему небо голубое?" },
    ])

    act(() =>
      client.emit({
        type: "answer.started",
        answerId: "answer-auto",
        question: "Почему небо голубое?",
      }),
    )
    emitTranscript(client, "segment-next-1", "Как работает нейронная сеть?")
    emitTranscript(client, "segment-next-2", "Что такое обучение с учителем?")

    expect(screen.getByTestId("unanswered-questions-count")).toHaveTextContent(
      "Вопросов без ответа: 2",
    )
    expect(answeredRequests(client)).toHaveLength(1)

    act(() =>
      client.emit({
        type: "answer.done",
        answerId: "answer-auto",
        text: "Небо голубое из-за рассеяния света.",
      }),
    )
  })

  it("does not count an auto-answered question as unanswered", async () => {
    const { client } = await renderActiveSession()

    emitTranscript(client, "segment-auto", "Почему небо голубое?")
    expect(answeredRequests(client)).toEqual([
      { type: "answer.request", question: "Почему небо голубое?" },
    ])
    expect(screen.queryByTestId("unanswered-questions-count")).not.toBeInTheDocument()

    act(() =>
      client.emit({
        type: "answer.started",
        answerId: "answer-auto",
        question: "Почему небо голубое?",
      }),
    )
    act(() =>
      client.emit({
        type: "answer.done",
        answerId: "answer-auto",
        text: "Небо голубое из-за рассеяния света.",
      }),
    )

    expect(screen.queryByTestId("unanswered-questions-count")).not.toBeInTheDocument()
  })

  it("sends the latest three unanswered questions with the numbering instruction and keeps the rest", async () => {
    const { client } = await renderActiveSession()

    emitTranscript(client, "segment-auto", "Почему небо голубое?")
    act(() =>
      client.emit({
        type: "answer.started",
        answerId: "answer-auto",
        question: "Почему небо голубое?",
      }),
    )
    emitTranscript(client, "segment-1", "Первый неотвеченный вопрос?")
    emitTranscript(client, "segment-2", "Второй неотвеченный вопрос?")
    emitTranscript(client, "segment-3", "Третий неотвеченный вопрос?")
    emitTranscript(client, "segment-4", "Четвёртый неотвеченный вопрос?")
    emitTranscript(client, "segment-5", "Пятый неотвеченный вопрос?")
    act(() =>
      client.emit({
        type: "answer.done",
        answerId: "answer-auto",
        text: "Небо голубое из-за рассеяния света.",
      }),
    )

    expect(screen.getByTestId("unanswered-questions-count")).toHaveTextContent(
      "Вопросов без ответа: 5",
    )

    fireEvent.click(screen.getByRole("button", { name: "Спросить" }))

    expect(answeredRequests(client).at(-1)).toEqual({
      type: "answer.request",
      question:
        "Ответь на каждый вопрос отдельно, по порядку, с нумерацией:\n" +
        "Третий неотвеченный вопрос?\nЧетвёртый неотвеченный вопрос?\nПятый неотвеченный вопрос?",
    })
    expect(screen.getByTestId("unanswered-questions-count")).toHaveTextContent(
      "Вопросов без ответа: 2",
    )

    act(() =>
      client.emit({
        type: "answer.started",
        answerId: "answer-batch",
        question: "Первая пачка",
      }),
    )
    act(() =>
      client.emit({
        type: "answer.done",
        answerId: "answer-batch",
        text: "Ответ на первую пачку.",
      }),
    )

    fireEvent.click(screen.getByRole("button", { name: "Спросить" }))

    expect(answeredRequests(client).at(-1)).toEqual({
      type: "answer.request",
      question:
        "Ответь на каждый вопрос отдельно, по порядку, с нумерацией:\n" +
        "Первый неотвеченный вопрос?\nВторой неотвеченный вопрос?",
    })
    expect(screen.queryByTestId("unanswered-questions-count")).not.toBeInTheDocument()
  })

  it("does not duplicate a repeated unanswered question", async () => {
    const { client } = await renderActiveSession()

    emitTranscript(client, "segment-auto", "Почему небо голубое?")
    act(() =>
      client.emit({
        type: "answer.started",
        answerId: "answer-auto",
        question: "Почему небо голубое?",
      }),
    )
    emitTranscript(client, "segment-repeat-1", "Как работает нейронная сеть?")
    emitTranscript(client, "segment-repeat-2", "  как работает   нейронная сеть  ")

    expect(screen.getByTestId("unanswered-questions-count")).toHaveTextContent(
      "Вопросов без ответа: 1",
    )
  })

  it("clears unanswered questions when the session is reset", async () => {
    const { client } = await renderActiveSession()

    emitTranscript(client, "segment-auto", "Почему небо голубое?")
    act(() =>
      client.emit({
        type: "answer.started",
        answerId: "answer-auto",
        question: "Почему небо голубое?",
      }),
    )
    emitTranscript(client, "segment-unanswered", "Как работает нейронная сеть?")
    expect(screen.getByTestId("unanswered-questions-count")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "Сбросить сессию" }))
    fireEvent.click(screen.getByRole("button", { name: "Сбросить" }))

    expect(screen.queryByTestId("unanswered-questions-count")).not.toBeInTheDocument()
  })

  it("clears unanswered questions when a new session starts", async () => {
    const { client } = await renderActiveSession()

    emitTranscript(client, "segment-auto", "Почему небо голубое?")
    act(() =>
      client.emit({
        type: "answer.started",
        answerId: "answer-auto",
        question: "Почему небо голубое?",
      }),
    )
    emitTranscript(client, "segment-unanswered", "Как работает нейронная сеть?")
    expect(screen.getByTestId("unanswered-questions-count")).toBeInTheDocument()

    act(() =>
      client.emit(
        sessionStarted({ sessionId: "session-new", restored: false }),
      ),
    )

    expect(screen.queryByTestId("unanswered-questions-count")).not.toBeInTheDocument()
  })

  it("clears unanswered questions when the connection is lost", async () => {
    const { client } = await renderActiveSession()

    emitTranscript(client, "segment-auto", "Почему небо голубое?")
    act(() =>
      client.emit({
        type: "answer.started",
        answerId: "answer-auto",
        question: "Почему небо голубое?",
      }),
    )
    emitTranscript(client, "segment-unanswered", "Как работает нейронная сеть?")
    expect(screen.getByTestId("unanswered-questions-count")).toBeInTheDocument()

    act(() => client.setStatus("closed"))

    expect(screen.queryByTestId("unanswered-questions-count")).not.toBeInTheDocument()
  })

  it("keeps replayed question phrases out of the unanswered set and counts live ones", async () => {
    window.localStorage.setItem("sotto:session-id", "session-saved")
    const client = new FakeSessionClient()
    const capture = new FakeAudioCapture()
    const wakeLock = new FakeWakeLock()
    render(
      <App
        createSessionClient={() => client}
        createAudioCapture={() => capture}
        createWakeLock={() => wakeLock}
      />,
    )
    await screen.findByText("работает")
    act(() => client.setStatus("open"))
    act(() =>
      client.emit(
        sessionStarted({ sessionId: "session-saved", restored: true }),
      ),
    )
    await screen.findByText("готова")

    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-replayed",
        text: "Почему небо голубое?",
        startMs: 1_000,
        endMs: 2_000,
        replay: true,
      }),
    )

    expect(screen.queryByTestId("unanswered-questions-count")).not.toBeInTheDocument()
    expect(answeredRequests(client)).toEqual([])
    expect(screen.getByText("Почему небо голубое?")).toBeInTheDocument()

    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-live",
        text: "Как работает нейронная сеть?",
        startMs: 3_000,
        endMs: 4_000,
        replay: false,
      }),
    )

    expect(screen.getByTestId("unanswered-questions-count")).toHaveTextContent(
      "Вопросов без ответа: 1",
    )
  })
})
