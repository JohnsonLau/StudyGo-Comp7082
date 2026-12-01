# StudyGo

StudyGo is a student-focused study planning app built with Next.js.

## Run locally

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) to sign in.
The student workspace is at [http://localhost:3000/home](http://localhost:3000/home).
The study workspace is at [http://localhost:3000/study-materials](http://localhost:3000/study-materials).

## Quizzes from your notes

At `/mock-quiz`, select processed notes individually or filter by course and use
**Select all in view**. Selections can span courses. Create a three- or five-question
quiz with multiple choice, short answers, or both. Multiple-choice questions ask
you to match a definition to its term. Short-answer questions ask you to explain
a term in your own words and return feedback with your score.

Select up to 50 processed notes. Short-answer quizzes need one distinct term and
definition per question. Mixed and multiple-choice quizzes need at least four
distinct terms and definitions, or five for a five-question quiz.

Quizzes and completed results are stored in Supabase. Recent quizzes can be
resumed or reviewed, and `/quiz-results` shows completed results. Unsubmitted
answers stay in browser component state and reset after navigation or refresh.
Question snapshots preserve results when the original notes are changed or deleted.
Practice again creates a fresh quiz from the same source notes; a completed score
cannot be overwritten.

Apply the migrations and deploy the grading function to your Supabase project:

```bash
supabase db push --linked
supabase functions deploy grade-mock-quiz
```

The grading function uses the project's `OPENAI_API_KEY` and `OPENAI_MODEL`.
Set the optional `OPENAI_GRADING_MODEL` Edge Function secret to override the
model for grading. Multiple-choice grading runs in the database.

`20261023010000_mock_quizzes.sql` adds the `mock_quizzes` table, owner-only reads,
and authenticated creation/submission functions. The database checks source-note
ownership and processing status, generates questions, validates answers, and
calculates scores. Browser clients cannot insert or update quiz rows directly.
No service-role key is needed in the app.

`20261104010000_quiz_submission_integrity.sql` tightens completion-state checks,
validates submitted indices against each question's options, and adds the
server-computed `elapsed_seconds` field. `20261130010000_short_answer_quizzes.sql`
adds quiz formats and stores model feedback and the model used for grading.

### Practice-session API for results and review

The UI uses these authenticated Supabase endpoints:

| Operation | RPC and parameters | Behavior |
| --- | --- | --- |
| Start an attempt | `create_mock_quiz({ p_file_ids, p_count, p_format })` | Saves a question snapshot. Formats are `mixed`, `multiple_choice`, and `short_answer`. |
| Finish a multiple-choice attempt | `submit_mock_quiz({ p_quiz_id, p_answers })` | Grades option indices in the database and saves the result. |
| Finish an attempt with short answers | Edge Function `grade-mock-quiz` with `{ quiz_id, answers }` | Grades written answers against the saved references and saves the result and feedback. Returns `{ quiz }`. |

Answers are zero-based option indices or strings in question order. Written
answers are limited to 2,000 characters. The client sends no score or timestamps.
A failed submission leaves the attempt unfinished, and the UI preserves answers
for retry. Once finished,
repeated or concurrent submissions return the original result without replacing
its answers, score, or completion time. Starting again creates a separate attempt.

Victor's results pages can read `mock_quizzes` with the signed-in client and filter
on non-null `completed_at`. Each row includes `id`, `title`, `source_file_ids`,
`questions`, `answers`, `score`, `created_at`, `completed_at`, `elapsed_seconds`,
`grading`, and `grading_model`.
`score` is the number correct; the denominator is `questions.length`. Question
snapshots include the answer reference and source-note identifiers for review.
`grading` stores per-question correctness and feedback for quizzes with short
answers. `elapsed_seconds` is null until completion and measures
wall-clock time since attempt creation, including time away from the page.
Row-level security restricts reads to the owner.

Validation:

```bash
cd studygo
npm run lint
npx tsc --noEmit
npm run build -- --webpack
cd ..
supabase db query --linked --file supabase/tests/mock_quizzes.sql
supabase db query --linked --file supabase/tests/mock_quizzes_short_answer.sql
```

The SQL regression suite uses temporary fixtures inside a rolled-back transaction
and covers generation, duplicate terms, malformed submissions, full/partial/zero
scores, persisted answers and timestamps, elapsed time, repeated submission,
user isolation, and history after source deletion. For a browser check, select notes
across two courses, finish a quiz, refresh, and review it in Quiz results. Verify
unprocessed notes are disabled and an insufficient-term selection produces an error.

When only WASM Next.js bindings are installed, preview with
`npm run dev -- --webpack`; Turbopack requires native bindings.

## Configure Google sign-in

1. Copy `.env.example` to `.env.local` and add your Supabase project URL and
   publishable key.
2. Enable Google under **Authentication → Providers** in your Supabase project
   and configure its Google OAuth client credentials.
3. Add `http://localhost:3000/auth/callback` to the Supabase project's
   **Authentication → URL Configuration → Redirect URLs**.
4. Add the deployed site's callback URL to the same redirect allow list when
   deploying.

The Google OAuth callback exchanges the authorization code for a session and
returns signed-in users to `/home`. The workspace, study-materials, mock-quiz, and quiz-results routes
require a valid Supabase session when Supabase is configured.

## Study material uploads

StudyGo checks the contents of each upload against the signed-in user's library.
Identical files are rejected even when renamed or assigned to a different course.
Deleting a material lets the user upload it again.

Deploy `upload-study-material` and apply the upload deduplication migration in
the same rollout as the updated app. The function uses Supabase's built-in
`SUPABASE_SERVICE_ROLE_KEY`. The migration enables the per-user uniqueness
constraint and routes uploads through the function.

```bash
supabase functions deploy upload-study-material
supabase db push --linked
```
