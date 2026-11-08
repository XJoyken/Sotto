import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { App } from "./App"
import { FakeSessionClient } from "./test/fakeSessionClient"
import { loadServerFixture } from "./test/fixtures"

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
})

async function renderSessionApp(): Promise<FakeSessionClient> {
  const client = new FakeSessionClient()
  render(<App createSessionClient={() => client} />)
  await screen.findByText("работает")
  return client
}

async function startActiveSession(client: FakeSessionClient): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Начать сессию" }))
  act(() => client.setStatus("open"))
  act(() => client.emit(loadServerFixture("session.started")))
  await screen.findByText("активна")
}

describe("session UI with a fake SessionClient", () => {
  it("starts a session with the lecture context and shows active status", async () => {
    const client = await renderSessionApp()

    fireEvent.change(screen.getByLabelText("Контекст лекции"), {
      target: { value: "  Тема занятия  " },
    })
    fireEvent.click(screen.getByRole("button", { name: "Начать сессию" }))

    expect(client.connectCalls).toBe(1)
    expect(screen.getByText("подключение…")).toBeInTheDocument()
    expect(screen.getByText("запускается…")).toBeInTheDocument()

    act(() => client.setStatus("open"))

    expect(client.sentEvents).toEqual([
      { type: "session.start", context: "Тема занятия" },
    ])

    act(() => client.emit(loadServerFixture("session.started")))

    expect(screen.getByText("активна")).toBeInTheDocument()
    expect(screen.getByText("подключено")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Остановить" })).toBeEnabled()
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("starts without context when the field is empty", async () => {
    const client = await renderSessionApp()

    fireEvent.click(screen.getByRole("button", { name: "Начать сессию" }))
    act(() => client.setStatus("open"))

    expect(client.sentEvents).toEqual([{ type: "session.start" }])
  })

  it("stops the session and shows the ended status", async () => {
    const client = await renderSessionApp()
    await startActiveSession(client)

    fireEvent.click(screen.getByRole("button", { name: "Остановить" }))

    expect(client.sentEvents.at(-1)).toEqual({ type: "session.stop" })
    expect(screen.getByText("завершается…")).toBeInTheDocument()

    act(() => client.emit(loadServerFixture("session.ended")))

    expect(screen.getByText("завершена")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Начать сессию" })).toBeEnabled()
  })

  it("limits the context to 4000 characters and shows a counter", async () => {
    await renderSessionApp()

    const textarea = screen.getByLabelText("Контекст лекции")
    expect(textarea).toHaveAttribute("maxlength", "4000")

    fireEvent.change(textarea, { target: { value: "x".repeat(4001) } })

    expect(textarea).toHaveValue("x".repeat(4000))
    expect(screen.getByText("4000 / 4000")).toBeInTheDocument()
  })

  it("shows connection and session status changes and reports a lost connection", async () => {
    const client = await renderSessionApp()

    expect(screen.getByText("не подключено")).toBeInTheDocument()
    expect(screen.getByText("не начата")).toBeInTheDocument()

    act(() => client.setStatus("connecting"))
    expect(screen.getByText("подключение…")).toBeInTheDocument()

    act(() => client.setStatus("open"))
    expect(screen.getByText("подключено")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "Начать сессию" }))
    act(() => client.emit(loadServerFixture("session.started")))
    expect(screen.getByText("активна")).toBeInTheDocument()

    act(() => client.setStatus("closed"))

    expect(screen.getByText("закрыто")).toBeInTheDocument()
    expect(screen.getByText("не начата")).toBeInTheDocument()
    expect(screen.getByRole("alert")).toHaveTextContent(/соединение потеряно/i)
  })

  it("shows a server error without ending the active session", async () => {
    const client = await renderSessionApp()
    await startActiveSession(client)

    act(() => client.emit(loadServerFixture("error")))

    expect(screen.getByRole("alert")).toHaveTextContent("Некорректное событие.")
    expect(screen.getByText("активна")).toBeInTheDocument()
  })
})
