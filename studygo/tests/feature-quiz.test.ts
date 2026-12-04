import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  createQuiz,
  loadQuizLibrary,
  quizLibraryDeps,
  submitQuiz,
} from "../app/mock-quiz/quiz-library.ts";
import { answersWithMisses, createStudent, installFakeClient } from "./support/quiz-fixtures.ts";

// Feature test: a student makes a quiz from their notes, answers it, and sees
// the saved result. Runs the real quiz-library functions in order; the database
// is replaced by FakeSupabase, so SQL and RLS are not exercised here.

const originalDeps = { ...quizLibraryDeps };

afterEach(() => {
  Object.assign(quizLibraryDeps, originalDeps);
});

function startStudent() {
  const fake = createStudent();
  installFakeClient(fake);
  const counts = { awards: 0 };
  quizLibraryDeps.checkEarnedAwards = async () => {
    counts.awards += 1;
    return [];
  };
  return { fake, counts };
}

test("a student makes a quiz from one note, answers it, and sees the saved result in the library", async () => {
  const { counts } = startStudent();

  const quiz = await createQuiz(["f1"], 3, "multiple_choice");
  assert.deepEqual(quiz.source_file_ids, ["f1"]);
  assert.equal(quiz.questions.length, 3);
  assert.equal(counts.awards, 1, "creating a quiz checks awards once");

  const before = await loadQuizLibrary();
  assert.equal(before.quizzes[0]?.id, quiz.id);
  assert.equal(before.quizzes[0]?.completed_at, null);

  // Two correct answers and one wrong one.
  const answers = answersWithMisses(quiz.questions, 1);
  const graded = await submitQuiz(quiz.id, answers);
  assert.equal(graded.score, 2);
  assert.equal(counts.awards, 2, "submitting a quiz checks awards again");

  const after = await loadQuizLibrary();
  const saved = after.quizzes.find(item => item.id === quiz.id);
  assert.equal(saved?.score, 2);
  assert.deepEqual(saved?.answers, answers);
  assert.ok(saved?.completed_at, "the library shows the quiz as completed");
});

test("a failed submit shows the error, saves nothing, and does not check awards", async () => {
  const { counts } = startStudent();
  const quiz = await createQuiz(["f1"], 2, "multiple_choice");
  assert.equal(counts.awards, 1);

  await assert.rejects(() => submitQuiz("missing-quiz", [0, 0]), { message: "Quiz not found." });
  assert.equal(counts.awards, 1);

  const library = await loadQuizLibrary();
  assert.equal(library.quizzes.find(item => item.id === quiz.id)?.completed_at, null);
});
