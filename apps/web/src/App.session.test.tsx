import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { App } from "./App"
import { GENERAL_ANSWER_MARKER } from "./lib/answerMarkers"
import type { SessionStartedEvent } from "./lib/contracts"
import { FakeAudioCapture } from "./test/fakeAudioCapture"
import { FakeSessionClient } from "./test/fakeSessionClient"
import { FakeWakeLock } from "./test/fakeWakeLock"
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

const originalToBlob = HTMLCanvasElement.prototype.toBlob
const originalCreateElement = document.createElement.bind(document)

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  if (originalToBlob === undefined) {
    delete (HTMLCanvasElement.prototype as { toBlob?: unknown }).toBlob
  } else {
    Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
      configurable: true,
      writable: true,
      value: originalToBlob,
    })
  }
  if (originalCreateObjectURL === undefined) {
    delete (URL as { createObjectURL?: unknown }).createObjectURL
  } else {
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: originalCreateObjectURL,
    })
  }
  if (originalRevokeObjectURL === undefined) {
    delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL
  } else {
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: originalRevokeObjectURL,
    })
  }
  window.localStorage.clear()
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "visible",
  })
})

function installPhotoPipeline(width = 4000, height = 3000) {
  const bitmap = { width, height, close: vi.fn() }
  const createImageBitmapMock = vi.fn().mockResolvedValue(bitmap)
  vi.stubGlobal("createImageBitmap", createImageBitmapMock)

  const drawImage = vi.fn()
  let renderedCanvas: HTMLCanvasElement | null = null
  const createElement = originalCreateElement
  vi.spyOn(document, "createElement").mockImplementation(
    ((tagName: string, options?: ElementCreationOptions) => {
      const element = createElement(tagName, options)
      if (tagName === "canvas") {
        renderedCanvas = element as HTMLCanvasElement
      }
      return element
    }) as typeof document.createElement,
  )
  const context = { drawImage } as unknown as CanvasRenderingContext2D
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    (() => context) as unknown as typeof HTMLCanvasElement.prototype.getContext,
  )

  let blobArgs: { type?: string; quality?: number } | null = null
  Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
    configurable: true,
    writable: true,
    value: (callback: BlobCallback, type?: string, quality?: number) => {
      blobArgs = { type, quality }
      callback(new Blob(["jpeg body"], { type: "image/jpeg" }))
    },
  })

  return {
    bitmap,
    createImageBitmapMock,
    drawImage,
    get renderedCanvas() {
      return renderedCanvas
    },
    get blobArgs() {
      return blobArgs
    },
  }
}

async function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  })
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"))
  })
}

type RenderedSession = {
  client: FakeSessionClient
  capture: FakeAudioCapture
  wakeLock: FakeWakeLock
}

type RenderOptions = {
  attach?: boolean
}

type MaterialFixture = {
  id: string
  name: string
  size: number
  kind: "slides" | "photo"
  mime: string
  chars: number
  has_preview?: boolean
}

function sessionStarted(
  overrides: Partial<Omit<SessionStartedEvent, "type">> = {},
): SessionStartedEvent {
  const base = loadServerFixture("session.started")
  if (base.type !== "session.started") {
    throw new Error("session.started fixture expected")
  }
  return { ...base, ...overrides }
}

function healthResponse() {
  return {
    ok: true,
    status: 200,
    json: async () => ({ status: "ok", version: "0.1.0" }),
  }
}

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }
}

function blobResponse(type: string, body = "material bytes") {
  return {
    ok: true,
    status: 200,
    blob: async () => new Blob([body], { type }),
  }
}

function mockApiFetch({ materials = [] }: { materials?: MaterialFixture[] } = {}) {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === "/api/health") {
      return Promise.resolve(healthResponse())
    }
    if (url === "/api/materials" && (init?.method ?? "GET") === "GET") {
      return Promise.resolve(jsonResponse({ files: materials }))
    }
    if (url.endsWith("/preview")) {
      return Promise.resolve(blobResponse("image/png", "preview bytes"))
    }
    if (url.endsWith("/content")) {
      return Promise.resolve(blobResponse("application/pdf", "content bytes"))
    }
    return Promise.resolve(jsonResponse({ files: [] }))
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

const originalCreateObjectURL = URL.createObjectURL
const originalRevokeObjectURL = URL.revokeObjectURL

function stubObjectUrls(url = "blob:material") {
  const createObjectURL = vi.fn().mockReturnValue(url)
  const revokeObjectURL = vi.fn()
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    writable: true,
    value: createObjectURL,
  })
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    writable: true,
    value: revokeObjectURL,
  })
  return { createObjectURL, revokeObjectURL }
}

async function renderSessionApp(options: RenderOptions = {}): Promise<RenderedSession> {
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
    act(() => client.emit(sessionStarted({ context: null })))
    await screen.findByText("готова")
  }
  return { client, capture, wakeLock }
}

async function clickStart(): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Слушать лекцию" }))
  })
}

async function renderRestoredMaterials(materials: MaterialFixture[]) {
  window.localStorage.setItem("sotto:session-id", "session-saved")
  const fetchMock = mockApiFetch({ materials })
  const rendered = await renderSessionApp({ attach: false })
  act(() => rendered.client.setStatus("open"))
  act(() =>
    rendered.client.emit(
      sessionStarted({ sessionId: "session-saved", restored: true }),
    ),
  )
  return { ...rendered, fetchMock }
}

async function startActiveSession(
  client: FakeSessionClient,
  sessionId = "session-example-1",
): Promise<void> {
  await clickStart()
  act(() => client.emit(sessionStarted({ sessionId, context: null, restored: true })))
  await screen.findByText("активна")
}

describe("session UI with a fake SessionClient", () => {
  it("connects and creates a workspace session on page open without the microphone", async () => {
    const { client, capture } = await renderSessionApp({ attach: false })

    expect(client.connectCalls).toBe(1)
    expect(capture.startCalls).toBe(0)

    act(() => client.setStatus("open"))

    expect(client.sentEvents).toEqual([{ type: "session.start" }])
    expect(screen.getByText("подключено")).toBeInTheDocument()

    act(() => client.emit(sessionStarted({ context: null })))

    expect(await screen.findByText("готова")).toBeInTheDocument()
    expect(capture.startCalls).toBe(0)
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(window.localStorage.getItem("sotto:session-id")).toBe("session-example-1")
    expect(screen.getByRole("button", { name: "Слушать лекцию" })).toBeEnabled()
  })

  it("starts the microphone on demand without creating a second session", async () => {
    const { client, capture } = await renderSessionApp()

    await clickStart()

    expect(capture.startCalls).toBe(1)
    expect(screen.getByText("подключается…")).toBeInTheDocument()
    expect(client.sentEvents).toEqual([
      { type: "session.start" },
      { type: "session.restore", sessionId: "session-example-1" },
    ])

    act(() =>
      client.emit(
        sessionStarted({
          sessionId: "session-example-1",
          context: null,
          restored: true,
        }),
      ),
    )

    expect(await screen.findByText("активна")).toBeInTheDocument()
    expect(screen.getByText("идёт распознавание")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Остановить" })).toBeEnabled()
  })

  it("shows a clear Russian error and keeps the workspace session when the microphone is denied", async () => {
    const { client, capture } = await renderSessionApp()
    capture.failWith = new Error("Permission denied")

    await clickStart()

    expect(await screen.findByRole("alert")).toHaveTextContent(/микрофон/i)
    expect(capture.startCalls).toBe(1)
    expect(client.connectCalls).toBe(1)
    expect(client.sentEvents).toEqual([{ type: "session.start" }])
    expect(screen.getByText("готова")).toBeInTheDocument()
    expect(window.localStorage.getItem("sotto:session-id")).toBe("session-example-1")
  })

  it("sends the typed context when a new session starts after the previous one ended", async () => {
    const { client } = await renderSessionApp()

    act(() => client.emit(loadServerFixture("session.ended")))
    fireEvent.change(screen.getByLabelText("Контекст лекции"), {
      target: { value: "  Новая тема  " },
    })

    await clickStart()

    expect(client.sentEvents.at(-1)).toEqual({
      type: "session.start",
      context: "Новая тема",
    })
  })

  it("updates the lecture context on the server while the session is ready", async () => {
    const { client } = await renderSessionApp()

    fireEvent.change(screen.getByLabelText("Контекст лекции"), {
      target: { value: "  Тема: пределы функций  " },
    })

    expect(client.sentEvents.at(-1)).toEqual({
      type: "session.context",
      context: "Тема: пределы функций",
    })
  })

  it("updates the lecture context on the server while recording is paused", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    fireEvent.click(screen.getByRole("button", { name: "Остановить" }))
    act(() =>
      client.emit({ type: "session.paused", sessionId: "session-example-1" }),
    )

    fireEvent.change(screen.getByLabelText("Контекст лекции"), {
      target: { value: "Тема на паузе" },
    })

    expect(client.sentEvents.at(-1)).toEqual({
      type: "session.context",
      context: "Тема на паузе",
    })
  })

  it("restores the session before sending the context edited while disconnected", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    act(() => client.setStatus("closed"))
    const sentBeforeEdit = client.sentEvents.length
    fireEvent.change(screen.getByLabelText("Контекст лекции"), {
      target: { value: "Тема после обрыва" },
    })

    expect(client.sentEvents.slice(sentBeforeEdit)).toEqual([])

    fireEvent.click(screen.getByRole("button", { name: "Подключиться снова" }))
    act(() => client.setStatus("open"))

    expect(client.sentEvents.slice(sentBeforeEdit)).toEqual([
      { type: "session.restore", sessionId: "session-example-1" },
    ])

    act(() =>
      client.emit(
        sessionStarted({
          sessionId: "session-example-1",
          context: "Тема до обрыва",
          restored: true,
        }),
      ),
    )

    expect(client.sentEvents.slice(sentBeforeEdit)).toEqual([
      { type: "session.restore", sessionId: "session-example-1" },
      { type: "session.context", context: "Тема после обрыва" },
    ])
    expect(screen.getByLabelText("Контекст лекции")).toHaveValue(
      "Тема после обрыва",
    )
  })

  it("restores the stored session before sending any context on reload", async () => {
    window.localStorage.setItem("sotto:session-id", "session-saved")
    mockApiFetch()
    const { client } = await renderSessionApp({ attach: false })

    act(() => client.setStatus("open"))

    expect(client.sentEvents).toEqual([
      { type: "session.restore", sessionId: "session-saved" },
    ])

    act(() =>
      client.emit(
        sessionStarted({
          sessionId: "session-saved",
          context: "Тема из прошлой лекции",
          restored: true,
        }),
      ),
    )

    expect(screen.getByLabelText("Контекст лекции")).toHaveValue(
      "Тема из прошлой лекции",
    )
    expect(client.sentEvents).toEqual([
      { type: "session.restore", sessionId: "session-saved" },
    ])
  })

  it("sends captured audio frames only while the session is active", async () => {
    const { client, capture } = await renderSessionApp()

    const beforeStart = new Uint8Array([1, 1]).buffer
    act(() => capture.emitFrame(beforeStart))
    expect(client.sentAudio).toEqual([])

    await startActiveSession(client)

    const activeFrame = new Uint8Array([2, 2]).buffer
    act(() => capture.emitFrame(activeFrame))

    expect(client.sentAudio).toEqual([activeFrame])
  })

  it("restores the saved session with transcript, materials, and a restored hint", async () => {
    window.localStorage.setItem("sotto:session-id", "session-saved")
    const fetchMock = mockApiFetch({
      materials: [
        {
          id: "slide-1",
          name: "конспект.pdf",
          size: 2048,
          kind: "slides",
          mime: "application/pdf",
          chars: 100,
        },
        {
          id: "photo-1",
          name: "доска.png",
          size: 3 * 1024 * 1024,
          kind: "photo",
          mime: "image/png",
          chars: 0,
        },
      ],
    })
    const { client, capture } = await renderSessionApp({ attach: false })

    act(() => client.setStatus("open"))

    expect(client.sentEvents).toEqual([
      { type: "session.restore", sessionId: "session-saved" },
    ])
    expect(capture.startCalls).toBe(0)

    const startedAt = new Date(Date.now() - 37 * 60_000).toISOString()
    act(() =>
      client.emit(
        sessionStarted({
          sessionId: "session-saved",
          startedAt,
          restored: true,
        }),
      ),
    )
    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-old",
        text: "Фраза из прежней лекции",
        startMs: 1_000,
        endMs: 2_000,
      }),
    )

    expect(await screen.findByText("Фраза из прежней лекции")).toBeInTheDocument()
    expect(await screen.findByText(/конспект\.pdf/)).toBeInTheDocument()
    expect(screen.getByTestId("material-slide-1")).toHaveTextContent("2 КБ")
    expect(screen.getByTestId("material-photo-1")).toHaveTextContent("доска.png")
    expect(screen.getByTestId("material-photo-1")).toHaveTextContent("3.0 МБ")
    const hint = screen.getByTestId("restored-session-hint")
    expect(hint).toHaveTextContent(/восстановлена/i)
    expect(hint).toHaveTextContent(/начата/i)
    expect(hint).toHaveTextContent(/37 мин/)
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/materials",
      expect.objectContaining({
        headers: { "X-Session-Id": "session-saved" },
      }),
    )
    expect(client.sentEvents.some((event) => event.type === "session.start")).toBe(
      false,
    )
  })

  it("restores the lecture context with the saved session after reload", async () => {
    window.localStorage.setItem("sotto:session-id", "session-saved")
    mockApiFetch()
    const { client } = await renderSessionApp({ attach: false })

    act(() => client.setStatus("open"))
    act(() =>
      client.emit(
        sessionStarted({
          sessionId: "session-saved",
          context: "Тема из прошлой лекции",
          restored: true,
        }),
      ),
    )

    expect(await screen.findByText("готова")).toBeInTheDocument()
    expect(screen.getByLabelText("Контекст лекции")).toHaveValue(
      "Тема из прошлой лекции",
    )
  })

  it("does not resend an unchanged context before recording continues", async () => {
    const { client } = await renderSessionApp()

    fireEvent.change(screen.getByLabelText("Контекст лекции"), {
      target: { value: "Тема занятия" },
    })
    const sentBeforeStart = client.sentEvents.length

    await clickStart()

    expect(client.sentEvents.slice(sentBeforeStart)).toEqual([
      { type: "session.restore", sessionId: "session-example-1" },
    ])
  })

  it("starts a fresh session silently when the saved session is gone", async () => {
    window.localStorage.setItem("sotto:session-id", "session-expired")
    const { client } = await renderSessionApp({ attach: false })

    act(() => client.setStatus("open"))
    act(() =>
      client.emit({
        type: "error",
        code: "session_not_found",
        message: "Сессия не найдена или истекла. Начните новую.",
        recoverable: true,
      }),
    )

    expect(client.sentEvents).toEqual([
      { type: "session.restore", sessionId: "session-expired" },
      { type: "session.start" },
    ])
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()

    act(() => client.emit(sessionStarted({ sessionId: "session-new", context: null })))

    expect(await screen.findByText("готова")).toBeInTheDocument()
    expect(window.localStorage.getItem("sotto:session-id")).toBe("session-new")
  })

  it("quietly starts a new session when the server reports the old one is gone", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    fireEvent.click(screen.getByRole("button", { name: "Остановить" }))
    act(() =>
      client.emit({
        type: "error",
        code: "session_not_found",
        message: "Сессия не найдена или истекла. Начните новую.",
        recoverable: true,
      }),
    )

    expect(client.sentEvents.at(-1)).toEqual({ type: "session.start" })
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()

    act(() => client.emit(sessionStarted({ sessionId: "session-new", context: null })))

    expect(await screen.findByText("готова")).toBeInTheDocument()
    expect(window.localStorage.getItem("sotto:session-id")).toBe("session-new")
  })

  it("treats a lost-session error by code, not by message text", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    const sentBeforeError = client.sentEvents.length
    act(() =>
      client.emit({
        type: "error",
        code: "invalid_event",
        message: "Сначала начните сессию.",
        recoverable: true,
      }),
    )

    expect(screen.getByRole("alert")).toHaveTextContent("Сначала начните сессию.")
    expect(client.sentEvents.slice(sentBeforeError)).toEqual([])
    expect(screen.getByText("активна")).toBeInTheDocument()
    expect(window.localStorage.getItem("sotto:session-id")).toBe("session-example-1")
  })

  it("pauses recording, keeps the lecture data, and restores the same session", async () => {
    const { client, capture } = await renderSessionApp()
    await startActiveSession(client)

    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-1",
        text: "Фраза до остановки",
        startMs: 1_000,
        endMs: 3_000,
      }),
    )

    fireEvent.click(screen.getByRole("button", { name: "Остановить" }))

    expect(capture.stopCalls).toBe(1)
    expect(client.sentEvents.at(-1)).toEqual({ type: "session.stop" })
    expect(screen.getByText("приостанавливается…")).toBeInTheDocument()

    act(() =>
      client.emit({
        type: "session.paused",
        sessionId: "session-example-1",
      }),
    )

    expect(screen.getByText("пауза записи")).toBeInTheDocument()
    expect(screen.getByText("Фраза до остановки")).toBeInTheDocument()
    expect(window.localStorage.getItem("sotto:session-id")).toBe("session-example-1")

    await clickStart()

    expect(capture.startCalls).toBe(2)
    expect(client.sentEvents.at(-1)).toEqual({
      type: "session.restore",
      sessionId: "session-example-1",
    })

    act(() =>
      client.emit(
        sessionStarted({
          sessionId: "session-example-1",
          restored: true,
        }),
      ),
    )
    expect(await screen.findByText("активна")).toBeInTheDocument()

    act(() => {
      client.emit({
        type: "transcript.final",
        segmentId: "segment-1",
        text: "Фраза до остановки",
        startMs: 1_000,
        endMs: 3_000,
      })
      client.emit({
        type: "transcript.final",
        segmentId: "segment-2",
        text: "Фраза после продолжения",
        startMs: 5_000,
        endMs: 6_000,
      })
    })

    expect(screen.getByText("Фраза до остановки")).toBeInTheDocument()
    expect(screen.getByText("Фраза после продолжения")).toBeInTheDocument()
    expect(screen.getAllByTestId(/transcript-entry-/)).toHaveLength(2)
  })

  it("asks for confirmation before resetting and starts a fresh workspace", async () => {
    window.localStorage.setItem("sotto:session-id", "session-old")
    mockApiFetch({
      materials: [
        {
          id: "slide-old",
          name: "старые.pdf",
          size: 2048,
          kind: "slides",
          mime: "application/pdf",
          chars: 100,
        },
      ],
    })
    const { client, capture } = await renderSessionApp({ attach: false })

    act(() => client.setStatus("open"))
    act(() =>
      client.emit(sessionStarted({ sessionId: "session-old", restored: true })),
    )
    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-old",
        text: "Старая стенограмма",
        startMs: 1_000,
        endMs: 2_000,
      }),
    )
    expect(await screen.findByText("старые.pdf")).toBeInTheDocument()
    await startActiveSession(client, "session-old")

    fireEvent.click(screen.getByRole("button", { name: "Сбросить сессию" }))

    expect(screen.getByText("Удалить материалы и стенограмму?")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "Отмена" }))

    expect(screen.queryByText("Удалить материалы и стенограмму?")).not.toBeInTheDocument()
    expect(
      client.sentEvents.some((event) => event.type === "session.reset"),
    ).toBe(false)

    const sentBeforeReset = client.sentEvents.length
    fireEvent.click(screen.getByRole("button", { name: "Сбросить сессию" }))
    fireEvent.click(screen.getByRole("button", { name: "Сбросить" }))

    expect(client.sentEvents.slice(sentBeforeReset)).toEqual([{ type: "session.reset" }])
    expect(capture.stopCalls).toBe(1)

    act(() => {
      client.emit({
        type: "session.ended",
        sessionId: "session-old",
        durationMs: 60_000,
      })
      client.emit(
        sessionStarted({
          sessionId: "session-new",
          context: null,
          restored: false,
        }),
      )
    })

    expect(await screen.findByText("готова")).toBeInTheDocument()
    expect(window.localStorage.getItem("sotto:session-id")).toBe("session-new")
    expect(screen.queryByText("Старая стенограмма")).not.toBeInTheDocument()
    expect(screen.queryByText("старые.pdf")).not.toBeInTheDocument()
    expect(
      client.sentEvents
        .slice(sentBeforeReset)
        .some((event) => event.type === "session.start"),
    ).toBe(false)
  })

  it("clears the workspace when the session ends at the duration limit", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-1",
        text: "Фраза перед лимитом",
        startMs: 1_000,
        endMs: 2_000,
      }),
    )

    act(() => {
      client.emit({
        type: "error",
        code: "session_limit",
        message: "Максимальная длительность сессии: 4 часа.",
        recoverable: false,
      })
      client.emit(loadServerFixture("session.ended"))
    })

    expect(screen.getByText("завершена")).toBeInTheDocument()
    expect(screen.queryByText("Фраза перед лимитом")).not.toBeInTheDocument()
    expect(window.localStorage.getItem("sotto:session-id")).toBeNull()
    expect(screen.getByRole("button", { name: "Слушать лекцию" })).toBeEnabled()
  })

  it("renders transcript.partial with a timestamp and updates the entry by segmentId", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    act(() =>
      client.emit({
        type: "transcript.partial",
        segmentId: "segment-1",
        text: "Первая версия фразы",
        startMs: 65_000,
        endMs: 70_000,
      }),
    )

    expect(screen.getByText("Первая версия фразы")).toBeInTheDocument()
    expect(screen.getByText("1:05")).toBeInTheDocument()
    expect(screen.getByTestId("transcript")).toHaveAttribute("aria-live", "polite")
    expect(screen.getByTestId("transcript-entry-segment-1")).toHaveAttribute(
      "data-status",
      "partial",
    )

    act(() =>
      client.emit({
        type: "transcript.partial",
        segmentId: "segment-1",
        text: "Обновлённая версия фразы",
        startMs: 65_000,
        endMs: 72_000,
      }),
    )

    expect(screen.queryByText("Первая версия фразы")).not.toBeInTheDocument()
    expect(screen.getByText("Обновлённая версия фразы")).toBeInTheDocument()
  })

  it("keeps separate transcript entries for different segments in timestamp order", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    act(() => {
      client.emit({
        type: "transcript.partial",
        segmentId: "segment-2",
        text: "Вторая фраза",
        startMs: 12_000,
        endMs: 14_000,
      })
      client.emit({
        type: "transcript.partial",
        segmentId: "segment-1",
        text: "Первая фраза",
        startMs: 2_000,
        endMs: 4_000,
      })
    })

    const transcript = screen.getByTestId("transcript")
    expect(transcript).toHaveTextContent("Первая фраза")
    expect(transcript).toHaveTextContent("Вторая фраза")
    expect(transcript.textContent?.indexOf("Первая фраза")).toBeLessThan(
      transcript.textContent?.indexOf("Вторая фраза") ?? -1,
    )
  })

  it("replaces a partial entry with its final version and keeps the timestamp", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    act(() =>
      client.emit({
        type: "transcript.partial",
        segmentId: "segment-1",
        text: "Промежуточная фраза",
        startMs: 5_000,
        endMs: 7_000,
      }),
    )

    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-1",
        text: "Финальная фраза",
        startMs: 5_000,
        endMs: 8_000,
      }),
    )

    expect(screen.queryByText("Промежуточная фраза")).not.toBeInTheDocument()
    expect(screen.getByText("Финальная фраза")).toBeInTheDocument()
    const entry = screen.getByTestId("transcript-entry-segment-1")
    expect(entry).toHaveAttribute("data-status", "final")
    expect(entry).toHaveTextContent("0:05")
    expect(screen.getAllByTestId(/transcript-entry-/)).toHaveLength(1)
  })

  it("orders final phrases by their timestamps and shows each start time", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    act(() => {
      client.emit({
        type: "transcript.final",
        segmentId: "segment-2",
        text: "Вторая финальная фраза",
        startMs: 12_000,
        endMs: 14_000,
      })
      client.emit({
        type: "transcript.final",
        segmentId: "segment-1",
        text: "Первая финальная фраза",
        startMs: 2_000,
        endMs: 4_000,
      })
    })

    const transcript = screen.getByTestId("transcript")
    expect(transcript.textContent?.indexOf("Первая финальная фраза")).toBeLessThan(
      transcript.textContent?.indexOf("Вторая финальная фраза") ?? -1,
    )
    expect(transcript).toHaveTextContent("0:02")
    expect(transcript).toHaveTextContent("0:12")
    expect(screen.getAllByTestId(/transcript-entry-/)).toHaveLength(2)
  })

  it("ignores a late partial event after the segment is final", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-1",
        text: "Финальная фраза",
        startMs: 1_000,
        endMs: 3_000,
      }),
    )
    act(() =>
      client.emit({
        type: "transcript.partial",
        segmentId: "segment-1",
        text: "Устаревшая промежуточная фраза",
        startMs: 1_000,
        endMs: 4_000,
      }),
    )

    expect(screen.getByText("Финальная фраза")).toBeInTheDocument()
    expect(screen.queryByText("Устаревшая промежуточная фраза")).not.toBeInTheDocument()
    expect(screen.getByTestId("transcript-entry-segment-1")).toHaveAttribute(
      "data-status",
      "final",
    )
  })

  it("sends the typed question with the single ask button and streams the answer", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    fireEvent.change(screen.getByLabelText("Задать свой вопрос"), {
      target: { value: "  Что такое ML?  " },
    })
    fireEvent.click(screen.getByRole("button", { name: "Спросить" }))

    expect(client.sentEvents.at(-1)).toEqual({
      type: "answer.request",
      question: "Что такое ML?",
    })
    expect(screen.getByLabelText("Задать свой вопрос")).toBeDisabled()
    expect(screen.getByRole("button", { name: "Спросить" })).toBeDisabled()
    expect(screen.getByText("Готовлю ответ…")).toBeInTheDocument()

    act(() =>
      client.emit({
        type: "answer.started",
        answerId: "answer-1",
        question: "Что такое ML?",
      }),
    )
    act(() =>
      client.emit({ type: "answer.delta", answerId: "answer-1", text: "Это " }),
    )
    act(() =>
      client.emit({ type: "answer.delta", answerId: "answer-1", text: "ответ." }),
    )

    const answer = screen.getByTestId("answer")
    expect(answer).toHaveAttribute("data-status", "streaming")
    expect(answer).toHaveTextContent("Это ответ.")
    expect(answer).toHaveTextContent("Вопрос: Что такое ML?")
    expect(answer.querySelector('[aria-live="polite"]')).not.toBeNull()
    expect(screen.getByRole("button", { name: "Спросить" })).toBeDisabled()
    expect(screen.getByText("Готовлю ответ…")).toBeInTheDocument()

    act(() =>
      client.emit({ type: "answer.done", answerId: "answer-1", text: "Это ответ." }),
    )

    const finished = screen.getByTestId("answer-answer-1")
    expect(finished).toHaveAttribute("data-status", "done")
    expect(finished).toHaveTextContent("Это ответ.")
    expect(screen.queryByTestId("answer")).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Спросить" })).toBeEnabled()
    expect(screen.queryByText("Готовлю ответ…")).not.toBeInTheDocument()
  })

  it("asks with the last two transcript sentences when the input is empty", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-1",
        text: "Мы разобрали первую тему. Мы разобрали вторую тему.",
        startMs: 1_000,
        endMs: 3_000,
      }),
    )
    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-2",
        text: "Лекция закончилась.",
        startMs: 4_000,
        endMs: 5_000,
      }),
    )

    fireEvent.click(screen.getByRole("button", { name: "Спросить" }))

    expect(client.sentEvents.at(-1)).toEqual({
      type: "answer.request",
      question: "Мы разобрали вторую тему. Лекция закончилась.",
    })

    act(() =>
      client.emit({
        type: "answer.started",
        answerId: "answer-2",
        question: "Мы разобрали вторую тему. Лекция закончилась.",
      }),
    )
    expect(screen.getByTestId("answer")).toHaveTextContent(
      "Вопрос: Мы разобрали вторую тему. Лекция закончилась.",
    )
  })

  it("asks without a question when the transcript is still empty", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    fireEvent.click(screen.getByRole("button", { name: "Спросить" }))

    expect(client.sentEvents.at(-1)).toEqual({ type: "answer.request" })
  })

  it("shows one clear question card with the auto-answer toggle and the empty-field hint", async () => {
    await renderSessionApp()

    expect(screen.getByText("Вопрос ассистенту")).toBeInTheDocument()
    expect(
      screen.getByRole("checkbox", { name: /Авто-ответ на вопросы/ }),
    ).toBeChecked()
    expect(screen.getByLabelText("Задать свой вопрос")).toBeEnabled()
    expect(screen.getByRole("button", { name: "Спросить" })).toBeEnabled()
    expect(
      screen.getByText(/последним двум предложениям стенограммы/i),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Ответить" }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Ответить сейчас" }),
    ).not.toBeInTheDocument()
  })

  it("asks before recording starts while the session is ready", async () => {
    const { client } = await renderSessionApp()

    fireEvent.click(screen.getByRole("button", { name: "Спросить" }))

    expect(client.sentEvents.at(-1)).toEqual({ type: "answer.request" })
  })

  it("keeps the question field and ask button available in ready, recording, and paused states", async () => {
    const { client } = await renderSessionApp()

    expect(screen.getByLabelText("Задать свой вопрос")).toBeEnabled()
    expect(screen.getByRole("button", { name: "Спросить" })).toBeEnabled()

    await startActiveSession(client)

    expect(screen.getByLabelText("Задать свой вопрос")).toBeEnabled()
    expect(screen.getByRole("button", { name: "Спросить" })).toBeEnabled()

    fireEvent.click(screen.getByRole("button", { name: "Остановить" }))
    act(() =>
      client.emit({
        type: "session.paused",
        sessionId: "session-example-1",
      }),
    )

    expect(screen.getByText("пауза записи")).toBeInTheDocument()
    expect(screen.getByLabelText("Задать свой вопрос")).toBeEnabled()
    expect(screen.getByRole("button", { name: "Спросить" })).toBeEnabled()

    act(() => client.emit(loadServerFixture("session.ended")))

    expect(screen.getByText("завершена")).toBeInTheDocument()
    expect(screen.getByLabelText("Задать свой вопрос")).toBeDisabled()
    expect(screen.getByRole("button", { name: "Спросить" })).toBeDisabled()
  })

  it("keeps the in-flight answer through a pause and finishes it once", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    fireEvent.change(screen.getByLabelText("Задать свой вопрос"), {
      target: { value: "Что такое ML?" },
    })
    fireEvent.click(screen.getByRole("button", { name: "Спросить" }))
    expect(screen.getByLabelText("Задать свой вопрос")).toBeDisabled()
    expect(screen.getByText("Готовлю ответ…")).toBeInTheDocument()

    act(() =>
      client.emit({ type: "session.paused", sessionId: "session-example-1" }),
    )

    expect(screen.getByLabelText("Задать свой вопрос")).toBeDisabled()
    expect(screen.getByRole("button", { name: "Спросить" })).toBeDisabled()
    expect(screen.getByText("Готовлю ответ…")).toBeInTheDocument()
    expect(screen.queryByTestId("answer")).not.toBeInTheDocument()

    await clickStart()
    act(() =>
      client.emit(
        sessionStarted({ sessionId: "session-example-1", restored: true }),
      ),
    )

    expect(screen.getByLabelText("Задать свой вопрос")).toBeDisabled()
    expect(screen.getByText("Готовлю ответ…")).toBeInTheDocument()

    act(() =>
      client.emit({
        type: "answer.started",
        answerId: "answer-paused",
        question: "Что такое ML?",
      }),
    )
    act(() =>
      client.emit({
        type: "answer.delta",
        answerId: "answer-paused",
        text: "Частичный ответ.",
      }),
    )

    expect(screen.getByTestId("answer")).toHaveTextContent("Частичный ответ.")
    expect(screen.getByLabelText("Задать свой вопрос")).toBeDisabled()

    act(() =>
      client.emit({ type: "session.paused", sessionId: "session-example-1" }),
    )

    const streaming = screen.getByTestId("answer")
    expect(streaming).toHaveAttribute("data-status", "streaming")
    expect(streaming).toHaveTextContent("Частичный ответ.")
    expect(screen.getByLabelText("Задать свой вопрос")).toBeDisabled()
    expect(screen.getByText("Готовлю ответ…")).toBeInTheDocument()
    expect(screen.queryByTestId("answer-answer-paused")).not.toBeInTheDocument()

    act(() =>
      client.emit({
        type: "answer.done",
        answerId: "answer-paused",
        text: "Полный ответ после паузы.",
      }),
    )

    expect(screen.queryByTestId("answer")).not.toBeInTheDocument()
    const card = screen.getByTestId("answer-answer-paused")
    expect(card).toHaveAttribute("data-status", "done")
    expect(card).toHaveTextContent("Полный ответ после паузы.")
    expect(screen.getAllByTestId(/^answer-answer-/)).toHaveLength(1)
    expect(screen.getByLabelText("Задать свой вопрос")).toBeEnabled()
    expect(screen.queryByText("Готовлю ответ…")).not.toBeInTheDocument()

    act(() =>
      client.emit({
        type: "answer.done",
        answerId: "answer-paused",
        text: "Полный ответ после паузы.",
      }),
    )

    expect(screen.getAllByTestId(/^answer-answer-/)).toHaveLength(1)
  })

  it("keeps the in-flight answer when a restored session starts during streaming", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    fireEvent.change(screen.getByLabelText("Задать свой вопрос"), {
      target: { value: "Что такое ML?" },
    })
    fireEvent.click(screen.getByRole("button", { name: "Спросить" }))
    act(() =>
      client.emit({
        type: "answer.started",
        answerId: "answer-restored",
        question: "Что такое ML?",
      }),
    )
    act(() =>
      client.emit({
        type: "answer.delta",
        answerId: "answer-restored",
        text: "Частичный ответ.",
      }),
    )

    act(() =>
      client.emit(
        sessionStarted({ sessionId: "session-example-1", restored: true }),
      ),
    )

    const streaming = screen.getByTestId("answer")
    expect(streaming).toHaveAttribute("data-status", "streaming")
    expect(streaming).toHaveTextContent("Частичный ответ.")
    expect(screen.getByLabelText("Задать свой вопрос")).toBeDisabled()

    act(() =>
      client.emit({
        type: "answer.history",
        answers: [
          {
            answerId: "answer-old",
            question: "Старый вопрос",
            status: "done",
            text: "Старый ответ.",
            error: null,
            createdAt: "2026-01-01T10:03:00+00:00",
          },
        ],
      }),
    )

    expect(screen.getByTestId("answer")).toHaveTextContent("Частичный ответ.")
    const oldCard = screen.getByTestId("answer-answer-old")
    expect(within(oldCard).queryByText("Старый ответ.")).not.toBeInTheDocument()

    act(() =>
      client.emit({
        type: "answer.done",
        answerId: "answer-restored",
        text: "Полный ответ после восстановления.",
      }),
    )

    expect(screen.queryByTestId("answer")).not.toBeInTheDocument()
    const cards = screen.getAllByTestId(/^answer-answer-/)
    expect(cards.map((card) => card.getAttribute("data-testid"))).toEqual([
      "answer-answer-restored",
      "answer-answer-old",
    ])
    expect(screen.getByTestId("answer-answer-restored")).toHaveTextContent(
      "Полный ответ после восстановления.",
    )
    expect(screen.getByLabelText("Задать свой вопрос")).toBeEnabled()
  })

  it("copies the finished answer from the feed and keeps it there", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    })
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    act(() =>
      client.emit({
        type: "answer.started",
        answerId: "answer-3",
        question: "Вопрос",
      }),
    )
    act(() =>
      client.emit({
        type: "answer.done",
        answerId: "answer-3",
        text: "Полный ответ.",
      }),
    )

    const card = screen.getByTestId("answer-answer-3")
    fireEvent.click(within(card).getByRole("button", { name: "Копировать" }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Полный ответ."))
    expect(
      within(card).getByRole("button", { name: "Скопировано" }),
    ).toBeInTheDocument()
    expect(card).toHaveTextContent("Полный ответ.")
  })

  it("shows an LLM error as a feed record and unblocks the question card", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    fireEvent.change(screen.getByLabelText("Задать свой вопрос"), {
      target: { value: "Почему небо голубое?" },
    })
    fireEvent.click(screen.getByRole("button", { name: "Спросить" }))
    act(() =>
      client.emit({
        type: "answer.started",
        answerId: "answer-4",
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

    const answer = screen.getByTestId("answer-answer-4")
    expect(answer).toHaveAttribute("data-status", "error")
    expect(answer).toHaveTextContent("Вопрос: Почему небо голубое?")
    expect(within(answer).getByRole("alert")).toHaveTextContent(
      "Не удалось получить ответ.",
    )
    expect(screen.getAllByRole("alert")).toHaveLength(1)
    expect(screen.getByRole("button", { name: "Спросить" })).toBeEnabled()
    expect(screen.queryByText("Готовлю ответ…")).not.toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Повторить" }),
    ).not.toBeInTheDocument()
  })

  it("shows no_question as a banner without creating an answer card", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    act(() =>
      client.emit({
        type: "error",
        code: "no_question",
        message: "Введите вопрос или дождитесь финальной фразы лекции.",
        recoverable: true,
      }),
    )

    expect(screen.getByRole("alert")).toHaveTextContent("Введите вопрос")
    expect(screen.queryByTestId("answer")).not.toBeInTheDocument()
  })

  it("acquires the screen wake lock for an active session and releases it on stop", async () => {
    const { client, wakeLock } = await renderSessionApp()
    const releasesBeforeStart = wakeLock.releaseCalls

    await startActiveSession(client)
    await waitFor(() => expect(wakeLock.requestCalls).toBeGreaterThanOrEqual(1))

    fireEvent.click(screen.getByRole("button", { name: "Остановить" }))

    await waitFor(() =>
      expect(wakeLock.releaseCalls).toBeGreaterThan(releasesBeforeStart),
    )
  })

  it("warns when the wake lock is unavailable but keeps the session active", async () => {
    const { client, wakeLock } = await renderSessionApp()
    wakeLock.granted = false

    await startActiveSession(client)

    expect(await screen.findByRole("status")).toHaveTextContent(/экран/i)
    expect(screen.getByText("активна")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Остановить" })).toBeEnabled()
  })

  it("re-requests the wake lock when the tab becomes visible again", async () => {
    const { client, wakeLock } = await renderSessionApp()
    await startActiveSession(client)
    await waitFor(() => expect(wakeLock.requestCalls).toBeGreaterThanOrEqual(1))
    const callsBefore = wakeLock.requestCalls

    await setVisibility("hidden")
    await setVisibility("visible")

    await waitFor(() => expect(wakeLock.requestCalls).toBeGreaterThan(callsBefore))
  })

  it("stops recording and explains it when the tab is hidden", async () => {
    const { client, capture } = await renderSessionApp()
    await startActiveSession(client)

    await setVisibility("hidden")

    expect(capture.stopCalls).toBe(1)
    expect(client.sentEvents.some((event) => event.type === "session.stop")).toBe(false)
    expect(screen.getByText("активна")).toBeInTheDocument()
    expect(screen.getByText("выключен")).toBeInTheDocument()
    expect(screen.getByText("приостановлено")).toBeInTheDocument()
    expect(screen.getByRole("alert")).toHaveTextContent(/вкладка стала неактивной/i)

    await setVisibility("visible")
    fireEvent.click(screen.getByRole("button", { name: "Остановить" }))
    act(() =>
      client.emit({
        type: "session.paused",
        sessionId: "session-example-1",
      }),
    )
    expect(screen.getByText("пауза записи")).toBeInTheDocument()
  })

  it("keeps the session and its data when the connection drops and restores it on demand", async () => {
    const { client, capture } = await renderSessionApp()
    await startActiveSession(client)
    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-1",
        text: "Фраза до обрыва",
        startMs: 1_000,
        endMs: 2_000,
      }),
    )
    expect(client.connectCalls).toBe(1)

    act(() => client.setStatus("closed"))

    expect(screen.getByRole("alert")).toHaveTextContent(/соединение потеряно/i)
    expect(screen.getByText("нет связи")).toBeInTheDocument()
    expect(screen.getByText("Фраза до обрыва")).toBeInTheDocument()
    expect(capture.stopCalls).toBe(1)
    expect(window.localStorage.getItem("sotto:session-id")).toBe("session-example-1")

    fireEvent.click(screen.getByRole("button", { name: "Подключиться снова" }))

    await waitFor(() => expect(client.connectCalls).toBe(2))

    act(() => client.setStatus("open"))
    expect(client.sentEvents.at(-1)).toEqual({
      type: "session.restore",
      sessionId: "session-example-1",
    })

    act(() =>
      client.emit(
        sessionStarted({
          sessionId: "session-example-1",
          restored: true,
        }),
      ),
    )

    expect(await screen.findByText("готова")).toBeInTheDocument()
    expect(screen.getByText("Фраза до обрыва")).toBeInTheDocument()
    expect(screen.queryByText("Соединение потеряно.")).not.toBeInTheDocument()
  })

  it("marks a general answer with a badge and hides the marker", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    act(() =>
      client.emit({
        type: "answer.started",
        answerId: "answer-general",
        question: "Что такое ML?",
      }),
    )
    act(() =>
      client.emit({
        type: "answer.delta",
        answerId: "answer-general",
        text: "НЕТ ДАННЫХ ",
      }),
    )

    expect(screen.queryByText(/НЕТ ДАННЫХ/)).not.toBeInTheDocument()

    act(() =>
      client.emit({
        type: "answer.delta",
        answerId: "answer-general",
        text: "ЛЕКЦИИ: Это общий ответ.",
      }),
    )

    const answer = screen.getByTestId("answer")
    expect(answer).toHaveAttribute("data-general", "true")
    expect(screen.getByTestId("general-answer-badge")).toHaveTextContent("Общий ответ")
    expect(answer).not.toHaveTextContent(GENERAL_ANSWER_MARKER)
    expect(answer).toHaveTextContent("Это общий ответ.")
  })

  it("copies a general answer without the marker", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    })
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    act(() =>
      client.emit({
        type: "answer.started",
        answerId: "answer-copy-general",
        question: "Вопрос",
      }),
    )
    act(() =>
      client.emit({
        type: "answer.done",
        answerId: "answer-copy-general",
        text: `${GENERAL_ANSWER_MARKER} Чистый ответ.`,
      }),
    )

    fireEvent.click(screen.getByRole("button", { name: "Копировать" }))

    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Чистый ответ."))
  })

  it("keeps the transcript in a fixed-size scroller and returns to the bottom", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    const transcript = screen.getByTestId("transcript")
    expect(transcript.className).toContain("h-[40dvh]")
    Object.defineProperty(transcript, "scrollHeight", {
      configurable: true,
      value: 1000,
    })
    Object.defineProperty(transcript, "clientHeight", {
      configurable: true,
      value: 200,
    })

    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-1",
        text: "Первая фраза",
        startMs: 1_000,
        endMs: 2_000,
      }),
    )
    expect(transcript.scrollTop).toBe(1000)

    transcript.scrollTop = 700
    fireEvent.scroll(transcript)

    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-2",
        text: "Вторая фраза",
        startMs: 3_000,
        endMs: 4_000,
      }),
    )
    expect(transcript.scrollTop).toBe(700)

    const down = await screen.findByRole("button", {
      name: "Прокрутить стенограмму вниз",
    })
    fireEvent.click(down)

    expect(transcript.scrollTop).toBe(1000)
    expect(
      screen.queryByRole("button", { name: "Прокрутить стенограмму вниз" }),
    ).not.toBeInTheDocument()
  })

  it("automatically asks a detected final question", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-q",
        text: "Почему небо голубое?",
        startMs: 1_000,
        endMs: 2_000,
      }),
    )

    expect(client.sentEvents).toContainEqual({
      type: "answer.request",
      question: "Почему небо голубое?",
    })
  })

  it("auto-asks only the question sentence from a long final phrase", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-long-q",
        text:
          "Сегодня мы разобрали рассеяние света. Нейронные сети состоят из слоёв. " +
          "Почему небо голубое?",
        startMs: 1_000,
        endMs: 2_000,
      }),
    )

    expect(client.sentEvents).toContainEqual({
      type: "answer.request",
      question: "Почему небо голубое?",
    })
    expect(client.sentEvents).not.toContainEqual({
      type: "answer.request",
      question: expect.stringContaining("Сегодня мы разобрали"),
    })
  })

  it("does not auto-ask for an ordinary final phrase", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-statement",
        text: "Сегодня мы разберём машинное обучение.",
        startMs: 1_000,
        endMs: 2_000,
      }),
    )

    expect(
      client.sentEvents.some((event) => event.type === "answer.request"),
    ).toBe(false)
  })

  it("persists the auto-answer toggle and respects it", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    const toggle = screen.getByRole("checkbox", { name: /Авто-ответ на вопросы/ })
    expect(toggle).toBeChecked()

    fireEvent.click(toggle)
    expect(toggle).not.toBeChecked()
    expect(window.localStorage.getItem("sotto:auto-answer")).toBe("false")

    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-q-off",
        text: "Почему небо голубое?",
        startMs: 1_000,
        endMs: 2_000,
      }),
    )
    expect(
      client.sentEvents.some((event) => event.type === "answer.request"),
    ).toBe(false)
  })

  it("deduplicates the same auto question within ten seconds", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000)
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    const emitQuestion = () =>
      act(() =>
        client.emit({
          type: "transcript.final",
          segmentId: "segment-q-repeat",
          text: "Почему небо голубое?",
          startMs: 1_000,
          endMs: 2_000,
        }),
      )

    emitQuestion()
    emitQuestion()

    expect(
      client.sentEvents.filter((event) => event.type === "answer.request"),
    ).toHaveLength(1)
    now.mockRestore()
  })

  it("suppresses a different auto question inside the ten-second window", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(2_000_000)
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-q1",
        text: "Почему небо голубое?",
        startMs: 1_000,
        endMs: 2_000,
      }),
    )
    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-q2",
        text: "Как работает нейронная сеть?",
        startMs: 3_000,
        endMs: 4_000,
      }),
    )

    expect(
      client.sentEvents.filter((event) => event.type === "answer.request"),
    ).toHaveLength(1)
    now.mockRestore()
  })

  it("does not auto-answer while a manual request has not started yet", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    fireEvent.change(screen.getByLabelText("Задать свой вопрос"), {
      target: { value: "Ручной вопрос" },
    })
    fireEvent.click(screen.getByRole("button", { name: "Спросить" }))

    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-q-in-flight",
        text: "Почему небо голубое?",
        startMs: 1_000,
        endMs: 2_000,
      }),
    )

    expect(
      client.sentEvents.filter((event) => event.type === "answer.request"),
    ).toHaveLength(1)
    expect(client.sentEvents.at(-1)).toEqual({
      type: "answer.request",
      question: "Ручной вопрос",
    })
  })

  it("does not auto-answer while another answer is streaming", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    act(() =>
      client.emit({
        type: "answer.started",
        answerId: "answer-active",
        question: "Ручной вопрос",
      }),
    )
    act(() =>
      client.emit({
        type: "transcript.final",
        segmentId: "segment-q-active",
        text: "Почему небо голубое?",
        startMs: 1_000,
        endMs: 2_000,
      }),
    )

    expect(
      client.sentEvents.some((event) => event.type === "answer.request"),
    ).toBe(false)
  })

  it("uploads and removes lecture materials", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          files: [
            {
              id: "slide-1",
              name: "лекция.pdf",
              size: 2048,
              kind: "slides",
              mime: "application/pdf",
              chars: 100,
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ files: [] }),
      })
    vi.stubGlobal("fetch", fetchMock)

    const file = new File(["slide text"], "лекция.pdf", {
      type: "application/pdf",
    })
    fireEvent.change(screen.getByLabelText("Добавить файлы"), {
      target: { files: [file] },
    })

    expect(await screen.findByText(/лекция\.pdf/)).toBeInTheDocument()
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/materials",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "X-Session-Id": "session-example-1",
        }),
      }),
    )

    fireEvent.click(
      screen.getByRole("button", { name: "Удалить лекция.pdf" }),
    )

    await waitFor(() =>
      expect(screen.queryByText(/лекция\.pdf/)).not.toBeInTheDocument(),
    )
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/materials/slide-1",
      expect.objectContaining({ method: "DELETE" }),
    )
  })

  it("shows a material upload error", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 413,
        json: async () => ({ detail: "Файл больше 50 МБ." }),
      }),
    )

    fireEvent.change(screen.getByLabelText("Добавить файлы"), {
      target: { files: [new File(["x"], "big.pdf", { type: "application/pdf" })] },
    })

    expect(await screen.findByRole("alert")).toHaveTextContent("больше 50 МБ")
  })

  it("highlights the drop zone and uploads dropped files", async () => {
    await renderSessionApp()
    const fetchMock = mockApiFetch()
    const zone = screen.getByTestId("material-drop-zone")

    fireEvent.dragEnter(zone)

    expect(zone).toHaveAttribute("data-dragging", "true")
    expect(zone.className).toContain("ring-2")

    fireEvent.dragLeave(zone)
    expect(zone).toHaveAttribute("data-dragging", "false")

    fireEvent.dragEnter(zone)
    const file = new File(["dropped"], "конспект.pdf", {
      type: "application/pdf",
    })
    fireEvent.drop(zone, { dataTransfer: { files: [file] } })

    expect(zone).toHaveAttribute("data-dragging", "false")
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/materials",
        expect.objectContaining({ method: "POST" }),
      ),
    )
  })

  it.each(["ready", "recording", "paused"] as const)(
    "uploads and removes materials while %s",
    async (state) => {
      const { client } = await renderSessionApp()
      if (state === "recording") {
        await startActiveSession(client)
      }
      if (state === "paused") {
        await startActiveSession(client)
        fireEvent.click(screen.getByRole("button", { name: "Остановить" }))
        act(() =>
          client.emit({
            type: "session.paused",
            sessionId: "session-example-1",
          }),
        )
      }

      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          jsonResponse({
            files: [
              {
                id: `file-${state}`,
                name: `${state}.txt`,
                size: 12,
                kind: "slides",
                mime: "text/plain",
                chars: 12,
              },
            ],
          }),
        )
        .mockResolvedValueOnce(jsonResponse({ files: [] }))
      vi.stubGlobal("fetch", fetchMock)

      fireEvent.change(screen.getByLabelText("Добавить файлы"), {
        target: { files: [new File(["material"], `${state}.txt`)] },
      })

      expect(await screen.findByText(new RegExp(`${state}\\.txt`))).toBeInTheDocument()

      fireEvent.click(
        screen.getByRole("button", { name: `Удалить ${state}.txt` }),
      )

      await waitFor(() =>
        expect(screen.queryByText(new RegExp(`${state}\\.txt`))).not.toBeInTheDocument(),
      )
      expect(fetchMock).toHaveBeenNthCalledWith(
        1,
        "/api/materials",
        expect.objectContaining({ method: "POST" }),
      )
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        `/api/materials/file-${state}`,
        expect.objectContaining({ method: "DELETE" }),
      )
    },
  )

  it("converts a dropped photo to a downscaled JPEG before upload", async () => {
    const pipeline = installPhotoPipeline(4000, 3000)
    await renderSessionApp()
    const fetchMock = mockApiFetch()

    const photo = new File(["png body"], "доска.png", { type: "image/png" })
    fireEvent.change(screen.getByLabelText("Добавить файлы"), {
      target: { files: [photo] },
    })

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/materials",
        expect.objectContaining({ method: "POST" }),
      ),
    )
    const post = fetchMock.mock.calls.find(
      ([input, init]) => String(input) === "/api/materials" && init?.method === "POST",
    )
    const init = post?.[1] as RequestInit
    const body = init.body as File
    expect(body.name).toBe("доска.jpg")
    expect(body.type).toBe("image/jpeg")
    expect(init.headers).toEqual(
      expect.objectContaining({
        "X-Filename": encodeURIComponent("доска.jpg"),
      }),
    )
    expect(pipeline.createImageBitmapMock).toHaveBeenCalledWith(photo, {
      imageOrientation: "from-image",
    })
    expect(pipeline.renderedCanvas?.width).toBe(1920)
    expect(pipeline.renderedCanvas?.height).toBe(1440)
    expect(pipeline.blobArgs).toEqual({ type: "image/jpeg", quality: 0.85 })
  })

  it("reports an unsupported material type before uploading", async () => {
    await renderSessionApp()
    const fetchMock = mockApiFetch()

    fireEvent.change(screen.getByLabelText("Добавить файлы"), {
      target: { files: [new File(["data"], "archive.zip")] },
    })

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /archive\.zip.*не поддерживается/i,
    )
    expect(
      fetchMock.mock.calls.some(([, init]) => init?.method === "POST"),
    ).toBe(false)
  })

  it("reports the ten file session limit", async () => {
    await renderSessionApp()
    const fetchMock = mockApiFetch()
    const files = Array.from(
      { length: 11 },
      (_, index) => new File(["x"], `file-${index}.txt`),
    )

    fireEvent.change(screen.getByLabelText("Добавить файлы"), {
      target: { files },
    })

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /не больше 10 файлов/i,
    )
    expect(
      fetchMock.mock.calls.some(([, init]) => init?.method === "POST"),
    ).toBe(false)
  })

  it("reports a material larger than 50 MB", async () => {
    await renderSessionApp()
    mockApiFetch()
    const file = new File(["x"], "огромный.pdf", { type: "application/pdf" })
    Object.defineProperty(file, "size", {
      configurable: true,
      value: 50 * 1024 * 1024 + 1,
    })

    fireEvent.change(screen.getByLabelText("Добавить файлы"), {
      target: { files: [file] },
    })

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /огромный\.pdf.*50 МБ/,
    )
  })

  it("reports the 150 MB session limit", async () => {
    await renderSessionApp()
    const bigMaterial = {
      id: "big-material",
      name: "курс.pdf",
      size: 149 * 1024 * 1024,
      kind: "slides",
      mime: "application/pdf",
      chars: 100,
    }
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ files: [bigMaterial] }))
    vi.stubGlobal("fetch", fetchMock)

    fireEvent.change(screen.getByLabelText("Добавить файлы"), {
      target: { files: [new File(["first"], "первый.pdf")] },
    })
    expect(await screen.findByText(/курс\.pdf/)).toBeInTheDocument()

    const second = new File(["second"], "второй.pdf", {
      type: "application/pdf",
    })
    Object.defineProperty(second, "size", {
      configurable: true,
      value: 2 * 1024 * 1024,
    })
    fireEvent.change(screen.getByLabelText("Добавить файлы"), {
      target: { files: [second] },
    })

    expect(await screen.findByRole("alert")).toHaveTextContent(/150 МБ/)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("shows lecture materials in a horizontally scrolling strip of compact cards", async () => {
    await renderRestoredMaterials([
      {
        id: "strip-1",
        name: "первый.pdf",
        size: 2048,
        kind: "slides",
        mime: "application/pdf",
        chars: 10,
        has_preview: false,
      },
      {
        id: "strip-2",
        name: "второй.png",
        size: 2048,
        kind: "photo",
        mime: "image/png",
        chars: 0,
        has_preview: false,
      },
      {
        id: "strip-3",
        name: "третий.txt",
        size: 512,
        kind: "slides",
        mime: "text/plain",
        chars: 10,
        has_preview: false,
      },
    ])

    const strip = await screen.findByTestId("materials-strip")
    expect(strip).toHaveClass("flex", "overflow-x-auto")
    for (const id of ["strip-1", "strip-2", "strip-3"]) {
      const card = screen.getByTestId(`material-${id}`)
      expect(card).toHaveClass("w-40", "shrink-0")
    }
  })

  it("opens the fullscreen material viewer over a dimmed backdrop when a material card is tapped", async () => {
    stubObjectUrls("blob:photo-preview")
    await renderRestoredMaterials([
      {
        id: "preview-1",
        name: "доска.png",
        size: 2048,
        kind: "photo",
        mime: "image/png",
        chars: 0,
        has_preview: true,
      },
    ])

    const card = await screen.findByTestId("material-preview-1")
    fireEvent.click(within(card).getByRole("button", { name: "Открыть доска.png" }))

    const dialog = await screen.findByRole("dialog")
    expect(dialog).toHaveClass("fixed", "inset-0", "bg-black/75")
    expect(within(dialog).getByRole("img")).toHaveAttribute(
      "src",
      "blob:photo-preview",
    )
    expect(within(dialog).getByText("доска.png")).toBeVisible()
    expect(dialog).toHaveAccessibleName("доска.png")
  })

  it("closes the material viewer with the cross and returns focus to the material card", async () => {
    stubObjectUrls("blob:photo-preview")
    await renderRestoredMaterials([
      {
        id: "close-cross",
        name: "доска.png",
        size: 2048,
        kind: "photo",
        mime: "image/png",
        chars: 0,
        has_preview: true,
      },
    ])

    const card = await screen.findByTestId("material-close-cross")
    const trigger = within(card).getByRole("button", {
      name: "Открыть доска.png",
    })
    fireEvent.click(trigger)

    const dialog = await screen.findByRole("dialog")
    const close = within(dialog).getByRole("button", { name: "Закрыть просмотр" })
    expect(close.querySelector("svg")).not.toBeNull()
    expect(close).toHaveClass("absolute", "right-4", "top-4")
    expect(close).toHaveFocus()

    fireEvent.click(close)

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it("closes the material viewer with Escape or a backdrop tap but not a content tap", async () => {
    stubObjectUrls("blob:photo-preview")
    await renderRestoredMaterials([
      {
        id: "dismiss",
        name: "доска.png",
        size: 2048,
        kind: "photo",
        mime: "image/png",
        chars: 0,
        has_preview: true,
      },
    ])

    const card = await screen.findByTestId("material-dismiss")
    const trigger = within(card).getByRole("button", {
      name: "Открыть доска.png",
    })

    fireEvent.click(trigger)
    await screen.findByRole("dialog")
    fireEvent.keyDown(document, { key: "Escape" })

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()

    fireEvent.click(trigger)
    const backdrop = await screen.findByRole("dialog")
    fireEvent.click(backdrop)

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()

    fireEvent.click(trigger)
    const dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("img"))

    expect(dialog).toBeInTheDocument()
  })

  it("truncates a long material name under the preview with a soft fade", async () => {
    const longName = "Очень длинное имя файла с продолжением и подробностями.pdf"
    await renderRestoredMaterials([
      {
        id: "long-name",
        name: longName,
        size: 2048,
        kind: "slides",
        mime: "application/pdf",
        chars: 10,
        has_preview: false,
      },
    ])

    const card = await screen.findByTestId("material-long-name")
    const name = within(card).getByTestId("material-name-long-name")
    expect(name).toHaveClass("overflow-hidden", "whitespace-nowrap", "material-name-fade")
    expect(name).toHaveTextContent(longName)
    expect(
      within(card).getByTestId("material-badge-long-name"),
    ).toHaveClass("absolute", "left-2", "top-2")
  })

  it("marquees a truncated name after a delay and returns it on mouse leave", async () => {
    const longName = "Очень длинное имя файла с продолжением.pdf"
    await renderRestoredMaterials([
      {
        id: "marquee",
        name: longName,
        size: 2048,
        kind: "slides",
        mime: "application/pdf",
        chars: 10,
        has_preview: false,
      },
    ])

    const card = await screen.findByTestId("material-marquee")
    const name = within(card).getByTestId("material-name-marquee")
    const text = within(name).getByText(longName)
    Object.defineProperty(name, "scrollWidth", { configurable: true, value: 260 })
    Object.defineProperty(name, "clientWidth", { configurable: true, value: 120 })
    vi.useFakeTimers()

    fireEvent.mouseEnter(name)

    expect(name).toHaveAttribute("data-marquee", "pending")
    act(() => vi.advanceTimersByTime(399))
    expect(name).toHaveAttribute("data-marquee", "pending")
    expect(text.style.transform).toBe("translateX(0px)")

    act(() => vi.advanceTimersByTime(1))

    expect(name).toHaveAttribute("data-marquee", "running")
    expect(name).not.toHaveClass("material-name-fade")
    expect(text.style.transform).toBe("translateX(-140px)")
    expect(Number.parseInt(text.style.transitionDuration, 10)).toBeGreaterThan(0)

    fireEvent.mouseLeave(name)

    expect(name).toHaveAttribute("data-marquee", "idle")
    expect(name).toHaveClass("material-name-fade")
    expect(text.style.transform).toBe("translateX(0px)")
    expect(Number.parseInt(text.style.transitionDuration, 10)).toBeLessThan(500)
  })

  it("does not marquee a name that fits the card", async () => {
    await renderRestoredMaterials([
      {
        id: "short-name",
        name: "кратко.pdf",
        size: 2048,
        kind: "slides",
        mime: "application/pdf",
        chars: 10,
        has_preview: false,
      },
    ])

    const card = await screen.findByTestId("material-short-name")
    const name = within(card).getByTestId("material-name-short-name")
    const text = within(name).getByText("кратко.pdf")
    Object.defineProperty(name, "scrollWidth", { configurable: true, value: 120 })
    Object.defineProperty(name, "clientWidth", { configurable: true, value: 120 })
    vi.useFakeTimers()

    fireEvent.mouseEnter(name)
    act(() => vi.advanceTimersByTime(1000))

    expect(name).toHaveAttribute("data-marquee", "idle")
    expect(text.style.transform).toBe("translateX(0px)")
  })

  it("keeps the full name still when the system prefers reduced motion", async () => {
    const matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
    vi.stubGlobal("matchMedia", matchMedia)
    await renderRestoredMaterials([
      {
        id: "reduced-motion",
        name: "Очень длинное имя файла с продолжением.pdf",
        size: 2048,
        kind: "slides",
        mime: "application/pdf",
        chars: 10,
        has_preview: false,
      },
    ])

    const card = await screen.findByTestId("material-reduced-motion")
    const name = within(card).getByTestId("material-name-reduced-motion")
    const text = within(name).getByText("Очень длинное имя файла с продолжением.pdf")
    Object.defineProperty(name, "scrollWidth", { configurable: true, value: 260 })
    Object.defineProperty(name, "clientWidth", { configurable: true, value: 120 })
    vi.useFakeTimers()

    fireEvent.mouseEnter(name)
    act(() => vi.advanceTimersByTime(1000))

    expect(matchMedia).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)")
    expect(name).toHaveAttribute("data-marquee", "idle")
    expect(text.style.transform).toBe("translateX(0px)")
    expect(text).toHaveClass("motion-reduce:transition-none")
  })

  it("shows a soft red delete cross in the card corner on hover", async () => {
    await renderRestoredMaterials([
      {
        id: "delete-cross",
        name: "файл.pdf",
        size: 2048,
        kind: "slides",
        mime: "application/pdf",
        chars: 10,
        has_preview: false,
      },
    ])

    const card = await screen.findByTestId("material-delete-cross")
    const remove = within(card).getByRole("button", { name: "Удалить файл.pdf" })

    expect(card).toHaveClass("group")
    expect(remove).toHaveClass(
      "pointer-events-none",
      "absolute",
      "right-1.5",
      "top-1.5",
      "text-destructive-text/80",
      "opacity-0",
      "focus-visible:pointer-events-auto",
      "focus-visible:opacity-100",
      "group-hover:pointer-events-auto",
      "group-hover:opacity-100",
    )
    expect(remove.querySelector("svg")).not.toBeNull()
  })

  it("shows a restored photo thumbnail with the file type badge", async () => {
    const { createObjectURL } = stubObjectUrls("blob:photo-preview")
    const { fetchMock } = await renderRestoredMaterials([
      {
        id: "photo-1",
        name: "доска.png",
        size: 2048,
        kind: "photo",
        mime: "image/png",
        chars: 0,
        has_preview: true,
      },
    ])

    const card = await screen.findByTestId("material-photo-1")
    const image = await within(card).findByRole("img")
    expect(image).toHaveAttribute("src", "blob:photo-preview")
    expect(within(card).getByTestId("material-badge-photo-1")).toHaveTextContent("PNG")
    expect(within(card).getByTestId("material-badge-photo-1")).toHaveClass(
      "absolute",
      "left-2",
      "top-2",
    )
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/materials/photo-1/preview",
      expect.objectContaining({
        headers: { "X-Session-Id": "session-saved" },
      }),
    )
  })

  it("opens a PDF in a new tab only from an explicit viewer button", async () => {
    stubObjectUrls("blob:pdf-material")
    const open = vi.spyOn(window, "open").mockReturnValue(null)
    const { fetchMock } = await renderRestoredMaterials([
      {
        id: "pdf-1",
        name: "лекция.pdf",
        size: 4096,
        kind: "slides",
        mime: "application/pdf",
        chars: 100,
        has_preview: true,
      },
    ])

    const card = await screen.findByTestId("material-pdf-1")
    expect(await within(card).findByRole("img")).toHaveAttribute(
      "src",
      "blob:pdf-material",
    )
    expect(within(card).getByTestId("material-badge-pdf-1")).toHaveTextContent("PDF")
    expect(
      within(card).queryByRole("button", { name: "Открыть PDF" }),
    ).not.toBeInTheDocument()

    fireEvent.click(within(card).getByRole("button", { name: "Открыть лекция.pdf" }))

    const dialog = await screen.findByRole("dialog")
    expect(within(dialog).getByText("лекция.pdf")).toBeVisible()
    expect(open).not.toHaveBeenCalled()
    expect(
      fetchMock.mock.calls.some(
        ([input]) => String(input) === "/api/materials/pdf-1/content",
      ),
    ).toBe(false)

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Открыть в новой вкладке" }),
    )

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/materials/pdf-1/content",
        expect.objectContaining({
          headers: { "X-Session-Id": "session-saved" },
        }),
      ),
    )
    await waitFor(() =>
      expect(open).toHaveBeenCalledWith(
        "blob:pdf-material",
        "_blank",
        "noopener,noreferrer",
      ),
    )
  })

  it.each([
    ["notes.txt", "TXT"],
    ["outline.md", "MD"],
  ])("opens %s in the viewer as a card without an image", async (name, badge) => {
    const { fetchMock } = await renderRestoredMaterials([
      {
        id: `file-${badge}`,
        name,
        size: 512,
        kind: "slides",
        mime: name.endsWith(".md") ? "text/markdown" : "text/plain",
        chars: 10,
        has_preview: false,
      },
    ])

    const card = await screen.findByTestId(`material-file-${badge}`)
    expect(within(card).getByTestId(`material-badge-file-${badge}`)).toHaveTextContent(
      badge,
    )
    expect(within(card).queryByRole("img")).not.toBeInTheDocument()
    expect(within(card).getByText("Превью нет")).toBeInTheDocument()
    expect(
      fetchMock.mock.calls.some(([input]) => String(input).endsWith("/preview")),
    ).toBe(false)

    fireEvent.click(within(card).getByRole("button", { name: `Открыть ${name}` }))

    const dialog = await screen.findByRole("dialog")
    expect(within(dialog).getByText(name)).toBeVisible()
    expect(within(dialog).getByText("Превью нет")).toBeInTheDocument()
    expect(within(dialog).queryByRole("img")).not.toBeInTheDocument()
    expect(
      within(dialog).queryByRole("button", { name: "Открыть в новой вкладке" }),
    ).not.toBeInTheDocument()
  })

  it("keeps a document card without an image when no preview was generated", async () => {
    await renderRestoredMaterials([
      {
        id: "docx-1",
        name: "конспект.docx",
        size: 1024,
        kind: "slides",
        mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        chars: 50,
        has_preview: false,
      },
    ])

    const card = await screen.findByTestId("material-docx-1")
    expect(within(card).getByTestId("material-badge-docx-1")).toHaveTextContent("DOCX")
    expect(within(card).queryByRole("img")).not.toBeInTheDocument()
    expect(within(card).getByText("Превью нет")).toBeInTheDocument()
    expect(within(card).queryByRole("button", { name: "Открыть PDF" })).not.toBeInTheDocument()
  })

  it("removes a material from the viewer without hovering", async () => {
    const { fetchMock } = await renderRestoredMaterials([
      {
        id: "remove-preview",
        name: "конспект.txt",
        size: 512,
        kind: "slides",
        mime: "text/plain",
        chars: 10,
        has_preview: false,
      },
    ])

    const card = await screen.findByTestId("material-remove-preview")
    fireEvent.click(
      within(card).getByRole("button", { name: "Открыть конспект.txt" }),
    )
    const dialog = await screen.findByRole("dialog")

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Удалить конспект.txt" }),
    )

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/materials/remove-preview",
        expect.objectContaining({
          method: "DELETE",
          headers: { "X-Session-Id": "session-saved" },
        }),
      ),
    )
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    )
    expect(screen.queryByTestId("material-remove-preview")).not.toBeInTheDocument()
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
    const { client, capture } = await renderSessionApp()

    expect(screen.getByText("подключено")).toBeInTheDocument()
    expect(screen.getByText("готова")).toBeInTheDocument()

    await clickStart()
    act(() =>
      client.emit(
        sessionStarted({
          sessionId: "session-example-1",
          context: null,
          restored: true,
        }),
      ),
    )
    expect(await screen.findByText("активна")).toBeInTheDocument()

    act(() => client.setStatus("closed"))

    expect(screen.getByText("закрыто")).toBeInTheDocument()
    expect(screen.getByText("нет связи")).toBeInTheDocument()
    expect(screen.getByRole("alert")).toHaveTextContent(/соединение потеряно/i)
    expect(capture.stopCalls).toBe(1)
  })

  it("shows a server error without ending the active session", async () => {
    const { client } = await renderSessionApp()
    await startActiveSession(client)

    act(() => client.emit(loadServerFixture("error")))

    expect(screen.getByRole("alert")).toHaveTextContent("Некорректное событие.")
    expect(screen.getByText("активна")).toBeInTheDocument()
  })
})
