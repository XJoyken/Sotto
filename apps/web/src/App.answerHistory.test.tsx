import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { App } from "./App"
import { GENERAL_ANSWER_MARKER } from "./lib/answerMarkers"
import type {
  AnswerRecord,
  SessionStartedEvent,
  ServerEvent,
} from "./lib/contracts"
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

function answerRecord(overrides: Partial<AnswerRecord> = {}): AnswerRecord {
  return {
    answerId: "answer-1",
    question: "Что такое предел?",
    status: "done",
    text: "Предел функции.",
    error: null,
    createdAt: "2026-01-01T10:03:00+00:00",
    ...overrides,
  }
}

function historyEvent(answers: AnswerRecord[]): ServerEvent {
  return { type: "answer.history", answers }
}

async function renderSessionApp(options: { attach?: boolean } = {}) {
  const { attach = true } = options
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
  if (attach) {
    act(() => client.setStatus("open"))
    act(() => client.emit(sessionStarted()))
    await screen.findByText("готова")
  }
  return { client, capture, wakeLock }
}

async function startActiveSession(client: FakeSessionClient): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Слушать лекцию" }))
  })
  act(() =>
    client.emit(
      sessionStarted({ sessionId: "session-example-1", restored: true }),
    ),
  )
  await screen.findByText("активна")
}

function ask(client: FakeSessionClient, question = "Что такое ML?"): void {
  fireEvent.change(screen.getByLabelText("Задать свой вопрос"), {
    target: { value: question },
  })
  fireEvent.click(screen.getByRole("button", { name: "Спросить" }))
  expect(client.sentEvents.at(-1)).toEqual({
    type: "answer.request",
    question: question.trim(),
  })
}

function completeAnswer(
  client: FakeSessionClient,
  {
    answerId = "answer-1",
    question = "Что такое ML?",
    text = "Ответ ассистента.",
  }: { answerId?: string; question?: string; text?: string } = {},
): void {
  act(() => client.emit({ type: "answer.started", answerId, question }))
  act(() => client.emit({ type: "answer.done", answerId, text }))
}

function historyCards(): HTMLElement[] {
  return within(screen.getByTestId("answer-history")).queryAllByTestId(
    /^answer-answer-/,
  )
}

async function restoreHistory(
  answers: AnswerRecord[],
  client: FakeSessionClient,
): Promise<void> {
  act(() => client.setStatus("open"))
  act(() =>
    client.emit(
      sessionStarted({
        sessionId: "session-saved",
        restored: true,
      }),
    ),
  )
  act(() => client.emit(historyEvent(answers)))
  await screen.findByTestId("answer-history")
}

describe("answer history", () => {
  it("restores every answer newest first with only the latest one expanded", async () => {
    window.localStorage.setItem("sotto:session-id", "session-saved")
    const { client } = await renderSessionApp({ attach: false })

    await restoreHistory(
      [
        answerRecord({
          answerId: "answer-old",
          question: "Старый вопрос",
          text: "Старый ответ.",
          createdAt: "2026-01-01T10:03:00+00:00",
        }),
        answerRecord({
          answerId: "answer-new",
          question: "Новый вопрос",
          text: "Новый ответ.",
          createdAt: "2026-01-01T10:05:00+00:00",
        }),
      ],
      client,
    )

    const cards = historyCards()
    expect(cards.map((card) => card.getAttribute("data-testid"))).toEqual([
      "answer-answer-new",
      "answer-answer-old",
    ])

    const newest = cards[0]
    expect(within(newest).getByText("Вопрос: Новый вопрос")).toBeInTheDocument()
    expect(within(newest).getByText("Новый ответ.")).toBeInTheDocument()
    const time = within(newest).getByTestId("answer-time-answer-new")
    expect(time).toHaveAttribute("datetime", "2026-01-01T10:05:00+00:00")
    expect(time.textContent).toMatch(/^\d{2}:\d{2}$/)

    const older = cards[1]
    expect(within(older).getByText("Вопрос: Старый вопрос")).toBeInTheDocument()
    expect(within(older).queryByText("Старый ответ.")).not.toBeInTheDocument()
  })

  it("stores restored history once per answerId", async () => {
    window.localStorage.setItem("sotto:session-id", "session-saved")
    const { client } = await renderSessionApp({ attach: false })

    await restoreHistory(
      [
        answerRecord({
          answerId: "answer-repeat",
          question: "Повторный вопрос",
          text: "Старый текст.",
          createdAt: "2026-01-01T10:03:00+00:00",
        }),
        answerRecord({
          answerId: "answer-repeat",
          question: "Повторный вопрос",
          text: "Обновлённый текст.",
          createdAt: "2026-01-01T10:05:00+00:00",
        }),
      ],
      client,
    )

    const cards = historyCards()
    expect(cards).toHaveLength(1)
    expect(cards[0]).toHaveTextContent("Обновлённый текст.")
    expect(cards[0]).not.toHaveTextContent("Старый текст.")
  })

  it("keeps previous answers when a new question is asked and answered", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    ask(client, "Первый вопрос")
    completeAnswer(client, {
      answerId: "answer-1",
      question: "Первый вопрос",
      text: "Первый ответ.",
    })

    expect(historyCards()).toHaveLength(1)
    expect(historyCards()[0]).toHaveTextContent("Первый ответ.")

    ask(client, "Второй вопрос")
    expect(historyCards()).toHaveLength(1)
    expect(historyCards()[0]).toHaveTextContent("Первый ответ.")

    completeAnswer(client, {
      answerId: "answer-2",
      question: "Второй вопрос",
      text: "Второй ответ.",
    })

    const cards = historyCards()
    expect(cards.map((card) => card.getAttribute("data-testid"))).toEqual([
      "answer-answer-2",
      "answer-answer-1",
    ])
    expect(within(cards[0]).getByText("Второй ответ.")).toBeInTheDocument()
    expect(within(cards[1]).queryByText("Первый ответ.")).not.toBeInTheDocument()
  })

  it("streams the active answer above the history and moves it into the history when done", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    ask(client, "Почему небо голубое?")
    act(() =>
      client.emit({
        type: "answer.started",
        answerId: "answer-live",
        question: "Почему небо голубое?",
      }),
    )
    act(() =>
      client.emit({
        type: "answer.delta",
        answerId: "answer-live",
        text: "Из-за ",
      }),
    )
    act(() =>
      client.emit({
        type: "answer.delta",
        answerId: "answer-live",
        text: "рассеяния.",
      }),
    )

    const active = screen.getByTestId("answer")
    expect(active).toHaveAttribute("data-status", "streaming")
    expect(active).toHaveTextContent("Из-за рассеяния.")
    expect(within(active).getByText("Вопрос: Почему небо голубое?")).toBeInTheDocument()
    const time = within(active).getByTestId("answer-time-answer-live")
    expect(time).toHaveAttribute("datetime", expect.any(String))
    expect(time.textContent).toMatch(/^\d{2}:\d{2}$/)
    expect(active.querySelector('[aria-live="polite"]')).not.toBeNull()

    act(() =>
      client.emit({
        type: "answer.done",
        answerId: "answer-live",
        text: "Из-за рассеяния.",
      }),
    )

    expect(screen.queryByTestId("answer")).not.toBeInTheDocument()
    const card = screen.getByTestId("answer-answer-live")
    expect(card).toHaveAttribute("data-status", "done")
    expect(card).toHaveTextContent("Из-за рассеяния.")
  })

  it("expands and collapses an older answer on tap", async () => {
    window.localStorage.setItem("sotto:session-id", "session-saved")
    const { client } = await renderSessionApp({ attach: false })
    await restoreHistory(
      [
        answerRecord({
          answerId: "answer-old",
          question: "Старый вопрос",
          text: "Старый ответ.",
          createdAt: "2026-01-01T10:03:00+00:00",
        }),
        answerRecord({
          answerId: "answer-new",
          question: "Новый вопрос",
          text: "Новый ответ.",
          createdAt: "2026-01-01T10:05:00+00:00",
        }),
      ],
      client,
    )

    const older = screen.getByTestId("answer-answer-old")
    expect(within(older).queryByText("Старый ответ.")).not.toBeInTheDocument()

    const expand = within(older).getByRole("button", {
      name: "Развернуть ответ: Старый вопрос",
    })
    expect(expand).toHaveAttribute("aria-expanded", "false")

    fireEvent.click(expand)

    expect(within(older).getByText("Старый ответ.")).toBeInTheDocument()
    expect(
      within(older).getByRole("button", {
        name: "Свернуть ответ: Старый вопрос",
      }),
    ).toHaveAttribute("aria-expanded", "true")

    fireEvent.click(
      within(older).getByRole("button", {
        name: "Свернуть ответ: Старый вопрос",
      }),
    )

    expect(within(older).queryByText("Старый ответ.")).not.toBeInTheDocument()
  })

  it("copies any answer without the general marker", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    })
    window.localStorage.setItem("sotto:session-id", "session-saved")
    const { client } = await renderSessionApp({ attach: false })
    await restoreHistory(
      [
        answerRecord({
          answerId: "answer-general",
          question: "Общий вопрос",
          text: `${GENERAL_ANSWER_MARKER} Общий ответ.`,
          createdAt: "2026-01-01T10:03:00+00:00",
        }),
        answerRecord({
          answerId: "answer-plain",
          question: "Обычный вопрос",
          text: "Обычный ответ.",
          createdAt: "2026-01-01T10:05:00+00:00",
        }),
      ],
      client,
    )

    const general = screen.getByTestId("answer-answer-general")
    expect(within(general).getByTestId("general-answer-badge")).toHaveTextContent(
      "Общий ответ",
    )
    expect(general).not.toHaveTextContent(GENERAL_ANSWER_MARKER)

    fireEvent.click(
      within(general).getByRole("button", { name: "Копировать" }),
    )

    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Общий ответ."))
    expect(
      within(general).getByRole("button", { name: "Скопировано" }),
    ).toBeInTheDocument()

    const plain = screen.getByTestId("answer-answer-plain")
    fireEvent.click(within(plain).getByRole("button", { name: "Копировать" }))

    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Обычный ответ."))
    expect(
      within(plain).getByRole("button", { name: "Скопировано" }),
    ).toBeInTheDocument()
  })

  it("shows restored error records with the question and the error text", async () => {
    window.localStorage.setItem("sotto:session-id", "session-saved")
    const { client } = await renderSessionApp({ attach: false })
    await restoreHistory(
      [
        answerRecord({
          answerId: "answer-failed",
          question: "Почему небо голубое?",
          status: "error",
          text: null,
          error: "Не удалось получить ответ. Попробуйте ещё раз.",
          createdAt: "2026-01-01T10:03:00+00:00",
        }),
      ],
      client,
    )

    const card = screen.getByTestId("answer-answer-failed")
    expect(card).toHaveAttribute("data-status", "error")
    expect(within(card).getByText("Вопрос: Почему небо голубое?")).toBeInTheDocument()
    expect(card).toHaveTextContent("Не удалось получить ответ. Попробуйте ещё раз.")
    expect(
      within(card).queryByRole("button", { name: "Копировать" }),
    ).not.toBeInTheDocument()
  })

  it("turns a live model error into an error record in the history", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    ask(client, "Почему небо голубое?")
    act(() =>
      client.emit({
        type: "answer.started",
        answerId: "answer-failed-live",
        question: "Почему небо голубое?",
      }),
    )
    act(() =>
      client.emit({
        type: "error",
        code: "llm_failed",
        message: "Не удалось получить ответ.",
        recoverable: true,
      }),
    )

    const card = screen.getByTestId("answer-answer-failed-live")
    expect(card).toHaveAttribute("data-status", "error")
    expect(card).toHaveTextContent("Вопрос: Почему небо голубое?")
    expect(card).toHaveTextContent("Не удалось получить ответ.")
    expect(screen.queryByTestId("answer")).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Спросить" })).toBeEnabled()
    expect(
      screen.queryByRole("button", { name: "Повторить" }),
    ).not.toBeInTheDocument()
  })

  it("clears the history when a restored session reports an empty history", async () => {
    window.localStorage.setItem("sotto:session-id", "session-saved")
    const { client } = await renderSessionApp({ attach: false })
    await restoreHistory(
      [
        answerRecord({
          answerId: "answer-old",
          question: "Старый вопрос",
          text: "Старый ответ.",
        }),
      ],
      client,
    )
    expect(historyCards()).toHaveLength(1)

    act(() =>
      client.emit(
        sessionStarted({
          sessionId: "session-saved",
          restored: true,
        }),
      ),
    )
    act(() => client.emit(historyEvent([])))

    expect(historyCards()).toHaveLength(0)
    expect(screen.getByText("Ответы появятся здесь.")).toBeInTheDocument()
  })

  it("clears the history when a new session starts or the old one is reset", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    ask(client, "Вопрос до сброса")
    completeAnswer(client, {
      answerId: "answer-before-reset",
      question: "Вопрос до сброса",
      text: "Ответ до сброса.",
    })
    expect(historyCards()).toHaveLength(1)

    act(() =>
      client.emit(
        sessionStarted({
          sessionId: "session-new",
          restored: false,
        }),
      ),
    )

    expect(historyCards()).toHaveLength(0)
    expect(screen.getByText("Ответы появятся здесь.")).toBeInTheDocument()

    ask(client, "Вопрос перед сбросом")
    completeAnswer(client, {
      answerId: "answer-before-reset-2",
      question: "Вопрос перед сбросом",
      text: "Ответ перед сбросом.",
    })
    expect(historyCards()).toHaveLength(1)

    fireEvent.click(screen.getByRole("button", { name: "Сбросить сессию" }))
    fireEvent.click(screen.getByRole("button", { name: "Сбросить" }))
    act(() =>
      client.emit({
        type: "session.ended",
        sessionId: "session-example-1",
        durationMs: 60_000,
      }),
    )

    expect(historyCards()).toHaveLength(0)
    expect(screen.getByText("Ответы появятся здесь.")).toBeInTheDocument()
  })
})
