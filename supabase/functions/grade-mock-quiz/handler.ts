import { createClient } from 'npm:@supabase/supabase-js@2.117.3';
import { combineGrades, gradingInstructions, gradingSchema, readGrades, shortAnswerInputs, validateAnswers, validateQuestions, type Grade } from './grading.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
}
export async function handleRequest(request: Request): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return json({ error: 'Sign in to submit a quiz.' }, 401);
  const url = Deno.env.get('SUPABASE_URL');
  const adminKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !adminKey) return json({ error: 'Quiz grading is not configured yet.' }, 503);
  const admin = createClient(url, adminKey, { auth: { persistSession: false, autoRefreshToken: false } });
  try {
    const { data: { user }, error: authError } = await admin.auth.getUser(authorization.slice(7));
    if (authError || !user) return json({ error: 'Sign in to submit a quiz.' }, 401);
    let body;
    try {
      const text = await request.text();
      if (new TextEncoder().encode(text).length > 64 * 1024) return json({ error: 'Quiz submission is too large.' }, 413);
      body = JSON.parse(text);
    } catch { return json({ error: 'Invalid JSON.' }, 400); }
    if (typeof body?.quiz_id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(body.quiz_id)) {
      return json({ error: 'A valid quiz_id is required.' }, 400);
    }
    const { data: quiz, error: quizError } = await admin.from('mock_quizzes').select('*')
      .eq('id', body.quiz_id).eq('user_id', user.id).maybeSingle();
    if (quizError) return json({ error: 'Could not load your quiz.' }, 500);
    if (!quiz) return json({ error: 'Quiz not found.' }, 404);
    if (quiz.completed_at) return json({ quiz });
    let questions;
    try { questions = validateQuestions(quiz.questions); }
    catch { return json({ error: 'This quiz has invalid questions. Please create a new quiz.' }, 500); }
    let answers;
    try { answers = validateAnswers(questions, body.answers); }
    catch (error) { return json({ error: (error as Error).message }, 400); }
    const inputs = shortAnswerInputs(questions, answers);
    let gradingModel: string | null = null;
    let shortGrades = new Map<number, Grade>();
    if (inputs.length) {
      const apiKey = Deno.env.get('OPENAI_API_KEY');
      if (!apiKey) return json({ error: 'Short-answer grading is not configured yet.' }, 503);
      gradingModel = Deno.env.get('OPENAI_GRADING_MODEL')?.trim() || Deno.env.get('OPENAI_MODEL')?.trim() || 'gpt-4.1-mini';
      const response = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST', headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(90_000),
        body: JSON.stringify({
          model: gradingModel, store: false, max_output_tokens: 6000,
          instructions: gradingInstructions,
          input: [{ role: 'user', content: [{ type: 'input_text', text: JSON.stringify({ questions: inputs }) }] }],
          text: { format: { type: 'json_schema', name: 'short_answer_grades', strict: true, schema: gradingSchema } },
        }),
      });
      if (!response.ok) return json({ error: response.status === 429
        ? 'Quiz grading is busy. Please retry later.' : 'The AI service could not grade your answers. Please retry.' }, 502);
      try { shortGrades = readGrades(await response.json(), inputs.map(input => input.question_index)); }
      catch { return json({ error: 'The grading service returned an invalid result. Please retry.' }, 502); }
    }
    const grading = combineGrades(questions, answers, shortGrades);
    // Only the service role can finalize. The database rechecks ownership and
    // answers, computes the score, and locks the row so the first result wins.
    const { data: saved, error: saveError } = await admin.rpc('finalize_mock_quiz', {
      p_quiz_id: quiz.id, p_user_id: user.id, p_answers: answers,
      p_grading: grading, p_grading_model: gradingModel,
    });
    if (saveError || !saved) return json({ error: 'Could not save your result. Please retry.' }, 500);
    return json({ quiz: saved });
  } catch {
    return json({ error: 'Quiz grading did not finish. Please retry.' }, 502);
  }
}
