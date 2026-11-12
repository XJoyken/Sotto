import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AppRoot } from "./AppRoot"
import type { AuthClient, AuthUser } from "./lib/auth"
import { FakeAudioCapture } from "./test/fakeAudioCapture"
import { FakeSessionClient } from "./test/fakeSessionClient"
import { FakeWakeLock } from "./test/fakeWakeLock"

const USER: AuthUser = {
  id: "user-1",
  email: "alice@example.com",
  name: "Alice",
  pictureUrl: null,
  tariff: "free",
  subscriptionExpiresAt: null,
  createdAt: "2026-01-01T10:00:00+00:00",
}

class FakeAuthClient implements AuthClient {
  user: AuthUser | null = null
  google = true
  error: Error | null = null
  logoutError: Error | null = null
  currentUserCalls = 0
  configCalls = 0
  logoutCalls = 0

  async fetchCurrentUser(): Promise<AuthUser | null> {
    this.currentUserCalls += 1
    if (this.error !== null) {
      throw this.error
    }
    return this.user
  }

  async fetchConfig(): Promise<{ google: boolean }> {
    this.configCalls += 1
    if (this.error !== null) {
      throw this.error
    }
    return { google: this.google }
  }

  async logout(): Promise<void> {
    this.logoutCalls += 1
    if (this.logoutError !== null) {
      throw this.logoutError
    }
    this.user = null
  }
}

function renderRoot(auth: FakeAuthClient) {
  const client = new FakeSessionClient()
  const capture = new FakeAudioCapture()
  const wakeLock = new FakeWakeLock()
  const view = render(
    <AppRoot
      authClient={auth}
      createSessionClient={() => client}
      createAudioCapture={() => capture}
      createWakeLock={() => wakeLock}
    />,
  )
  return { ...view, client, capture, wakeLock }
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ status: "ok", version: "0.1.0" }),
    }),
  )
  window.history.replaceState({}, "", "/")
  window.localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.history.replaceState({}, "", "/")
})

describe("AppRoot", () => {
  it("sends a guest to the login page", async () => {
    const auth = new FakeAuthClient()
    renderRoot(auth)

    expect(
      await screen.findByRole("heading", { name: "Вход в Sotto" }),
    ).toBeInTheDocument()
    await waitFor(() => expect(window.location.pathname).toBe("/login"))
  })

  it("keeps the tariffs page public", async () => {
    window.history.replaceState({}, "", "/subscriptions")
    const auth = new FakeAuthClient()
    renderRoot(auth)

    expect(
      await screen.findByRole("heading", { name: "Тарифы" }),
    ).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Войти" })).toHaveAttribute(
      "href",
      "/login?next=/subscriptions",
    )
  })

  it("shows the workspace and the account menu to an authenticated user", async () => {
    const auth = new FakeAuthClient()
    auth.user = USER
    renderRoot(auth)

    expect(
      await screen.findByRole("heading", { name: "Ассистент на паре" }),
    ).toBeInTheDocument()
    expect(screen.getByText("Alice")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Тарифы" })).toHaveAttribute(
      "href",
      "/subscriptions",
    )
    expect(screen.getByRole("button", { name: "Выйти" })).toBeInTheDocument()
  })

  it("returns an authenticated user from /login to the workspace", async () => {
    window.history.replaceState({}, "", "/login")
    const auth = new FakeAuthClient()
    auth.user = USER
    renderRoot(auth)

    await waitFor(() => expect(window.location.pathname).toBe("/"))
    expect(
      await screen.findByRole("heading", { name: "Ассистент на паре" }),
    ).toBeInTheDocument()
  })

  it("returns an authenticated user to the safe next path", async () => {
    window.history.replaceState({}, "", "/login?next=%2Fsubscriptions")
    const auth = new FakeAuthClient()
    auth.user = USER
    renderRoot(auth)

    await waitFor(() => expect(window.location.pathname).toBe("/subscriptions"))
    expect(
      await screen.findByRole("heading", { name: "Тарифы" }),
    ).toBeInTheDocument()
  })

  it("passes the next path to the Google login link", async () => {
    window.history.replaceState({}, "", "/login?next=%2Fsubscriptions")
    const auth = new FakeAuthClient()
    renderRoot(auth)

    const google = await screen.findByRole("link", {
      name: "Войти через Google",
    })
    expect(google).toHaveAttribute(
      "href",
      "/api/auth/google/login?next=%2Fsubscriptions",
    )
    expect(
      screen.getByRole("link", { name: "Посмотреть тарифы" }),
    ).toHaveAttribute("href", "/subscriptions")
  })

  it("explains a missing Google configuration", async () => {
    const auth = new FakeAuthClient()
    auth.google = false
    renderRoot(auth)

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Вход через Google временно недоступен",
    )
    expect(
      screen.queryByRole("link", { name: "Войти через Google" }),
    ).not.toBeInTheDocument()
    expect(screen.getByText("Войти через Google")).toBeInTheDocument()
  })

  it("shows a retry screen after an auth failure", async () => {
    const auth = new FakeAuthClient()
    auth.error = new Error("Сеть недоступна")
    renderRoot(auth)

    expect(
      await screen.findByRole("heading", { name: "Не удалось открыть Sotto" }),
    ).toBeInTheDocument()
    expect(screen.getByRole("alert")).toHaveTextContent("Сеть недоступна")

    auth.error = null
    auth.user = USER
    fireEvent.click(screen.getByRole("button", { name: "Повторить" }))

    expect(
      await screen.findByRole("heading", { name: "Ассистент на паре" }),
    ).toBeInTheDocument()
  })

  it("logs out and returns to login", async () => {
    const auth = new FakeAuthClient()
    auth.user = USER
    renderRoot(auth)

    fireEvent.click(await screen.findByRole("button", { name: "Выйти" }))

    await waitFor(() => expect(auth.logoutCalls).toBe(1))
    expect(
      await screen.findByRole("heading", { name: "Вход в Sotto" }),
    ).toBeInTheDocument()
    expect(window.location.pathname).toBe("/login")
  })

  it("keeps the user signed in when logout fails", async () => {
    const auth = new FakeAuthClient()
    auth.user = USER
    auth.logoutError = new Error("nope")
    renderRoot(auth)

    fireEvent.click(await screen.findByRole("button", { name: "Выйти" }))

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Не удалось выйти",
    )
    expect(
      screen.getByRole("heading", { name: "Ассистент на паре" }),
    ).toBeInTheDocument()
  })

  it("navigates from the account menu to tariffs", async () => {
    const auth = new FakeAuthClient()
    auth.user = USER
    renderRoot(auth)

    fireEvent.click(await screen.findByRole("link", { name: "Тарифы" }))

    expect(
      await screen.findByRole("heading", { name: "Тарифы" }),
    ).toBeInTheDocument()
    expect(window.location.pathname).toBe("/subscriptions")
  })
})
