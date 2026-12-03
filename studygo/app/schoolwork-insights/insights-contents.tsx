import { Suspense } from "react";
import Link from "next/link";
import { WorkspaceIcon } from "../components/workspace-icon";
import "./insights.css";
import { createSupabaseServerClient } from "../../utils/supabase/server";
import { getSupabaseConfig } from "../../utils/supabase/env";
import {
    InsightsLogic,
    type FileCourseRow,
    type QuizInsightRow,
} from "../../utils/insights";

async function QuizInsights() {
    if (!getSupabaseConfig()) {
        return <p>Quiz insights are unavailable</p>;
    }

    const supabase = await createSupabaseServerClient();
    const { data: auth, error: authError } = await supabase.auth.getUser();

    if (authError) {
        console.error("Could not verify the signed-in user:", authError.message);
        return <p role="alert">Could not load quiz insights right now.</p>;
    }

    if (!auth.user) {
        return <p>Sign in to view quiz insights.</p>;
    }

    const utcDayStart = InsightsLogic.startOfUtcDay();
    const [quizResult, todayResult] = await Promise.all([
        supabase
            .from("mock_quizzes")
            .select("id, title, source_file_ids, questions, answers, grading, score, created_at, completed_at")
            .eq("user_id", auth.user.id)
            .not("completed_at", "is", null)
            .not("score", "is", null)
            .not("answers", "is", null)
            .order("created_at", { ascending: false })
            .limit(30)
            .returns<QuizInsightRow[]>(),
        supabase
            .from("mock_quizzes")
            .select("source_file_ids")
            .eq("user_id", auth.user.id)
            .gte("completed_at", utcDayStart.toISOString())
            .returns<{ source_file_ids: string[] }[]>(),
    ]);

    if (quizResult.error || todayResult.error) {
        console.error(
            "Could not load quiz insights:",
            quizResult.error?.message ?? todayResult.error?.message,
        );
        return <p role="alert">Could not load quiz insights right now.</p>;
    }
    const quizzes = quizResult.data;

    const sourceFileIds = InsightsLogic.uniqueSourceFileIds(quizzes);
    const materialsReviewedToday = InsightsLogic.uniqueSourceFileIds(todayResult.data).length;
    let courseNamesByFile = new Map<string, string>();

    if (sourceFileIds.length > 0) {
        const { data: files, error: filesError } = await supabase
            .from("files")
            .select("id, courses(name)")
            .eq("user_id", auth.user.id)
            .in("id", sourceFileIds)
            .returns<FileCourseRow[]>();

        if (filesError) {
            console.error("Could not load quiz source courses:", filesError.message);
            return <p role="alert">Could not load course-specific suggestions right now.</p>;
        }

        courseNamesByFile = InsightsLogic.buildCourseNamesByFile(files);
    }

    const results = InsightsLogic.buildQuizResults(quizzes, courseNamesByFile);
    const improvementResults = InsightsLogic.pickImprovementResults(results);
    const strengths = InsightsLogic.pickStrengths(results);
    const lowestResult = results[0];
    const summaryTitle = InsightsLogic.summaryTitle(lowestResult);
    const summarySuggestion = InsightsLogic.summarySuggestion(lowestResult);

    return (
        <>
            <section className="insights-summary" aria-label="Overall feedback">
                <span className="summary-icon" aria-hidden="true">
                    <WorkspaceIcon name="insights" />
                </span>
                <div className="summary-copy">
                    <h2>{summaryTitle}</h2>
                    <p>{summarySuggestion}</p>
                </div>
                <div className="summary-meta">
                    <strong>
                        {materialsReviewedToday} {InsightsLogic.materialsLabel(materialsReviewedToday)} reviewed today
                    </strong>
                    <span>Based on quizzes completed today</span>
                </div>
            </section>

            <section className="improvement-section" aria-labelledby="areas-title">
                <div className="section-heading">
                    <h2 id="areas-title">Your improvement areas</h2>
                    <span>Start with one small action</span>
                </div>
                {improvementResults.length === 0 ? (
                    <p>Complete a mock quiz to see course-specific improvement suggestions.</p>
                ) : (
                    <div className="improvement-grid">
                        {improvementResults.map(({ quiz, answers, missedExplanations, courseNames, percentage }) => {
                            const focusSuggestion = InsightsLogic.focusSuggestion(missedExplanations);

                            return (
                                <article className="improvement-card" key={quiz.id}>
                                    <div className="card-meta">
                                        <span>{InsightsLogic.courseLabel(courseNames)}</span>
                                    </div>
                                    <div className="improvement-score">
                                        <strong>{percentage}%</strong>
                                        <span>{quiz.score}/{answers.length} correct</span>
                                    </div>
                                    <h3>{quiz.title}</h3>
                                    <p className="card-description">
                                        {InsightsLogic.missedConceptsDescription(missedExplanations)}
                                    </p>
                                    <div className="try-this">
                                        <span>What to focus on</span>
                                        <p>{focusSuggestion}</p>
                                    </div>
                                </article>
                            );
                        })}
                    </div>
                )}
            </section>

            <div className="insights-bottom-grid">
                <section className="strengths-card" aria-labelledby="strengths-title">
                    <h2 id="strengths-title">Keep doing what’s working</h2>
                    {strengths.length > 0 ? (
                        <>
                            <ul>
                                {strengths.map((strength) => (
                                    <li key={strength}><span aria-hidden="true">✓</span>{strength}</li>
                                ))}
                            </ul>
                            <p>
                                You answered these concepts correctly. Keep building on
                                what you already understand.
                            </p>
                        </>
                    ) : (
                        <p>
                            Complete a quiz to see which concepts you already know well
                            and keep building on those strengths.
                        </p>
                    )}
                </section>

                <section className="next-step-card" aria-labelledby="next-step-title">
                    <h2 id="next-step-title">Ready to take the next step?</h2>
                    <p>
                        Revise one piece of coursework, then upload it for fresh
                        feedback.
                    </p>
                    <Link className="materials-button" href="/study-materials">
                        Open study materials
                    </Link>
                </section>
            </div>
        </>
    );
}

export function AddCourseWorkButton() {
    return (
        <Link className="add-button" href="/study-materials">
            <WorkspaceIcon name="plus" />
            Add coursework
        </Link>
    );
}

export default function InsightsContents() {
    return (
        <div className="workspace-content insights-content">
            <section className="insights-heading" aria-labelledby="insights-title">
                <div>
                    <h1 id="insights-title">Know What To Work On Next.</h1>
                    <p>
                        Broader feedback across your notes and coursework — beyond a
                        single quiz.
                    </p>
                </div>
                <AddCourseWorkButton />
            </section>

            <Suspense fallback={<p>Loading your quiz insights...</p>}>
                <QuizInsights />
            </Suspense>

            <p className="insights-disclaimer">
                AI-generated guidance, not a grade. Use it alongside your teacher’s
                feedback.
            </p>
        </div>
    );
}
