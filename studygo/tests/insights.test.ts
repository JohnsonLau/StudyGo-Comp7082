import assert from "node:assert/strict";
import { test } from "node:test";
import {
  InsightsLogic,
  type FileCourseRow,
  type QuizInsightRow,
  type QuizQuestion,
  type QuizResult,
} from "../utils/insights.ts";

function question(correct: number, explanation: string) {
  return { correct, explanation };
}

function makeQuiz(overrides: Partial<QuizInsightRow> = {}): QuizInsightRow {
  return {
    id: "q1",
    title: "Cells quiz",
    source_file_ids: ["f1"],
    questions: [
      question(0, "ATP stores energy."),
      question(1, "Mitochondria make ATP."),
      question(0, "Cells are the unit of life."),
    ],
    // Questions 1 and 2 are right, question 3 is missed.
    answers: [0, 1, 2],
    grading: null,
    score: 2,
    created_at: "2026-12-01T10:00:00Z",
    completed_at: "2026-12-01T10:05:00Z",
    ...overrides,
  };
}

function makeResult(overrides: Partial<QuizResult> = {}): QuizResult {
  return {
    quiz: makeQuiz(),
    answers: [0],
    missedExplanations: [],
    correctExplanations: [],
    courseNames: [],
    percentage: 50,
    ...overrides,
  };
}

const biologyByFile = new Map([["f1", "Biology"]]);

// ---------------------------------------------------------------------------
// Parsing and lookup helpers
// ---------------------------------------------------------------------------

test("isQuizQuestion accepts objects with a numeric correct and string explanation", () => {
  assert.equal(InsightsLogic.isQuizQuestion({ correct: 1, explanation: "Because." }), true);
  assert.equal(InsightsLogic.isQuizQuestion({ correct: "1", explanation: "Because." }), false);
  assert.equal(InsightsLogic.isQuizQuestion({ correct: 1 }), false);
  assert.equal(InsightsLogic.isQuizQuestion(null), false);
  assert.equal(InsightsLogic.isQuizQuestion("question"), false);
});

test("startOfUtcDay returns midnight UTC without changing the input date", () => {
  const now = new Date("2026-12-02T15:30:45.123Z");

  assert.equal(InsightsLogic.startOfUtcDay(now).toISOString(), "2026-12-02T00:00:00.000Z");
  assert.equal(now.toISOString(), "2026-12-02T15:30:45.123Z");
});

test("uniqueSourceFileIds deduplicates ids and ignores malformed entries", () => {
  const ids = InsightsLogic.uniqueSourceFileIds([
    { source_file_ids: ["f1", "f2"] },
    { source_file_ids: ["f2", 7, null, "f3"] },
    { source_file_ids: "not-an-array" },
    { source_file_ids: null },
  ]);

  assert.deepEqual(ids, ["f1", "f2", "f3"]);
});

test("buildCourseNamesByFile skips files without a named course", () => {
  const files: FileCourseRow[] = [
    { id: "f1", courses: { name: "Biology" } },
    { id: "f2", courses: null },
    { id: "f3", courses: { name: "" } },
  ];

  assert.deepEqual([...InsightsLogic.buildCourseNamesByFile(files)], [["f1", "Biology"]]);
});

// ---------------------------------------------------------------------------
// Quiz results
// ---------------------------------------------------------------------------

test("buildQuizResult separates missed and correct explanations and rounds the percentage", () => {
  const result = InsightsLogic.buildQuizResult(makeQuiz(), biologyByFile);

  assert.ok(result);
  assert.deepEqual(result.missedExplanations, ["Cells are the unit of life."]);
  assert.deepEqual(result.correctExplanations, ["ATP stores energy.", "Mitochondria make ATP."]);
  assert.deepEqual(result.courseNames, ["Biology"]);
  assert.equal(result.percentage, 67);
});

test("buildQuizResult lists each course once even when several files share it", () => {
  const quiz = makeQuiz({ source_file_ids: ["f1", "f2", "f3"] });
  const courses = new Map([["f1", "Biology"], ["f2", "Biology"], ["f3", "Chemistry"]]);

  assert.deepEqual(InsightsLogic.buildQuizResult(quiz, courses)?.courseNames, ["Biology", "Chemistry"]);
});

test("buildQuizResult returns no course names when files have no course", () => {
  assert.deepEqual(InsightsLogic.buildQuizResult(makeQuiz(), new Map())?.courseNames, []);
});

test("buildQuizResult rejects inconsistent or malformed quiz data", () => {
  const invalidQuizzes: Record<string, Partial<QuizInsightRow>> = {
    "missing score": { score: null },
    "fractional score": { score: 1.5 },
    "negative score": { score: -1 },
    "score above answer count": { score: 4 },
    "no answers": { answers: [], questions: [] },
    "answers not an array": { answers: "0,1,2" },
    "answer count differs from question count": { answers: [0, 1] },
    "negative answer": { answers: [0, 1, -1] },
    "fractional answer": { answers: [0, 1, 1.5] },
    "non-numeric answer": { answers: [0, 1, "2"] },
    "malformed question": { questions: [question(0, "A"), question(1, "B"), { correct: 0 }] },
    "questions not an array": { questions: "none" },
  };

  for (const [name, overrides] of Object.entries(invalidQuizzes)) {
    assert.equal(
      InsightsLogic.buildQuizResult(makeQuiz(overrides), biologyByFile),
      null,
      `expected "${name}" to be rejected`,
    );
  }
});

test("buildQuizResults drops invalid quizzes and sorts lowest percentage first", () => {
  const allCorrect = makeQuiz({ id: "perfect", answers: [0, 1, 0], score: 3 });
  const lowScore = makeQuiz({ id: "weak", score: 1 });
  const invalid = makeQuiz({ id: "broken", score: null });

  const results = InsightsLogic.buildQuizResults([allCorrect, lowScore, invalid], biologyByFile);

  assert.deepEqual(results.map(result => result.quiz.id), ["weak", "perfect"]);
  assert.deepEqual(results.map(result => result.percentage), [33, 100]);
});

// ---------------------------------------------------------------------------
// Selecting what to show
// ---------------------------------------------------------------------------

test("pickStrengths removes duplicates and keeps at most four", () => {
  const results = [
    makeResult({ correctExplanations: ["a", "b"] }),
    makeResult({ correctExplanations: ["b", "c", "d"] }),
    makeResult({ correctExplanations: ["e", "f"] }),
  ];

  assert.deepEqual(InsightsLogic.pickStrengths(results), ["a", "b", "c", "d"]);
  assert.deepEqual(InsightsLogic.pickStrengths([]), []);
});

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

test("summary text follows the lowest result: none, with courses, without courses, or perfect", () => {
  // No results yet: nudge the student to take a quiz.
  assert.match(InsightsLogic.summaryTitle(undefined), /mock quiz/i);
  assert.match(InsightsLogic.summarySuggestion(undefined), /complete a quiz/i);

  // The title names the courses when known and falls back to the quiz title.
  const withCourses = makeResult({ courseNames: ["Biology", "Chemistry"] });
  const withoutCourses = makeResult({ quiz: makeQuiz({ title: "Cells quiz" }) });
  assert.match(InsightsLogic.summaryTitle(withCourses), /Biology, Chemistry/);
  assert.match(InsightsLogic.summaryTitle(withoutCourses), /Cells quiz/);

  // The suggestion lists missed concepts, or congratulates a perfect lowest score.
  const missed = makeResult({ missedExplanations: ["ATP stores energy.", "Cells are small."] });
  const perfect = makeResult({ quiz: makeQuiz({ title: "Cells quiz" }), missedExplanations: [] });
  assert.match(InsightsLogic.summarySuggestion(missed), /ATP stores energy\. Cells are small\./);
  assert.match(InsightsLogic.summarySuggestion(perfect), /Cells quiz.*answered every question correctly/);
});

test("card text lists missed concepts and pluralizes the count", () => {
  assert.equal(
    InsightsLogic.focusSuggestion(["One.", "Two."]),
    "Review these concepts: One. Two.",
  );
  assert.match(InsightsLogic.focusSuggestion([]), /answered every question correctly/);

  assert.equal(InsightsLogic.missedConceptsDescription(["One."]), "Focus on the 1 concept you missed.");
  assert.equal(InsightsLogic.missedConceptsDescription(["One.", "Two."]), "Focus on the 2 concepts you missed.");
  assert.equal(InsightsLogic.missedConceptsDescription([]), "Strong result on this quiz.");
});

// ---------------------------------------------------------------------------
// Short-answer grading and extra edge cases
// ---------------------------------------------------------------------------

const shortQuestion: QuizQuestion = { type: "short_answer", explanation: "ATP stores energy." };

function shortAnswerQuiz(overrides: Partial<QuizInsightRow> = {}): QuizInsightRow {
  return makeQuiz({
    questions: [shortQuestion],
    answers: ["ATP stores energy for the cell."],
    grading: [{ is_correct: true, feedback: "Good." }],
    score: 1,
    ...overrides,
  });
}

test("readCorrectness uses the grader's verdict for short answers", () => {
  assert.equal(
    InsightsLogic.readCorrectness(shortQuestion, "ATP stores energy.", { is_correct: true, feedback: "Good." }),
    true,
  );
  assert.equal(
    InsightsLogic.readCorrectness(shortQuestion, "It is a protein.", { is_correct: false, feedback: "No." }),
    false,
  );
});

test("readCorrectness returns null when a short answer cannot be judged", () => {
  const grade = { is_correct: true, feedback: "" };
  const unusable: Record<string, [unknown, unknown]> = {
    "answer is a number": [2, grade],
    "answer is blank": ["   ", grade],
    "grade is missing": ["text", undefined],
    "grade is null": ["text", null],
    "grade is not an object": ["text", "correct"],
    "is_correct is missing": ["text", { feedback: "" }],
    "is_correct is not a boolean": ["text", { is_correct: "yes" }],
  };

  for (const [name, [answer, gradeValue]] of Object.entries(unusable)) {
    assert.equal(InsightsLogic.readCorrectness(shortQuestion, answer, gradeValue), null, `expected "${name}" to be null`);
  }
});

test("isQuizQuestion accepts short_answer questions and rejects unknown types", () => {
  assert.equal(InsightsLogic.isQuizQuestion({ type: "short_answer", explanation: "Because." }), true);
  assert.equal(InsightsLogic.isQuizQuestion({ type: "essay", explanation: "Because.", correct: 0 }), false);
});

test("buildQuizResult grades a mixed quiz using grading for short answers", () => {
  const quiz = makeQuiz({
    questions: [
      question(0, "Multiple choice right."),
      { type: "short_answer", explanation: "Short answer missed." },
    ],
    answers: [0, "A vague answer"],
    grading: [null, { is_correct: false, feedback: "Too vague." }],
    score: 1,
  });

  const result = InsightsLogic.buildQuizResult(quiz, biologyByFile);

  assert.ok(result);
  assert.deepEqual(result.correctExplanations, ["Multiple choice right."]);
  assert.deepEqual(result.missedExplanations, ["Short answer missed."]);
  assert.equal(result.percentage, 50);
});

test("buildQuizResult rejects a short-answer quiz with missing or invalid grading", () => {
  const badGrading: Record<string, unknown> = {
    "grading is null": null,
    "grading is empty": [],
    "grade has no verdict": [{ feedback: "No verdict." }],
    "grade verdict is not a boolean": [{ is_correct: "yes", feedback: "" }],
  };

  for (const [name, grading] of Object.entries(badGrading)) {
    assert.equal(
      InsightsLogic.buildQuizResult(shortAnswerQuiz({ grading }), biologyByFile),
      null,
      `expected "${name}" to be rejected`,
    );
  }
  assert.ok(InsightsLogic.buildQuizResult(shortAnswerQuiz(), biologyByFile));
});

test("buildQuizResult accepts a score of zero and reports 0 percent", () => {
  const result = InsightsLogic.buildQuizResult(makeQuiz({ answers: [1, 0, 1], score: 0 }), biologyByFile);

  assert.ok(result);
  assert.equal(result.percentage, 0);
  assert.equal(result.missedExplanations.length, 3);
  assert.deepEqual(result.correctExplanations, []);
});

test("buildQuizResult treats malformed source_file_ids as having no courses instead of throwing", () => {
  for (const sourceFileIds of [null, "f1", 7, ["f1", 7, null]]) {
    const quiz = makeQuiz({ source_file_ids: sourceFileIds as unknown as string[] });
    const result = InsightsLogic.buildQuizResult(quiz, biologyByFile);

    assert.ok(result, `expected ${JSON.stringify(sourceFileIds)} not to reject the quiz`);
    assert.deepEqual(result.courseNames, sourceFileIds instanceof Array ? ["Biology"] : []);
  }
});
