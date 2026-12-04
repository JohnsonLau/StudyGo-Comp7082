import { checkEarnedAwards } from "../../utils/awards";
import { createSupabaseBrowserClient } from "../../utils/supabase/browser";
import type { QuizAnswer, QuizFormat, SavedQuiz } from "../../utils/mock-quiz";

export type Course = { id: string; code: string; name: string };
export type Note = {
  id: string;
  file_name: string;
  course_id: string | null;
  file_extractions: { status: string; content: { key_terms: { term: string; definition: string }[] } | null } | null;
};

/** Overridable in unit tests so the hosted database is never touched. */
export const quizLibraryDeps = {
  createClient: createSupabaseBrowserClient,
  checkEarnedAwards,
};

export const quizColumns = "id, title, source_file_ids, questions, answers, grading, grading_model, score, created_at, completed_at, elapsed_seconds";

export async function loadQuizLibrary() {
  const db = quizLibraryDeps.createClient();
  const { data: auth, error: authError } = await db.auth.getUser();
  if (authError || !auth.user) throw new Error("Sign in to create and view your quizzes.");
  const [courses, notes, quizzes] = await Promise.all([
    db.from("courses").select("id, code, name").order("name").returns<Course[]>(),
    db.from("files").select("id, file_name, course_id, file_extractions(status, content)").order("created_at", { ascending: false }).returns<Note[]>(),
    db.from("mock_quizzes").select(quizColumns).order("created_at", { ascending: false }).limit(30).returns<SavedQuiz[]>(),
  ]);
  if (courses.error || notes.error) throw new Error("Could not load your courses and notes. Please try again.");
  if (quizzes.error) throw new Error("Could not load quizzes. Check that the mock quizzes database migration is applied, then try again.");
  return { courses: courses.data ?? [], notes: notes.data ?? [], quizzes: quizzes.data ?? [] };
}

export async function createQuiz(fileIds: string[], count: number, format: QuizFormat): Promise<SavedQuiz> {
  const { data, error } = await quizLibraryDeps.createClient().rpc("create_mock_quiz", { p_file_ids: fileIds, p_count: count, p_format: format });
  if (error) throw new Error(error.message);
  void quizLibraryDeps.checkEarnedAwards();
  return data as SavedQuiz;
}

export async function submitQuiz(quizId: string, answers: QuizAnswer[]): Promise<SavedQuiz> {
  const db = quizLibraryDeps.createClient();
  let saved: SavedQuiz;
  if (answers.some(answer => typeof answer === "string")) {
    const { data, error } = await db.functions.invoke("grade-mock-quiz", { body: { quiz_id: quizId, answers } });
    if (error) {
      let message = "Could not grade your answers. Please try again.";
      if (error.context instanceof Response) {
        const body = await error.context.json().catch(() => null);
        if (typeof body?.error === "string") message = body.error;
      }
      throw new Error(message);
    }
    if (!data?.quiz) throw new Error("No grading result was returned. Please try again.");
    saved = data.quiz as SavedQuiz;
  } else {
    const { data, error } = await db.rpc("submit_mock_quiz", { p_quiz_id: quizId, p_answers: answers });
    if (error) throw new Error(error.message);
    saved = data as SavedQuiz;
  }
  void quizLibraryDeps.checkEarnedAwards();
  return saved;
}
