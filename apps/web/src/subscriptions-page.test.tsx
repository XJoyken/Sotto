import { fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { SubscriptionsPage } from "./components/subscriptions-page"
import type { AuthUser } from "./lib/auth"

const PRO_USER: AuthUser = {
  id: "user-1",
  email: "pro@example.com",
  name: "Pro User",
  pictureUrl: null,
  tariff: "pro",
  subscriptionExpiresAt: "2026-12-31T00:00:00+00:00",
  createdAt: "2026-01-01T10:00:00+00:00",
}

beforeEach(() => {
  window.history.replaceState({}, "", "/subscriptions")
})

afterEach(() => {
  window.history.replaceState({}, "", "/")
})

describe("SubscriptionsPage", () => {
  it("shows the four English tariffs and their durations to a guest", () => {
    render(<SubscriptionsPage user={null} />)

    for (const name of ["Free", "Pro", "Team", "Group"]) {
      expect(screen.getByRole("heading", { name })).toBeInTheDocument()
    }

    const free = screen.getByTestId("tariff-free")
    const pro = screen.getByTestId("tariff-pro")
    const team = screen.getByTestId("tariff-team")
    const group = screen.getByTestId("tariff-group")

    expect(
      within(free).queryByRole("button", { name: "Перейти к оплате" }),
    ).not.toBeInTheDocument()
    expect(within(pro).getByLabelText("Срок подписки")).toHaveDisplayValue(
      "7 дней",
    )
    expect(
      within(pro)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["1 день", "7 дней", "14 дней", "30 дней"])
    expect(
      within(team)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["7 дней", "14 дней", "30 дней"])
    expect(
      within(group)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["7 дней", "14 дней", "30 дней"])
  })

  it("sends a guest to login with a return to tariffs", () => {
    render(<SubscriptionsPage user={null} />)

    fireEvent.click(
      within(screen.getByTestId("tariff-pro")).getByRole("button", {
        name: "Перейти к оплате",
      }),
    )

    expect(window.location.pathname).toBe("/login")
    expect(window.location.search).toBe("?next=%2Fsubscriptions")
  })

  it("shows the current tariff and a placeholder notice for a signed-in user", () => {
    render(<SubscriptionsPage user={PRO_USER} />)

    const pro = screen.getByTestId("tariff-pro")
    expect(within(pro).getByText("Текущий")).toBeInTheDocument()
    expect(
      within(pro).getByRole("button", { name: "Продлить" }),
    ).toBeInTheDocument()

    fireEvent.change(within(pro).getByLabelText("Срок подписки"), {
      target: { value: "30" },
    })
    fireEvent.click(within(pro).getByRole("button", { name: "Продлить" }))

    expect(screen.getByRole("status")).toHaveTextContent(
      "Оплата тарифа Pro на 30 дней появится позже",
    )
    expect(window.location.pathname).toBe("/subscriptions")
  })

  it("offers the account menu and a way back to the lecture", () => {
    render(<SubscriptionsPage user={PRO_USER} />)

    expect(screen.getByText("Pro User")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Выйти" })).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "К лекции" })).toHaveAttribute(
      "href",
      "/",
    )
  })
})
