import { describe, expect, it } from "vitest"

import {
  addUnansweredQuestion,
  MAX_UNANSWERED_QUESTIONS,
  takeLatestUnansweredBatch,
  takeSelectedUnansweredBatch,
  unansweredAction,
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

  it("keeps only the ten latest questions and drops the oldest", () => {
    let unanswered: string[] = []
    for (let index = 1; index <= MAX_UNANSWERED_QUESTIONS + 2; index += 1) {
      unanswered = addUnansweredQuestion(unanswered, `Вопрос ${index}?`)
    }

    expect(unanswered).toHaveLength(MAX_UNANSWERED_QUESTIONS)
    expect(unanswered[0]).toBe("Вопрос 3?")
    expect(unanswered.at(-1)).toBe("Вопрос 12?")
  })
})

describe("takeLatestUnansweredBatch", () => {
  it("returns null when nothing is unanswered", () => {
    expect(takeLatestUnansweredBatch([])).toBeNull()
  })

  it("prefixes the latest five questions with the numbering instruction and keeps the earlier ones", () => {
    const batch = takeLatestUnansweredBatch([
      "Первый вопрос?",
      "Второй вопрос?",
      "Третий вопрос?",
      "Четвёртый вопрос?",
      "Пятый вопрос?",
      "Шестой вопрос?",
      "Седьмой вопрос?",
    ])

    expect(batch).toEqual({
      question:
        "Ответь на каждый вопрос отдельно, по порядку, с нумерацией:\n" +
        "Третий вопрос?\nЧетвёртый вопрос?\nПятый вопрос?\nШестой вопрос?\nСедьмой вопрос?",
      remaining: ["Первый вопрос?", "Второй вопрос?"],
    })
  })

  it("leaves nothing unanswered after sending up to five questions", () => {
    expect(
      takeLatestUnansweredBatch(["Первый вопрос?", "Второй вопрос?"]),
    ).toEqual({
      question:
        "Ответь на каждый вопрос отдельно, по порядку, с нумерацией:\n" +
        "Первый вопрос?\nВторой вопрос?",
      remaining: [],
    })
  })

  it("prefixes a single question with the numbering instruction", () => {
    expect(takeLatestUnansweredBatch(["Единственный вопрос?"])).toEqual({
      question:
        "Ответь на каждый вопрос отдельно, по порядку, с нумерацией:\n" +
        "Единственный вопрос?",
      remaining: [],
    })
  })
})

describe("unansweredAction", () => {
  it("sends the whole list and labels the action when nothing is selected and the list fits five", () => {
    expect(
      unansweredAction(["Первый вопрос?", "Второй вопрос?"], []),
    ).toEqual({
      questions: ["Первый вопрос?", "Второй вопрос?"],
      label: "Ответить все",
    })
  })

  it("sends the latest five and labels the action when nothing is selected and the list is longer", () => {
    expect(
      unansweredAction(
        [
          "Первый вопрос?",
          "Второй вопрос?",
          "Третий вопрос?",
          "Четвёртый вопрос?",
          "Пятый вопрос?",
          "Шестой вопрос?",
          "Седьмой вопрос?",
        ],
        [],
      ),
    ).toEqual({
      questions: [
        "Третий вопрос?",
        "Четвёртый вопрос?",
        "Пятый вопрос?",
        "Шестой вопрос?",
        "Седьмой вопрос?",
      ],
      label: "Ответить на последние 5",
    })
  })

  it("sends the selected questions in list order and labels the action with their count", () => {
    expect(
      unansweredAction(
        ["Первый вопрос?", "Второй вопрос?", "Третий вопрос?"],
        ["Третий вопрос?", "Первый вопрос?"],
      ),
    ).toEqual({
      questions: ["Первый вопрос?", "Третий вопрос?"],
      label: "Ответить на 2",
    })
  })

  it("ignores selected questions that are no longer in the list", () => {
    expect(
      unansweredAction(["Первый вопрос?"], ["Пропавший вопрос?"]),
    ).toEqual({
      questions: ["Первый вопрос?"],
      label: "Ответить все",
    })
  })
})

describe("takeSelectedUnansweredBatch", () => {
  it("returns null when nothing is selected", () => {
    expect(
      takeSelectedUnansweredBatch(["Первый вопрос?"], []),
    ).toBeNull()
  })

  it("sends selected questions in list order and keeps the unsent ones", () => {
    expect(
      takeSelectedUnansweredBatch(
        ["Первый вопрос?", "Второй вопрос?", "Третий вопрос?"],
        ["Третий вопрос?", "Первый вопрос?"],
      ),
    ).toEqual({
      question:
        "Ответь на каждый вопрос отдельно, по порядку, с нумерацией:\n" +
        "Первый вопрос?\nТретий вопрос?",
      remaining: ["Второй вопрос?"],
    })
  })

  it("prefixes a single selected question with the numbering instruction", () => {
    expect(
      takeSelectedUnansweredBatch(
        ["Первый вопрос?", "Второй вопрос?"],
        ["Второй вопрос?"],
      ),
    ).toEqual({
      question:
        "Ответь на каждый вопрос отдельно, по порядку, с нумерацией:\n" +
        "Второй вопрос?",
      remaining: ["Первый вопрос?"],
    })
  })
})
