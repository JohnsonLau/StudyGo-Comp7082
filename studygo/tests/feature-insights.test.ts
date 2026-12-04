import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createQuiz, loadQuizLibrary, quizLibraryDeps, submitQuiz } from "../app/mock-quiz/quiz-library.ts";
import { InsightsLogic, type FileCourseRow, type QuizInsightRow } from "../utils/insights.ts";
import { answersWithMisses, createStudent, installFakeClient } from "./support/quiz-fixtures.ts";
import type { FakeSupabase } from "./support/fake-supabase.ts";

// Feature tests: what a student sees on the insights page after taking quizzes.
// These run the real quiz-library functions, then feed the saved quizzes through
// InsightsLogic the way the insights page does. The page's own queries are not run
// (they live inside a server component), and the database is a FakeSupabase.

const originalDeps = { ...quizLibraryDeps };

afterEach(() => {
  Object.assign(quizLibraryDeps, originalDeps);
});

function startStudent() {
  const fake = createStudent();
  installFakeClient(fake);
  quizLibraryDeps.checkEarnedAwards = async () => [];
  return fake;
}

/** Files joined with their course name, like the page's files query returns. */
function filesWithCourses(fake: FakeSupabase): FileCourseRow[] {
  return fake.tables.files.map(file => {
    const course = fake.tables.courses.find(row => row.id === file.course_id);
    return { id: String(file.id), courses: course ? { name: String(course.name) } : null };
  });
}

async function savedQuizzes() {
  return (await loadQuizLibrary()).quizzes as unknown as QuizInsightRow[];
}

test("after a student finishes a quiz, insights name the course and the missed concept", async () => {
  const fake = startStudent();
  const quiz = await createQuiz(["f1"], 3, "multiple_choice");
  await submitQuiz(quiz.id, answersWithMisses(quiz.questions, 1));

  const quizzes = await savedQuizzes();
  const courseNames = InsightsLogic.buildCourseNamesByFile(filesWithCourses(fake));
  const results = InsightsLogic.buildQuizResults(quizzes, courseNames);

  assert.equal(results.length, 1);
  assert.equal(results[0].percentage, 67);
  assert.deepEqual(results[0].courseNames, ["Biology"]);
  assert.deepEqual(results[0].missedExplanations, [quiz.questions[2].explanation]);
  assert.deepEqual(results[0].correctExplanations, [quiz.questions[0].explanation, quiz.questions[1].explanation]);

  assert.match(InsightsLogic.summaryTitle(results[0]), /Biology/);
  assert.match(InsightsLogic.summarySuggestion(results[0]), new RegExp(quiz.questions[2].explanation));
  assert.deepEqual(InsightsLogic.pickStrengths(results), results[0].correctExplanations);
  assert.deepEqual(InsightsLogic.uniqueSourceFileIds(quizzes), ["f1"]);
});

test("insights point at the weakest course across several quizzes", async () => {
  const fake = startStudent();
  const biology = await createQuiz(["f1"], 3, "multiple_choice");
  await submitQuiz(biology.id, answersWithMisses(biology.questions, 0));
  const chemistry = await createQuiz(["f2"], 2, "multiple_choice");
  await submitQuiz(chemistry.id, answersWithMisses(chemistry.questions, 2));

  const courseNames = InsightsLogic.buildCourseNamesByFile(filesWithCourses(fake));
  const results = InsightsLogic.buildQuizResults(await savedQuizzes(), courseNames);

  assert.deepEqual(results.map(result => result.percentage), [0, 100]);
  assert.deepEqual(results[0].courseNames, ["Chemistry"]);
  assert.match(InsightsLogic.summaryTitle(results[0]), /Chemistry/);
  assert.deepEqual(InsightsLogic.pickImprovementResults(results).map(result => result.quiz.id), [chemistry.id, biology.id]);
});
