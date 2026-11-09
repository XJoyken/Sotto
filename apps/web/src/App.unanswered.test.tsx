import { act, fireEvent, render, screen, within } from "@testing-library/react"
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
  const view = render(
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
  return { client, capture, wakeLock, unmount: view.unmount }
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

function startAnswer(client: FakeSessionClient, question = "Почему небо голубое?") {
  act(() =>
    client.emit({
      type: "answer.started",
      answerId: "answer-auto",
      question,
    }),
  )
}

function finishAnswer(client: FakeSessionClient) {
  act(() =>
    client.emit({
      type: "answer.done",
      answerId: "answer-auto",
      text: "Небо голубое из-за рассеяния света.",
    }),
  )
}

function collectQuestions(
  client: FakeSessionClient,
  questions: string[] = [],
) {
  emitTranscript(client, "segment-auto", "Почему небо голубое?")
  startAnswer(client)
  questions.forEach((question, index) => {
    emitTranscript(client, `segment-${index}`, question)
  })
}

function unansweredList() {
  return screen.getByTestId("unanswered-questions")
}

function answeredRequests(client: FakeSessionClient) {
  return client.sentEvents.filter((event) => event.type === "answer.request")
}

function numberInstruction(questions: string[]): string {
  return (
    "Ответь на каждый вопрос отдельно, по порядку, с нумерацией:\n" +
    questions.join("\n")
  )
}

describe("unanswered questions", () => {
  it("collects questions heard while an answer is being prepared and lists them with the count", async () => {
    const { client } = await renderActiveSession()

    emitTranscript(client, "segment-auto", "Почему небо голубое?")
    expect(answeredRequests(client)).toEqual([
      { type: "answer.request", question: "Почему небо голубое?" },
    ])

    startAnswer(client)
    emitTranscript(client, "segment-next-1", "Как работает нейронная сеть?")
    emitTranscript(client, "segment-next-2", "Что такое обучение с учителем?")

    expect(
      screen.getByRole("button", { name: "Неотвеченные вопросы (2)" }),
    ).toBeInTheDocument()
    expect(
      within(unansweredList()).getByRole("button", {
        name: "Как работает нейронная сеть?",
      }),
    ).toBeInTheDocument()
    expect(
      within(unansweredList()).getByRole("button", {
        name: "Что такое обучение с учителем?",
      }),
    ).toBeInTheDocument()
    expect(answeredRequests(client)).toHaveLength(1)

    finishAnswer(client)
  })

  it("does not list an auto-answered question as unanswered", async () => {
    const { client } = await renderActiveSession()

    emitTranscript(client, "segment-auto", "Почему небо голубое?")
    expect(answeredRequests(client)).toEqual([
      { type: "answer.request", question: "Почему небо голубое?" },
    ])
    expect(screen.queryByTestId("unanswered-questions")).not.toBeInTheDocument()

    startAnswer(client)
    finishAnswer(client)

    expect(screen.queryByTestId("unanswered-questions")).not.toBeInTheDocument()
  })

  it("collapses and expands the list from its header", async () => {
    const { client } = await renderActiveSession()
    collectQuestions(client, [
      "Как работает нейронная сеть?",
      "Что такое обучение с учителем?",
    ])
    finishAnswer(client)

    const header = screen.getByRole("button", {
      name: "Неотвеченные вопросы (2)",
    })
    expect(header).toHaveAttribute("aria-expanded", "true")
    expect(within(unansweredList()).getAllByRole("checkbox")).toHaveLength(2)

    fireEvent.click(header)

    expect(header).toHaveAttribute("aria-expanded", "false")
    expect(within(unansweredList()).queryAllByRole("checkbox")).toHaveLength(0)

    fireEvent.click(header)

    expect(header).toHaveAttribute("aria-expanded", "true")
    expect(within(unansweredList()).getAllByRole("checkbox")).toHaveLength(2)
  })

  it("sends only the question whose text is tapped and removes it", async () => {
    const { client } = await renderActiveSession()
    collectQuestions(client, [
      "Как работает нейронная сеть?",
      "Что такое обучение с учителем?",
    ])
    finishAnswer(client)

    fireEvent.click(
      within(unansweredList()).getByRole("button", {
        name: "Что такое обучение с учителем?",
      }),
    )

    expect(answeredRequests(client).at(-1)).toEqual({
      type: "answer.request",
      question: numberInstruction(["Что такое обучение с учителем?"]),
    })
    expect(
      screen.getByRole("button", { name: "Неотвеченные вопросы (1)" }),
    ).toBeInTheDocument()
    expect(
      within(unansweredList()).queryByRole("button", {
        name: "Что такое обучение с учителем?",
      }),
    ).not.toBeInTheDocument()
    expect(
      within(unansweredList()).getByRole("button", {
        name: "Как работает нейронная сеть?",
      }),
    ).toBeInTheDocument()
  })

  it("selects with checkboxes without sending and blocks the sixth choice", async () => {
    const { client } = await renderActiveSession()
    collectQuestions(client, [
      "Вопрос 1?",
      "Вопрос 2?",
      "Вопрос 3?",
      "Вопрос 4?",
      "Вопрос 5?",
      "Вопрос 6?",
    ])
    finishAnswer(client)

    const list = unansweredList()
    const requestsBefore = answeredRequests(client).length
    for (let index = 1; index <= 5; index += 1) {
      fireEvent.click(
        within(list).getByRole("checkbox", {
          name: `Выбрать вопрос: Вопрос ${index}?`,
        }),
      )
    }

    expect(answeredRequests(client)).toHaveLength(requestsBefore)
    expect(
      within(list).getByRole("checkbox", { name: "Выбрать вопрос: Вопрос 5?" }),
    ).toBeChecked()
    expect(
      within(list).getByRole("checkbox", { name: "Выбрать вопрос: Вопрос 6?" }),
    ).toBeDisabled()
    expect(
      within(list).getByRole("button", { name: "Ответить на 5" }),
    ).toBeEnabled()
  })

  it("labels the action as Ответить все and sends the whole list up to five", async () => {
    const { client } = await renderActiveSession()
    collectQuestions(client, [
      "Первый вопрос?",
      "Второй вопрос?",
      "Третий вопрос?",
    ])
    finishAnswer(client)

    fireEvent.click(
      within(unansweredList()).getByRole("button", { name: "Ответить все" }),
    )

    expect(answeredRequests(client).at(-1)).toEqual({
      type: "answer.request",
      question: numberInstruction([
        "Первый вопрос?",
        "Второй вопрос?",
        "Третий вопрос?",
      ]),
    })
    expect(screen.queryByTestId("unanswered-questions")).not.toBeInTheDocument()
  })

  it("labels the action as the last five and keeps the older questions", async () => {
    const { client } = await renderActiveSession()
    collectQuestions(client, [
      "Первый вопрос?",
      "Второй вопрос?",
      "Третий вопрос?",
      "Четвёртый вопрос?",
      "Пятый вопрос?",
      "Шестой вопрос?",
      "Седьмой вопрос?",
    ])
    finishAnswer(client)

    fireEvent.click(
      within(unansweredList()).getByRole("button", {
        name: "Ответить на последние 5",
      }),
    )

    expect(answeredRequests(client).at(-1)).toEqual({
      type: "answer.request",
      question: numberInstruction([
        "Третий вопрос?",
        "Четвёртый вопрос?",
        "Пятый вопрос?",
        "Шестой вопрос?",
        "Седьмой вопрос?",
      ]),
    })
    expect(
      screen.getByRole("button", { name: "Неотвеченные вопросы (2)" }),
    ).toBeInTheDocument()
    expect(
      within(unansweredList()).queryByText("Третий вопрос?"),
    ).not.toBeInTheDocument()
    expect(within(unansweredList()).getByText("Первый вопрос?")).toBeInTheDocument()
    expect(within(unansweredList()).getByText("Второй вопрос?")).toBeInTheDocument()
    expect(
      within(unansweredList()).getByRole("button", { name: "Ответить все" }),
    ).toBeInTheDocument()
  })

  it("labels the action with the selected count and sends only those questions", async () => {
    const { client } = await renderActiveSession()
    collectQuestions(client, [
      "Первый вопрос?",
      "Второй вопрос?",
      "Третий вопрос?",
    ])
    finishAnswer(client)

    const list = unansweredList()
    fireEvent.click(
      within(list).getByRole("checkbox", {
        name: "Выбрать вопрос: Третий вопрос?",
      }),
    )
    fireEvent.click(
      within(list).getByRole("checkbox", {
        name: "Выбрать вопрос: Первый вопрос?",
      }),
    )

    fireEvent.click(
      within(list).getByRole("button", { name: "Ответить на 2" }),
    )

    expect(answeredRequests(client).at(-1)).toEqual({
      type: "answer.request",
      question: numberInstruction(["Первый вопрос?", "Третий вопрос?"]),
    })
    expect(
      screen.getByRole("button", { name: "Неотвеченные вопросы (1)" }),
    ).toBeInTheDocument()
    expect(within(unansweredList()).getByText("Второй вопрос?")).toBeInTheDocument()
    expect(
      within(unansweredList()).queryByText("Первый вопрос?"),
    ).not.toBeInTheDocument()
  })

  it("sends the latest five unanswered questions from the ask button and keeps the rest", async () => {
    const { client } = await renderActiveSession()

    collectQuestions(client, [
      "Первый неотвеченный вопрос?",
      "Второй неотвеченный вопрос?",
      "Третий неотвеченный вопрос?",
      "Четвёртый неотвеченный вопрос?",
      "Пятый неотвеченный вопрос?",
      "Шестой неотвеченный вопрос?",
      "Седьмой неотвеченный вопрос?",
    ])
    finishAnswer(client)

    expect(
      screen.getByRole("button", { name: "Неотвеченные вопросы (7)" }),
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "Спросить" }))

    expect(answeredRequests(client).at(-1)).toEqual({
      type: "answer.request",
      question: numberInstruction([
        "Третий неотвеченный вопрос?",
        "Четвёртый неотвеченный вопрос?",
        "Пятый неотвеченный вопрос?",
        "Шестой неотвеченный вопрос?",
        "Седьмой неотвеченный вопрос?",
      ]),
    })
    expect(
      screen.getByRole("button", { name: "Неотвеченные вопросы (2)" }),
    ).toBeInTheDocument()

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
      question: numberInstruction([
        "Первый неотвеченный вопрос?",
        "Второй неотвеченный вопрос?",
      ]),
    })
    expect(screen.queryByTestId("unanswered-questions")).not.toBeInTheDocument()
  })

  it("sends the checked questions from the ask button and keeps the rest", async () => {
    const { client } = await renderActiveSession()

    collectQuestions(client, [
      "Первый вопрос?",
      "Второй вопрос?",
      "Третий вопрос?",
    ])
    finishAnswer(client)

    const list = unansweredList()
    fireEvent.click(
      within(list).getByRole("checkbox", {
        name: "Выбрать вопрос: Третий вопрос?",
      }),
    )
    fireEvent.click(
      within(list).getByRole("checkbox", {
        name: "Выбрать вопрос: Первый вопрос?",
      }),
    )

    fireEvent.click(screen.getByRole("button", { name: "Спросить" }))

    expect(answeredRequests(client).at(-1)).toEqual({
      type: "answer.request",
      question: numberInstruction(["Первый вопрос?", "Третий вопрос?"]),
    })
    expect(
      screen.getByRole("button", { name: "Неотвеченные вопросы (1)" }),
    ).toBeInTheDocument()
    expect(within(unansweredList()).getByText("Второй вопрос?")).toBeInTheDocument()
    expect(
      within(unansweredList()).queryByText("Третий вопрос?"),
    ).not.toBeInTheDocument()
  })

  it("prefixes a single unanswered question with the numbering instruction", async () => {
    const { client } = await renderActiveSession()

    collectQuestions(client, ["Единственный вопрос?"])
    finishAnswer(client)

    fireEvent.click(screen.getByRole("button", { name: "Спросить" }))

    expect(answeredRequests(client).at(-1)).toEqual({
      type: "answer.request",
      question: numberInstruction(["Единственный вопрос?"]),
    })
    expect(screen.queryByTestId("unanswered-questions")).not.toBeInTheDocument()
  })

  it("falls back to the last two transcript sentences when the list is empty", async () => {
    const { client } = await renderActiveSession()

    emitTranscript(client, "segment-1", "Сегодня мы разобрали тему.")
    emitTranscript(client, "segment-2", "Лекция закончилась.")

    fireEvent.click(screen.getByRole("button", { name: "Спросить" }))

    expect(answeredRequests(client).at(-1)).toEqual({
      type: "answer.request",
      question: "Сегодня мы разобрали тему. Лекция закончилась.",
    })
  })

  it("does not duplicate a repeated unanswered question", async () => {
    const { client } = await renderActiveSession()

    collectQuestions(client)
    emitTranscript(client, "segment-repeat-1", "Как работает нейронная сеть?")
    emitTranscript(client, "segment-repeat-2", "  как работает   нейронная сеть  ")

    expect(
      screen.getByRole("button", { name: "Неотвеченные вопросы (1)" }),
    ).toBeInTheDocument()
    expect(within(unansweredList()).getAllByRole("checkbox")).toHaveLength(1)
  })

  it("keeps only the ten latest unanswered questions", async () => {
    const { client } = await renderActiveSession()

    collectQuestions(
      client,
      Array.from({ length: 12 }, (_, index) => `Вопрос ${index + 1}?`),
    )

    expect(
      screen.getByRole("button", { name: "Неотвеченные вопросы (10)" }),
    ).toBeInTheDocument()
    expect(
      within(unansweredList()).queryByText("Вопрос 1?"),
    ).not.toBeInTheDocument()
    expect(
      within(unansweredList()).queryByText("Вопрос 2?"),
    ).not.toBeInTheDocument()
    expect(within(unansweredList()).getByText("Вопрос 3?")).toBeInTheDocument()
    expect(within(unansweredList()).getByText("Вопрос 12?")).toBeInTheDocument()
  })

  it("clears unanswered questions when the session is reset", async () => {
    const { client } = await renderActiveSession()

    collectQuestions(client, ["Как работает нейронная сеть?"])
    expect(screen.getByTestId("unanswered-questions")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "Сбросить сессию" }))
    fireEvent.click(screen.getByRole("button", { name: "Сбросить" }))

    expect(screen.queryByTestId("unanswered-questions")).not.toBeInTheDocument()
  })

  it("clears unanswered questions when a new session starts", async () => {
    const { client } = await renderActiveSession()

    collectQuestions(client, ["Как работает нейронная сеть?"])
    expect(screen.getByTestId("unanswered-questions")).toBeInTheDocument()

    act(() =>
      client.emit(
        sessionStarted({ sessionId: "session-new", restored: false }),
      ),
    )

    expect(screen.queryByTestId("unanswered-questions")).not.toBeInTheDocument()
  })

  it("clears unanswered questions when the connection is lost", async () => {
    const { client } = await renderActiveSession()

    collectQuestions(client, ["Как работает нейронная сеть?"])
    expect(screen.getByTestId("unanswered-questions")).toBeInTheDocument()

    act(() => client.setStatus("closed"))

    expect(screen.queryByTestId("unanswered-questions")).not.toBeInTheDocument()
  })

  it("clears unanswered questions when the session ends", async () => {
    const { client } = await renderActiveSession()

    collectQuestions(client, ["Как работает нейронная сеть?"])
    expect(screen.getByTestId("unanswered-questions")).toBeInTheDocument()

    act(() =>
      client.emit({
        type: "session.ended",
        sessionId: "session-example-1",
        durationMs: 60_000,
      }),
    )

    expect(screen.queryByTestId("unanswered-questions")).not.toBeInTheDocument()
  })

  it("clears unanswered questions when the session expires", async () => {
    const { client } = await renderActiveSession()

    collectQuestions(client, ["Как работает нейронная сеть?"])
    expect(screen.getByTestId("unanswered-questions")).toBeInTheDocument()

    act(() =>
      client.emit({
        type: "error",
        code: "session_not_found",
        message: "Сессия не найдена или истекла. Начните новую.",
        recoverable: true,
      }),
    )

    expect(screen.queryByTestId("unanswered-questions")).not.toBeInTheDocument()
    expect(client.sentEvents.at(-1)).toEqual({ type: "session.start" })
  })

  it("starts a reload with an empty unanswered list", async () => {
    const { client, unmount } = await renderActiveSession()

    collectQuestions(client, ["Как работает нейронная сеть?"])
    expect(screen.getByTestId("unanswered-questions")).toBeInTheDocument()
    unmount()

    const reloadedClient = new FakeSessionClient()
    render(
      <App
        createSessionClient={() => reloadedClient}
        createAudioCapture={() => new FakeAudioCapture()}
        createWakeLock={() => new FakeWakeLock()}
      />,
    )
    await screen.findByText("работает")
    act(() => reloadedClient.setStatus("open"))
    act(() =>
      reloadedClient.emit(
        sessionStarted({ sessionId: "session-example-1", restored: true }),
      ),
    )
    await screen.findByText("готова")

    expect(screen.queryByTestId("unanswered-questions")).not.toBeInTheDocument()
    expect(answeredRequests(reloadedClient)).toEqual([])
  })

  it("keeps replayed question phrases out of the list and shows live ones", async () => {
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

    expect(screen.queryByTestId("unanswered-questions")).not.toBeInTheDocument()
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

    expect(
      screen.getByRole("button", { name: "Неотвеченные вопросы (1)" }),
    ).toBeInTheDocument()
  })
})

describe("multiple questions in one phrase", () => {
  it("lists every question from one phrase while an answer is streaming", async () => {
    const { client } = await renderActiveSession()
    emitTranscript(client, "segment-auto", "Почему небо голубое?")
    startAnswer(client)

    emitTranscript(
      client,
      "segment-multi",
      "Как работает сеть? Что такое AlmaPay? Зачем банку сеть?",
    )

    expect(
      screen.getByRole("button", { name: "Неотвеченные вопросы (3)" }),
    ).toBeInTheDocument()
    for (const question of [
      "Как работает сеть?",
      "Что такое AlmaPay?",
      "Зачем банку сеть?",
    ]) {
      expect(
        within(unansweredList()).getByRole("button", { name: question }),
      ).toBeInTheDocument()
    }

    finishAnswer(client)
  })

  it("lists comma-separated questions without question marks", async () => {
    const { client } = await renderActiveSession()
    emitTranscript(client, "segment-auto", "Почему небо голубое?")
    startAnswer(client)

    emitTranscript(
      client,
      "segment-commas",
      "почему небо голубое, как работает сеть, что такое AlmaPay",
    )

    expect(
      screen.getByRole("button", { name: "Неотвеченные вопросы (3)" }),
    ).toBeInTheDocument()

    finishAnswer(client)
  })

  it("auto-answers the last question and lists the earlier ones", async () => {
    const { client } = await renderActiveSession()

    emitTranscript(
      client,
      "segment-multi-auto",
      "Почему небо голубое? Как работает нейронная сеть?",
    )

    expect(answeredRequests(client)).toEqual([
      { type: "answer.request", question: "Как работает нейронная сеть?" },
    ])
    expect(
      screen.getByRole("button", { name: "Неотвеченные вопросы (1)" }),
    ).toBeInTheDocument()
    expect(
      within(unansweredList()).getByRole("button", {
        name: "Почему небо голубое?",
      }),
    ).toBeInTheDocument()
  })
})
