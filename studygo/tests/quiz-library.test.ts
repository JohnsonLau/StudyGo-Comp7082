import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  createQuiz,
  loadQuizLibrary,
  quizLibraryDeps,
  submitQuiz,
} from "../app/mock-quiz/quiz-library.ts";

const originalDeps = { ...quizLibraryDeps };

type Result = { data?: unknown; error?: { message?: string; context?: unknown } | null };

type FakeOptions = {
  user?: { id: string } | null;
  authError?: { message: string } | null;
  tables?: Record<string, Result>;
  rpc?: (name: string, args: unknown) => Promise<Result>;
  invoke?: (name: string, options: { body: unknown }) => Promise<Result>;
};

/** Installs a fake client and a counter for award checks; restored after each test. */
function useFakes(options: FakeOptions = {}) {
  const calls = { rpc: [] as string[], invoke: [] as string[], awards: 0 };
  const user = options.user === undefined ? { id: "user-1" } : options.user;

  function table(name: string) {
    const chain: Record<string, unknown> = {};
    for (const method of ["select", "order", "limit"]) chain[method] = () => chain;
    chain.returns = () => Promise.resolve({ data: [], error: null, ...options.tables?.[name] });
    return chain;
  }

  quizLibraryDeps.createClient = (() => ({
    auth: { getUser: async () => ({ data: { user }, error: options.authError ?? null }) },
    from: table,
    rpc: (name: string, args: unknown) => {
      calls.rpc.push(name);
      return options.rpc ? options.rpc(name, args) : Promise.resolve({ data: null, error: null });
    },
    functions: {
      invoke: (name: string, invokeOptions: { body: unknown }) => {
        calls.invoke.push(name);
        return options.invoke ? options.invoke(name, invokeOptions) : Promise.resolve({ data: null, error: null });
      },
    },
  })) as unknown as typeof quizLibraryDeps.createClient;
  quizLibraryDeps.checkEarnedAwards = async () => {
    calls.awards += 1;
    return [];
  };
  return calls;
}

afterEach(() => {
  Object.assign(quizLibraryDeps, originalDeps);
});

const savedQuiz = { id: "quiz-1", title: "Cells quiz", score: 2 };

// loadQuizLibrary

test("loadQuizLibrary asks the user to sign in when there is no session", async () => {
  const message = "Sign in to create and view your quizzes.";

  useFakes({ user: null });
  await assert.rejects(() => loadQuizLibrary(), { message });

  useFakes({ authError: { message: "session expired" } });
  await assert.rejects(() => loadQuizLibrary(), { message });
});

test("loadQuizLibrary reports a failure to load courses or notes", async () => {
  const message = "Could not load your courses and notes. Please try again.";

  useFakes({ tables: { courses: { error: { message: "boom" } } } });
  await assert.rejects(() => loadQuizLibrary(), { message });

  useFakes({ tables: { files: { error: { message: "boom" } } } });
  await assert.rejects(() => loadQuizLibrary(), { message });
});

test("loadQuizLibrary points at the migration when the quizzes table cannot be read", async () => {
  useFakes({ tables: { mock_quizzes: { error: { message: "relation does not exist" } } } });

  await assert.rejects(() => loadQuizLibrary(), /mock quizzes database migration/);
});

// createQuiz

test("createQuiz throws the RPC error and does not check awards", async () => {
  const calls = useFakes({ rpc: async () => ({ data: null, error: { message: "Not enough key terms." } }) });

  await assert.rejects(() => createQuiz(["f1"], 5, "mixed"), { message: "Not enough key terms." });
  assert.equal(calls.awards, 0);
});

// submitQuiz

test("submitQuiz grades short answers with the function and multiple choice with the RPC", async () => {
  const shortCalls = useFakes({ invoke: async () => ({ data: { quiz: savedQuiz }, error: null }) });
  assert.deepEqual(await submitQuiz("quiz-1", [0, "ATP stores energy."]), savedQuiz);
  assert.deepEqual(shortCalls.invoke, ["grade-mock-quiz"]);
  assert.deepEqual(shortCalls.rpc, []);
  assert.equal(shortCalls.awards, 1);

  const choiceCalls = useFakes({ rpc: async () => ({ data: savedQuiz, error: null }) });
  assert.deepEqual(await submitQuiz("quiz-1", [0, 2, 1]), savedQuiz);
  assert.deepEqual(choiceCalls.rpc, ["submit_mock_quiz"]);
  assert.deepEqual(choiceCalls.invoke, []);
  assert.equal(choiceCalls.awards, 1);
});

test("submitQuiz surfaces the grader's error message and does not check awards", async () => {
  const calls = useFakes({ invoke: async () => ({
    data: null,
    error: { context: Response.json({ error: "Grading is busy." }, { status: 429 }) },
  }) });

  await assert.rejects(() => submitQuiz("quiz-1", ["answer"]), { message: "Grading is busy." });
  assert.equal(calls.awards, 0);
});

test("submitQuiz falls back to a default message when the grader error has no usable body", async () => {
  const message = "Could not grade your answers. Please try again.";

  useFakes({ invoke: async () => ({ data: null, error: { context: new Response("not json", { status: 500 }) } }) });
  await assert.rejects(() => submitQuiz("quiz-1", ["answer"]), { message });

  useFakes({ invoke: async () => ({ data: null, error: { message: "network down" } }) });
  await assert.rejects(() => submitQuiz("quiz-1", ["answer"]), { message });
});

test("submitQuiz rejects a grading response without a quiz", async () => {
  useFakes({ invoke: async () => ({ data: {}, error: null }) });

  await assert.rejects(
    () => submitQuiz("quiz-1", ["answer"]),
    { message: "No grading result was returned. Please try again." },
  );
});

test("submitQuiz throws the RPC error for multiple choice and does not check awards", async () => {
  const calls = useFakes({ rpc: async () => ({ data: null, error: { message: "Quiz already submitted." } }) });

  await assert.rejects(() => submitQuiz("quiz-1", [0, 1]), { message: "Quiz already submitted." });
  assert.equal(calls.awards, 0);
});
