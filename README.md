# StudyGo

StudyGo is a student study-planning app built with Next.js. The web application
is in `studygo/`; it uses Supabase for authentication, data, and file storage.

## Prerequisites

- Node.js and npm
- A Supabase project
- Supabase CLI (needed to apply database migrations and deploy Edge Functions)
- An OpenAI API key (needed for study-material processing and short-answer quiz
  grading)

## Install and configure

From the repository root, install the app dependencies:

```powershell
cd .\studygo
npm ci
```

Create `studygo/.env.local` and add your Supabase project URL and publishable
key. Find both in your Supabase project's API settings:

```dotenv
NEXT_PUBLIC_SUPABASE_URL=https://your-project-ref.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=your-publishable-key
```

These are browser-visible settings; do not put a service-role key or OpenAI key
in this file. Keep `.env.local` private and out of version control.

### Prepare Supabase

From the repository root, authenticate the Supabase CLI and link the project:

```powershell
supabase login
supabase link --project-ref your-project-ref
supabase db push --linked
```

Set the OpenAI secrets for the Edge Functions. `OPENAI_MODEL` is optional and
defaults to `gpt-4.1-mini`; `OPENAI_GRADING_MODEL` can optionally override the
model used for short-answer grading.

```powershell
supabase secrets set OPENAI_API_KEY=your-openai-api-key OPENAI_MODEL=gpt-4.1-mini --project-ref your-project-ref
```

To override the grader model, set `OPENAI_GRADING_MODEL` as an additional
Supabase secret:

```powershell
supabase secrets set OPENAI_GRADING_MODEL=your-grading-model --project-ref your-project-ref
```

Deploy the functions used by the app:

```powershell
supabase functions deploy upload-study-material
supabase functions deploy process-study-material
supabase functions deploy grade-mock-quiz
```

Supabase supplies the functions' `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`
environment variables. Do not copy the service-role key into the Next.js app.

### Enable Google sign-in

In the Supabase Dashboard:

1. Enable Google under **Authentication → Providers** and enter the Google OAuth
   client credentials.
2. Set the site's URL to `http://localhost:3000` under **Authentication → URL
   Configuration**.
3. Add `http://localhost:3000/auth/callback` to the allowed redirect URLs.

For a deployed site, also set its site URL and add
`https://<your-domain>/auth/callback` to the redirect URL allow list.

## Launch locally

From `studygo/`:

```powershell
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Sign in to access the
student workspace at `/home`, study materials at `/study-materials`, quizzes at
`/mock-quiz`, and completed quiz results at `/quiz-results`.

If Next.js reports that native Turbopack bindings are unavailable, start the
development server with Webpack:

```powershell
npm run dev -- --webpack
```

## Production and checks

From `studygo/`, build and run the production app with:

```powershell
npm run build
npm run start
```

Run the app linter with `npm run lint`. For detailed quiz behavior and database
regression-test commands, see [`studygo/README.md`](studygo/README.md).
