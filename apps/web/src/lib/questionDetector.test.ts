import { describe, expect, it } from "vitest"

import {
  MAX_QUESTION_CHARS,
  extractQuestions,
  focusQuestion,
  lastSentences,
  looksLikeQuestion,
} from "./questionDetector"

describe("looksLikeQuestion", () => {
  it("detects a question mark", () => {
    expect(looksLikeQuestion("Почему небо голубое?")).toBe(true)
  })

  it("detects Russian question words without punctuation", () => {
    expect(looksLikeQuestion("Почему небо голубое")).toBe(true)
    expect(looksLikeQuestion("Что такое обучение с учителем")).toBe(true)
    expect(looksLikeQuestion("Как работает нейронная сеть")).toBe(true)
  })

  it("detects English question words", () => {
    expect(looksLikeQuestion("How does supervised learning work")).toBe(true)
    expect(looksLikeQuestion("What is a neural network")).toBe(true)
  })

  it("ignores ordinary lecture statements", () => {
    expect(looksLikeQuestion("Сегодня мы разберём машинное обучение.")).toBe(false)
    expect(looksLikeQuestion("Нейронные сети состоят из слоёв.")).toBe(false)
    expect(looksLikeQuestion("")).toBe(false)
  })

  it("rejects overly long phrases", () => {
    expect(looksLikeQuestion(`${"почему ".repeat(50)}?`)).toBe(false)
    expect(looksLikeQuestion("a".repeat(MAX_QUESTION_CHARS + 1))).toBe(false)
  })
})

describe("focusQuestion", () => {
  it("returns the question sentence from the end of a long phrase", () => {
    const phrase =
      "Сегодня мы разобрали машинное обучение. Нейронные сети состоят из слоёв. " +
      "Почему небо голубое?"

    expect(focusQuestion(phrase)).toBe("Почему небо голубое?")
  })

  it("returns a short question without the surrounding lecture text", () => {
    expect(focusQuestion("  Почему небо голубое?  ")).toBe("Почему небо голубое?")
    expect(focusQuestion("Как работает нейронная сеть")).toBe(
      "Как работает нейронная сеть",
    )
  })

  it("adds the previous sentence when the question is too short to stand alone", () => {
    expect(focusQuestion("Мы обсуждали рассеяние света. Почему?")).toBe(
      "Мы обсуждали рассеяние света. Почему?",
    )
  })

  it("keeps a standalone question without the previous sentence", () => {
    expect(focusQuestion("Мы обсуждали рассеяние света. Почему небо голубое?")).toBe(
      "Почему небо голубое?",
    )
  })

  it("finds a question before a trailing remark", () => {
    expect(focusQuestion("Почему небо голубое? Запишите это.")).toBe(
      "Почему небо голубое?",
    )
  })

  it("ignores a question that is older than the last two sentences", () => {
    expect(
      focusQuestion(
        "Как работает сеть? Сегодня мы разобрали машинное обучение. " +
          "Нейронные сети состоят из слоёв.",
      ),
    ).toBeNull()
  })

  it("ignores ordinary lecture statements and empty text", () => {
    expect(focusQuestion("Сегодня мы разберём машинное обучение.")).toBeNull()
    expect(focusQuestion("")).toBeNull()
    expect(focusQuestion("   ")).toBeNull()
  })
})

describe("lastSentences", () => {
  it("returns the last two sentences across transcript phrases", () => {
    expect(
      lastSentences(["Первая фраза. Вторая фраза.", "Третья фраза."]),
    ).toBe("Вторая фраза. Третья фраза.")
  })

  it("keeps the order and punctuation of the latest sentences", () => {
    expect(lastSentences(["Это первая. Это вторая! Это третья?"])).toBe(
      "Это вторая! Это третья?",
    )
  })

  it("returns all sentences when there are fewer than two", () => {
    expect(lastSentences(["Единственная фраза."])).toBe("Единственная фраза.")
    expect(lastSentences([])).toBe("")
    expect(lastSentences(["", "   "])).toBe("")
  })
})

describe("extractQuestions", () => {
  it("splits questions separated by question marks", () => {
    expect(
      extractQuestions(
        "Почему небо голубое? Как работает сеть? Что такое AlmaPay?",
      ),
    ).toEqual([
      "Почему небо голубое?",
      "Как работает сеть?",
      "Что такое AlmaPay?",
    ])
  })

  it("splits comma-separated questions without question marks", () => {
    expect(
      extractQuestions(
        "Почему небо голубое, как работает сеть, что такое AlmaPay",
      ),
    ).toEqual([
      "Почему небо голубое",
      "как работает сеть",
      "что такое AlmaPay",
    ])
  })

  it("drops a preamble before the first question", () => {
    expect(extractQuestions("Итак, почему небо голубое?")).toEqual([
      "почему небо голубое?",
    ])
  })

  it("does not treat a statement with a question word as a question", () => {
    expect(extractQuestions("Мы обсудим, как работает сеть")).toEqual([])
  })

  it("returns one question from a single-question phrase", () => {
    expect(extractQuestions("Почему небо голубое")).toEqual([
      "Почему небо голубое",
    ])
  })

  it("deduplicates repeated questions", () => {
    expect(extractQuestions("Почему небо голубое? Почему небо голубое?")).toEqual(
      ["Почему небо голубое?"],
    )
  })

  it("ignores ordinary lecture statements", () => {
    expect(extractQuestions("Сегодня мы разберём машинное обучение.")).toEqual([])
  })
})
