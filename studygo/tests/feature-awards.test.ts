import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createQuiz, loadQuizLibrary, quizLibraryDeps, submitQuiz } from "../app/mock-quiz/quiz-library.ts";
import { AwardNoticeQueue } from "../utils/award-queue.ts";
import { checkEarnedAwards, loadAwards } from "../utils/awards.ts";
import { answersWithMisses, createStudent, installFakeClient } from "./support/quiz-fixtures.ts";
import type { FakeSupabase } from "./support/fake-supabase.ts";

// Feature tests: finishing quiz steps unlocks awards, which reach the toast queue
// one at a time and never twice. These run the real quiz-library, checkEarnedAwards,
// loadAwards, and AwardNoticeQueue; the award rules themselves live in SQL, so the
// fake below uses two simplified stand-in rules (see `catalog`).

const originalDeps = { ...quizLibraryDeps };

afterEach(() => {
  Object.assign(quizLibraryDeps, originalDeps);
});

const catalog = [
  { award_id: "quiz-generation", title: "Quiz Generation", description: "Generate a quiz.", unit: "quizzes", target: 1, sort_order: 1 },
  { award_id: "quiz-dedication", title: "Quiz Dedication", description: "Finish a quiz.", unit: "quizzes", target: 1, sort_order: 2 },
];

function progressFor(fake: FakeSupabase, awardId: string) {
  const quizzes = fake.tables.mock_quizzes;
  return awardId === "quiz-generation" ? quizzes.length : quizzes.filter(quiz => quiz.completed_at !== null).length;
}

function registerAwardRpcs(fake: FakeSupabase) {
  fake.tables.user_awards = [];

  fake.handlers.set("unlock_earned_awards", () => {
    const earned = [];
    for (const award of catalog) {
      const alreadyEarned = fake.tables.user_awards.some(row => row.award_id === award.award_id);
      if (!alreadyEarned && progressFor(fake, award.award_id) >= award.target) {
        fake.tables.user_awards.push({ award_id: award.award_id, unlocked_at: new Date().toISOString() });
        earned.push({ award_id: award.award_id, title: award.title, description: award.description });
      }
    }
    return { data: earned, error: null };
  });

  fake.handlers.set("sync_user_awards", () => ({
    data: catalog.map(award => ({
      ...award,
      current_progress: Math.min(progressFor(fake, award.award_id), award.target),
      unlocked_at: fake.tables.user_awards.find(row => row.award_id === award.award_id)?.unlocked_at ?? null,
    })),
    error: null,
  }));
}

/** A student whose quiz actions run the real awards check into `queue`. */
function startStudent(queue: AwardNoticeQueue) {
  const fake = createStudent();
  registerAwardRpcs(fake);
  installFakeClient(fake);

  const pending: Promise<unknown>[] = [];
  quizLibraryDeps.checkEarnedAwards = () => {
    const check = checkEarnedAwards(fake.asClient(), queue);
    pending.push(check);
    return check;
  };
  // The quiz functions fire the awards check without waiting for it.
  const settle = async () => {
    await Promise.all(pending.splice(0));
  };
  return { fake, settle };
}

test("creating and finishing quizzes unlocks each award once, shown one at a time", async () => {
  const queue = new AwardNoticeQueue();
  const { fake, settle } = startStudent(queue);

  const quiz = await createQuiz(["f1"], 3, "multiple_choice");
  await settle();
  assert.equal(queue.getCurrent()?.title, "Quiz Generation");
  queue.dismiss("quiz-generation");
  assert.equal(queue.getCurrent(), null);

  await submitQuiz(quiz.id, answersWithMisses(quiz.questions, 0));
  await settle();
  assert.equal(queue.getCurrent()?.title, "Quiz Dedication");
  queue.dismiss("quiz-dedication");

  // A second quiz earns nothing new, so nothing is shown again.
  await createQuiz(["f2"], 2, "multiple_choice");
  await settle();
  assert.equal(queue.getCurrent(), null);

  const awards = await loadAwards(fake.asClient());
  assert.deepEqual(awards.map(award => [award.award_id, award.unlocked_at !== null]), [
    ["quiz-generation", true],
    ["quiz-dedication", true],
  ]);
  assert.equal(fake.tables.user_awards.length, 2);
});

test("an awards failure never breaks creating or finishing a quiz", async t => {
  const logged = t.mock.method(console, "error", () => {});
  const queue = new AwardNoticeQueue();
  const { fake, settle } = startStudent(queue);
  fake.handlers.set("unlock_earned_awards", () => ({ data: null, error: { message: "awards unavailable" } }));

  const quiz = await createQuiz(["f1"], 3, "multiple_choice");
  const graded = await submitQuiz(quiz.id, answersWithMisses(quiz.questions, 1));
  await settle();

  assert.equal(graded.score, 2);
  assert.equal(queue.getCurrent(), null);
  assert.equal(logged.mock.callCount(), 2);
  const saved = (await loadQuizLibrary()).quizzes.find(item => item.id === quiz.id);
  assert.ok(saved?.completed_at);
});
