import assert from "node:assert/strict";
import { test } from "node:test";
import { MockQuizLogic, maxAnswerLength, type Question } from "../utils/mock-quiz.ts";

function multipleChoice(correct = 1, type?: "multiple_choice"): Question {
  return {
    ...(type ? { type } : {}),
    prompt: "Which organelle makes ATP?",
    explanation: "Mitochondria make ATP.",
    source_file_id: "f1",
    source_name: "biology.pdf",
    options: ["Nucleus", "Mitochondria", "Ribosome", "Golgi"],
    correct,
  };
}

function shortAnswer(): Question {
  return {
    type: "short_answer",
    prompt: "Explain what ATP does.",
    explanation: "ATP stores energy.",
    source_file_id: "f1",
    source_name: "biology.pdf",
    expected_answer: "ATP stores and transfers energy in the cell.",
  };
}

// isAnswered: multiple choice

test("isAnswered accepts every valid multiple choice index", () => {
  const question = multipleChoice();
  for (let index = 0; index < 4; index++) {
    assert.equal(MockQuizLogic.isAnswered(question, index), true);
  }
});

test("isAnswered rejects multiple choice indexes outside the options", () => {
  const question = multipleChoice();
  assert.equal(MockQuizLogic.isAnswered(question, -1), false);
  assert.equal(MockQuizLogic.isAnswered(question, 4), false);
});

test("isAnswered rejects fractional multiple choice answers", () => {
  assert.equal(MockQuizLogic.isAnswered(multipleChoice(), 1.5), false);
});

test("isAnswered rejects a missing multiple choice answer", () => {
  assert.equal(MockQuizLogic.isAnswered(multipleChoice(), undefined), false);
});

// isAnswered: short answer

test("isAnswered accepts non-empty short answers", () => {
  assert.equal(MockQuizLogic.isAnswered(shortAnswer(), "ATP stores energy."), true);
});

test("isAnswered rejects empty and whitespace-only short answers", () => {
  const question = shortAnswer();
  assert.equal(MockQuizLogic.isAnswered(question, ""), false);
  assert.equal(MockQuizLogic.isAnswered(question, "   \n\t "), false);
});

test("isAnswered rejects missing and numeric answers on short answer", () => {
  const question = shortAnswer();
  assert.equal(MockQuizLogic.isAnswered(question, undefined), false);
  assert.equal(MockQuizLogic.isAnswered(question, 0), false);
});

test("isAnswered allows a short answer of exactly the maximum length", () => {
  assert.equal(MockQuizLogic.isAnswered(shortAnswer(), "a".repeat(maxAnswerLength)), true);
});

test("isAnswered rejects a short answer one character over the maximum", () => {
  assert.equal(MockQuizLogic.isAnswered(shortAnswer(), "a".repeat(maxAnswerLength + 1)), false);
});

test("isAnswered ignores surrounding whitespace when measuring length", () => {
  const padded = `  ${"a".repeat(maxAnswerLength)}  `;
  assert.equal(MockQuizLogic.isAnswered(shortAnswer(), padded), true);
});

test("isAnswered counts emoji as one character each", () => {
  const question = shortAnswer();
  assert.equal(MockQuizLogic.isAnswered(question, "😀".repeat(maxAnswerLength)), true);
  assert.equal(MockQuizLogic.isAnswered(question, "😀".repeat(maxAnswerLength + 1)), false);
});

// getQuizFormat

test("getQuizFormat reports multiple_choice when no question is short answer", () => {
  assert.equal(MockQuizLogic.getQuizFormat([multipleChoice(), multipleChoice(0, "multiple_choice")]), "multiple_choice");
});

test("getQuizFormat reports short_answer when every question is short answer", () => {
  assert.equal(MockQuizLogic.getQuizFormat([shortAnswer(), shortAnswer(), shortAnswer()]), "short_answer");
});

test("getQuizFormat reports mixed when both types are present", () => {
  assert.equal(MockQuizLogic.getQuizFormat([multipleChoice(), shortAnswer()]), "mixed");
  assert.equal(MockQuizLogic.getQuizFormat([shortAnswer(), shortAnswer(), multipleChoice()]), "mixed");
});

// isAnswerCorrect

test("isAnswerCorrect compares multiple choice answers with the correct index", () => {
  const question = multipleChoice(1);
  assert.equal(MockQuizLogic.isAnswerCorrect(question, 1), true);
  assert.equal(MockQuizLogic.isAnswerCorrect(question, 2), false);
});

test("isAnswerCorrect treats a missing multiple choice answer as wrong", () => {
  assert.equal(MockQuizLogic.isAnswerCorrect(multipleChoice(0), undefined), false);
});

test("isAnswerCorrect ignores the grade for multiple choice", () => {
  const question = multipleChoice(1);
  assert.equal(MockQuizLogic.isAnswerCorrect(question, 2, { is_correct: true, feedback: "" }), false);
  assert.equal(MockQuizLogic.isAnswerCorrect(question, 1, { is_correct: false, feedback: "" }), true);
});

test("isAnswerCorrect uses the grader result for short answers", () => {
  const question = shortAnswer();
  assert.equal(MockQuizLogic.isAnswerCorrect(question, "ATP stores energy.", { is_correct: true, feedback: "Good." }), true);
  assert.equal(MockQuizLogic.isAnswerCorrect(question, "It is a protein.", { is_correct: false, feedback: "Not quite." }), false);
});

test("isAnswerCorrect marks an ungraded short answer as wrong", () => {
  const question = shortAnswer();
  assert.equal(MockQuizLogic.isAnswerCorrect(question, "ATP stores and transfers energy in the cell."), false);
  assert.equal(MockQuizLogic.isAnswerCorrect(question, "text", undefined), false);
});
