import { describe, expect, it } from "vitest"

import { GENERAL_ANSWER_MARKER, presentAnswer } from "./answerMarkers"

describe("presentAnswer", () => {
  it("leaves a normal lecture answer untouched", () => {
    expect(presentAnswer("Обучение с учителем использует метки.")).toEqual({
      text: "Обучение с учителем использует метки.",
      isGeneral: false,
      pendingMarker: false,
    })
  })

  it("strips a complete marker and flags the answer as general", () => {
    expect(presentAnswer(`${GENERAL_ANSWER_MARKER} Это общий ответ.`)).toEqual({
      text: "Это общий ответ.",
      isGeneral: true,
      pendingMarker: false,
    })
  })

  it("is case-insensitive", () => {
    expect(presentAnswer("нет данных лекции: общий ответ")).toEqual({
      text: "общий ответ",
      isGeneral: true,
      pendingMarker: false,
    })
  })

  it("hides a partial marker", () => {
    expect(presentAnswer("НЕТ ДАННЫХ")).toEqual({
      text: "",
      isGeneral: false,
      pendingMarker: true,
    })
  })

  it("does not hide a normal answer that merely starts with the same letters", () => {
    expect(presentAnswer("Нет, это не так.")).toEqual({
      text: "Нет, это не так.",
      isGeneral: false,
      pendingMarker: false,
    })
  })

  it("does not touch a marker in the middle of an answer", () => {
    const text = "По лекции: НЕТ ДАННЫХ ЛЕКЦИИ: это просто цитата."
    expect(presentAnswer(text)).toEqual({
      text,
      isGeneral: false,
      pendingMarker: false,
    })
  })
})
