import { quizLibraryDeps } from "../../app/mock-quiz/quiz-library.ts";
import { FakeSupabase, type Row } from "./fake-supabase.ts";

/**
 * Shared setup for the quiz-related feature tests: a signed-in student with two
 * courses, and simplified stand-ins for the create_mock_quiz and
 * submit_mock_quiz RPCs that keep quizzes in the fake's mock_quizzes table.
 */

type Term = { term: string; definition: string };

function keyTermsOf(file: Row): Term[] {
  return (file.file_extractions as { content: { key_terms: Term[] } }).content.key_terms;
}

export function registerQuizRpcs(fake: FakeSupabase) {
  fake.handlers.set("create_mock_quiz", args => {
    const fileIds = args.p_file_ids as string[];
    const count = args.p_count as number;
    const files = fake.tables.files.filter(file => fileIds.includes(String(file.id)));
    const sources = files.flatMap(file => keyTermsOf(file).map(term => ({ file, term })));

    // One question per key term. The real RPC also varies formats; this does not.
    const questions = sources.slice(0, count).map(({ file, term }, index) => {
      const correct = index % 4;
      const options = ["Wrong A", "Wrong B", "Wrong C", "Wrong D"];
      options[correct] = term.definition;
      return {
        prompt: `What is ${term.term}?`,
        explanation: term.definition,
        source_file_id: file.id,
        source_name: file.file_name,
        options,
        correct,
      };
    });

    const quiz: Row = {
      id: `quiz-${fake.tables.mock_quizzes.length + 1}`,
      title: `Quiz on ${files.map(file => file.file_name).join(", ")}`,
      source_file_ids: fileIds,
      questions,
      answers: null,
      grading: null,
      grading_model: null,
      score: null,
      created_at: new Date().toISOString(),
      completed_at: null,
      elapsed_seconds: null,
    };
    fake.tables.mock_quizzes.push(quiz);
    return { data: quiz, error: null };
  });

  fake.handlers.set("submit_mock_quiz", args => {
    const quiz = fake.tables.mock_quizzes.find(row => row.id === args.p_quiz_id);
    if (!quiz) return { data: null, error: { message: "Quiz not found." } };

    const questions = quiz.questions as { correct: number }[];
    const answers = args.p_answers as number[];
    quiz.answers = answers;
    quiz.score = questions.filter((question, index) => answers[index] === question.correct).length;
    quiz.completed_at = new Date().toISOString();
    return { data: quiz, error: null };
  });
}

/** A signed-in student with two courses; f3 is still processing and must not be used. */
export function createStudent(): FakeSupabase {
  const fake = new FakeSupabase({ id: "student-1" }, {
    courses: [
      { id: "bio", code: "BIO", name: "Biology" },
      { id: "chem", code: "CHEM", name: "Chemistry" },
    ],
    files: [
      {
        id: "f1",
        file_name: "cells.pdf",
        course_id: "bio",
        file_extractions: {
          status: "ready",
          content: { key_terms: [
            { term: "Nucleus", definition: "Stores genetic material" },
            { term: "Ribosome", definition: "Makes proteins" },
            { term: "Membrane", definition: "Controls transport" },
            { term: "Mitochondrion", definition: "Produces ATP" },
          ] },
        },
      },
      {
        id: "f2",
        file_name: "bonds.pdf",
        course_id: "chem",
        file_extractions: {
          status: "ready",
          content: { key_terms: [
            { term: "Ionic bond", definition: "Transfer of electrons" },
            { term: "Covalent bond", definition: "Shared electrons" },
          ] },
        },
      },
      { id: "f3", file_name: "draft.pdf", course_id: "bio", file_extractions: { status: "processing", content: null } },
    ],
    mock_quizzes: [],
  });
  registerQuizRpcs(fake);
  return fake;
}

/** Makes quiz-library talk to the fake. Tests restore quizLibraryDeps afterwards. */
export function installFakeClient(fake: FakeSupabase) {
  quizLibraryDeps.createClient = (() => fake.asClient()) as unknown as typeof quizLibraryDeps.createClient;
}

/** Answers every question correctly except the last `wrong` ones. */
export function answersWithMisses(questions: unknown[], wrong: number): number[] {
  return (questions as { correct: number }[]).map((question, index) =>
    index < questions.length - wrong ? question.correct : (question.correct + 1) % 4,
  );
}
