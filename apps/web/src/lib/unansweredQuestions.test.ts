import { describe, expect, it } from "vitest"

import {
  addUnansweredQuestion,
  takeLatestUnansweredBatch,
} from "./unansweredQuestions"

describe("addUnansweredQuestion", () => {
  it("appends a question and keeps the order of questions asked", () => {
    const unanswered = addUnansweredQuestion([], "Почему небо голубое?")

    expect(addUnansweredQuestion(unanswered, "Как работает сеть?")).toEqual([
      "Почему небо голубое?",
      "Как работает сеть?",
    ])
  })

  it("does not add the same question twice regardless of case, spacing, or punctuation", () => {
    const unanswered = addUnansweredQuestion([], "Почему небо голубое?")

    expect(
      addUnansweredQuestion(
        addUnansweredQuestion(unanswered, "  почему   небо голубое  "),
        "Почему небо голубое",
      ),
    ).toEqual(["Почему небо голубое?"])
  })

  it("ignores an empty question", () => {
    const unanswered = ["Почему небо голубое?"]

    expect(addUnansweredQuestion(unanswered, "   ")).toBe(unanswered)
  })
})

describe("takeLatestUnansweredBatch", () => {
  it("returns null when nothing is unanswered", () => {
    expect(takeLatestUnansweredBatch([])).toBeNull()
  })

  it("prefixes the latest three questions with the numbering instruction and keeps the earlier ones", () => {
    const batch = takeLatestUnansweredBatch([
      "Первый вопрос?",
      "Второй вопрос?",
      "Третий вопрос?",
      "Четвёртый вопрос?",
      "Пятый вопрос?",
    ])

    expect(batch).toEqual({
      question:
        "Ответь на каждый вопрос отдельно, по порядку, с нумерацией:\n" +
        "Третий вопрос?\nЧетвёртый вопрос?\nПятый вопрос?",
      remaining: ["Первый вопрос?", "Второй вопрос?"],
    })
  })

  it("leaves nothing unanswered after sending up to three questions", () => {
    expect(
      takeLatestUnansweredBatch(["Первый вопрос?", "Второй вопрос?"]),
    ).toEqual({
      question:
        "Ответь на каждый вопрос отдельно, по порядку, с нумерацией:\n" +
        "Первый вопрос?\nВторой вопрос?",
      remaining: [],
    })
  })
})
