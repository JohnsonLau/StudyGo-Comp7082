export type QuizInsightRow = {
  id: string;
  title: string;
  source_file_ids: string[];
  questions: unknown;
  answers: unknown;
  grading: unknown;
  score: number | null;
  created_at: string;
  completed_at: string;
};

export type QuizQuestion = { explanation: string } & (
  { type: "short_answer" } | { type?: "multiple_choice"; correct: number }
);

export type FileCourseRow = {
  id: string;
  courses: { name: string } | null;
};

export type QuizResult = {
  quiz: QuizInsightRow;
  answers: number[];
  missedExplanations: string[];
  correctExplanations: string[];
  courseNames: string[];
  percentage: number;
};

export class InsightsLogic {
  static isQuizQuestion(value: unknown): value is QuizQuestion {
    if (typeof value !== "object" || value === null) {
      return false;
    }

    const question = value as Record<string, unknown>;
    return typeof question.explanation === "string" && (
      question.type === "short_answer" ||
      ((question.type === undefined || question.type === "multiple_choice") && Number.isInteger(question.correct))
    );
  }

  /**
   * Whether one answer was correct. Short answers use the grader's verdict;
   * multiple choice compares the chosen index. Returns null when the data is unusable.
   */
  static readCorrectness(question: QuizQuestion, answer: unknown, grade: unknown): boolean | null {
    if (question.type === "short_answer") {
      if (typeof answer !== "string" || !answer.trim() || typeof grade !== "object" || grade === null) return null;
      const { is_correct } = grade as Record<string, unknown>;
      return typeof is_correct === "boolean" ? is_correct : null;
    }
    return typeof answer === "number" && Number.isInteger(answer) && answer >= 0 ? answer === question.correct : null;
  }

  /** Midnight (UTC) at the start of the given moment's day. */
  static startOfUtcDay(now: Date = new Date()): Date {
    const dayStart = new Date(now);
    dayStart.setUTCHours(0, 0, 0, 0);
    return dayStart;
  }

  /** Unique string file ids across all rows, ignoring malformed entries. */
  static uniqueSourceFileIds(rows: readonly { source_file_ids: unknown }[]): string[] {
    return [...new Set(rows.flatMap((row) =>
      Array.isArray(row.source_file_ids)
        ? row.source_file_ids.filter((id): id is string => typeof id === "string")
        : [],
    ))];
  }

  /** Maps file id to course name for files that belong to a named course. */
  static buildCourseNamesByFile(files: readonly FileCourseRow[]): Map<string, string> {
    const courseNamesByFile = new Map<string, string>();
    for (const file of files) {
      if (file.courses?.name) {
        courseNamesByFile.set(file.id, file.courses.name);
      }
    }
    return courseNamesByFile;
  }

  /** Returns null when the saved quiz data is inconsistent and should be skipped. */
  static buildQuizResult(
    quiz: QuizInsightRow,
    courseNamesByFile: ReadonlyMap<string, string>,
  ): QuizResult | null {
    const answers: unknown[] = Array.isArray(quiz.answers) ? quiz.answers : [];
    const grades: unknown[] = Array.isArray(quiz.grading) ? quiz.grading : [];
    const questions = Array.isArray(quiz.questions) && quiz.questions.every(InsightsLogic.isQuizQuestion)
      ? quiz.questions
      : [];

    if (
      quiz.score === null ||
      !Number.isInteger(quiz.score) ||
      quiz.score < 0 ||
      answers.length === 0 ||
      questions.length !== answers.length ||
      quiz.score > answers.length
    ) {
      return null;
    }

    const missedExplanations: string[] = [];
    const correctExplanations: string[] = [];
    for (const [index, question] of questions.entries()) {
      const correct = InsightsLogic.readCorrectness(question, answers[index], grades[index]);
      if (correct === null) return null;
      if (correct) correctExplanations.push(question.explanation);
      else missedExplanations.push(question.explanation);
    }

    const sourceFileIds: unknown[] = Array.isArray(quiz.source_file_ids) ? quiz.source_file_ids : [];
    const courseNames = [...new Set(
      sourceFileIds
        .map((fileId) => typeof fileId === "string" ? courseNamesByFile.get(fileId) : undefined)
        .filter((name): name is string => Boolean(name)),
    )];

    return {
      quiz,
      answers: answers as number[],
      missedExplanations,
      correctExplanations,
      courseNames,
      percentage: Math.round((quiz.score / answers.length) * 100),
    };
  }

  /** Valid quiz results, lowest percentage first. */
  static buildQuizResults(
    quizzes: readonly QuizInsightRow[],
    courseNamesByFile: ReadonlyMap<string, string>,
  ): QuizResult[] {
    return quizzes.flatMap((quiz) => {
      const result = InsightsLogic.buildQuizResult(quiz, courseNamesByFile);
      return result ? [result] : [];
    }).sort((a, b) => a.percentage - b.percentage);
  }

  static pickImprovementResults(results: readonly QuizResult[]): QuizResult[] {
    return results.slice(0, 3);
  }

  static pickStrengths(results: readonly QuizResult[]): string[] {
    return [...new Set(results.flatMap((result) => result.correctExplanations))].slice(0, 4);
  }

  static summaryTitle(lowestResult: QuizResult | undefined): string {
    return lowestResult
      ? lowestResult.courseNames.length > 0
        ? `Next step: focus on ${lowestResult.courseNames.join(", ")}`
        : `Next step: revisit ${lowestResult.quiz.title}`
      : "Take a mock quiz to find your next focus.";
  }

  static summarySuggestion(lowestResult: QuizResult | undefined): string {
    return lowestResult
      ? lowestResult.missedExplanations.length > 0
        ? `Review ${lowestResult.missedExplanations.join(" ")} Then try another quiz to check your understanding.`
        : `Your lowest-scoring recent quiz was ${lowestResult.quiz.title}, and you answered every question correctly. Try a new quiz to keep building on that progress.`
      : "Choose a course and complete a quiz. Your results will help identify which concepts to review next.";
  }

  static materialsLabel(count: number): string {
    return count === 1 ? "material" : "materials";
  }

  static courseLabel(courseNames: readonly string[]): string {
    return courseNames.length > 0 ? courseNames.join(", ") : "Unassigned course";
  }

  static focusSuggestion(missedExplanations: readonly string[]): string {
    return missedExplanations.length > 0
      ? `Review these concepts: ${missedExplanations.join(" ")}`
      : "You answered every question correctly. Try another quiz from this course to keep reinforcing what you know.";
  }

  static missedConceptsDescription(missedExplanations: readonly string[]): string {
    return missedExplanations.length > 0
      ? `Focus on the ${missedExplanations.length} concept${missedExplanations.length === 1 ? "" : "s"} you missed.`
      : "Strong result on this quiz.";
  }
}
