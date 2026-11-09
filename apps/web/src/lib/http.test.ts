import { describe, expect, it } from "vitest"

import { responseError } from "./http"

function responseWith(body: () => Promise<unknown>, status = 400): Response {
  return { status, json: body } as Response
}

describe("responseError", () => {
  it("returns the server detail when the body has one", async () => {
    const response = responseWith(async () => ({ detail: "Файл больше 50 МБ." }), 413)

    expect(await responseError(response, "Ошибка загрузки")).toBe(
      "Файл больше 50 МБ.",
    )
  })

  it("falls back to the label and status when the body has no detail", async () => {
    const response = responseWith(async () => ({}), 500)

    expect(await responseError(response, "Ошибка открытия")).toBe(
      "Ошибка открытия (500)",
    )
  })

  it("falls back when the response body is not JSON", async () => {
    const response = responseWith(async () => {
      throw new SyntaxError("not json")
    }, 502)

    expect(await responseError(response)).toBe("Ошибка запроса (502)")
  })
})
