type QuestionSource = {
  prompt: string;
  explanation: string;
  source_file_id: string;
  source_name: string;
};

export type Question = QuestionSource & ({
  type?: "multiple_choice";
  options: string[];
  correct: number;
} | {
  type: "short_answer";
  expected_answer: string;
});

export type QuizAnswer = number | string;
export type QuizFormat = "mixed" | "multiple_choice" | "short_answer";
export type QuestionGrade = { is_correct: boolean; feedback: string };

export type SavedQuiz = {
  id: string;
  title: string;
  source_file_ids: string[];
  questions: Question[];
  answers: QuizAnswer[] | null;
  grading: QuestionGrade[] | null;
  grading_model: string | null;
  score: number | null;
  created_at: string;
  completed_at: string | null;
  elapsed_seconds: number | null;
};

export const maxAnswerLength = 2000;

export class MockQuizLogic {
  static isAnswered(question: Question, answer: QuizAnswer | undefined): boolean {
    if (question.type === "short_answer") {
      return typeof answer === "string" && answer.trim().length > 0 && Array.from(answer.trim()).length <= maxAnswerLength;
    }
    return typeof answer === "number" && Number.isInteger(answer) && answer >= 0 && answer < question.options.length;
  }

  static getQuizFormat(questions: Question[]): QuizFormat {
    const shortAnswers = questions.filter(question => question.type === "short_answer").length;
    return shortAnswers === 0 ? "multiple_choice" : shortAnswers === questions.length ? "short_answer" : "mixed";
  }

  static isAnswerCorrect(question: Question, answer: QuizAnswer | undefined, grade?: QuestionGrade): boolean {
    return question.type === "short_answer" ? grade?.is_correct === true : answer === question.correct;
  }
}
