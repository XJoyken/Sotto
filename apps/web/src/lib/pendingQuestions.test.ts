import { describe, expect, it } from "vitest"

import { addPendingQuestion, takePendingBatch } from "./pendingQuestions"

describe("addPendingQuestion", () => {
  it("appends a question and keeps the order of questions asked", () => {
    const pending = addPendingQuestion([], "Почему небо голубое?")

    expect(addPendingQuestion(pending, "Как работает сеть?")).toEqual([
      "Почему небо голубое?",
      "Как работает сеть?",
    ])
  })

  it("does not add the same question twice regardless of case, spacing, or punctuation", () => {
    const pending = addPendingQuestion([], "Почему небо голубое?")

    expect(
      addPendingQuestion(
        addPendingQuestion(pending, "  почему   небо голубое  "),
        "Почему небо голубое",
      ),
    ).toEqual(["Почему небо голубое?"])
  })

  it("ignores an empty question", () => {
    const pending = ["Почему небо голубое?"]

    expect(addPendingQuestion(pending, "   ")).toBe(pending)
  })
})

describe("takePendingBatch", () => {
  it("returns null when nothing is pending", () => {
    expect(takePendingBatch([])).toBeNull()
  })

  it("sends the last three questions as separate lines and keeps the earlier ones", () => {
    const batch = takePendingBatch([
      "Первый вопрос?",
      "Второй вопрос?",
      "Третий вопрос?",
      "Четвёртый вопрос?",
      "Пятый вопрос?",
    ])

    expect(batch).toEqual({
      question: "Третий вопрос?\nЧетвёртый вопрос?\nПятый вопрос?",
      remaining: ["Первый вопрос?", "Второй вопрос?"],
    })
  })

  it("leaves nothing pending after sending up to three questions", () => {
    expect(takePendingBatch(["Первый вопрос?", "Второй вопрос?"])).toEqual({
      question: "Первый вопрос?\nВторой вопрос?",
      remaining: [],
    })
  })
})
