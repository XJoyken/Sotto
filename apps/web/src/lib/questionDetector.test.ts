import { describe, expect, it } from "vitest"

import {
  MAX_QUESTION_CHARS,
  looksLikeQuestion,
  normalizeQuestion,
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

describe("normalizeQuestion", () => {
  it("normalizes case and punctuation for deduplication", () => {
    expect(normalizeQuestion("  Почему, небо голубое?! ")).toBe(
      "почему небо голубое",
    )
  })
})
