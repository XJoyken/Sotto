import { render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { App } from "./App"
import { FakeSessionClient } from "./test/fakeSessionClient"

function renderApp() {
  const client = new FakeSessionClient()
  render(<App createSessionClient={() => client} />)
  return client
}

function mockHealthResponse(body: unknown, ok = true, status = 200) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok,
    status,
    json: async () => body,
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("App", () => {
  it("shows the API status and version returned by the health endpoint", async () => {
    const fetchMock = mockHealthResponse({ status: "ok", version: "0.1.0" })

    renderApp()

    expect(await screen.findByText("работает")).toBeInTheDocument()
    expect(screen.getByText("Версия API: 0.1.0")).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/health",
      expect.objectContaining({ signal: expect.anything() }),
    )
  })

  it("shows an error when the API is unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")))

    renderApp()

    expect(await screen.findByText(/не удалось получить статус api/i)).toBeInTheDocument()
  })
})
