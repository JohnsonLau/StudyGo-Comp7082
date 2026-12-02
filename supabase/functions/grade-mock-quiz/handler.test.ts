import assert from 'node:assert/strict';
import { handleRequest } from './handler.ts';

const userId = '11111111-1111-4111-8111-111111111111';
const quizId = '22222222-2222-4222-8222-222222222222';
const quiz = { id: quizId, completed_at: null, questions: [
  { prompt: 'Which term fits?', options: ['Membrane', 'Nucleus'], correct: 0, explanation: 'It controls entry.' },
  { type: 'short_answer', prompt: 'Explain a nucleus.', expected_answer: 'Holds genetic information.', explanation: 'Genetic information.' },
  { type: 'short_answer', prompt: 'Explain a ribosome.', expected_answer: 'Makes proteins.', explanation: 'Protein synthesis.' },
] };
const answers = [0, ' It stores DNA. ', 'It releases oxygen.'];
function request(submitted: unknown = answers) {
  return new Request('http://localhost/grade-mock-quiz', {
    method: 'POST', headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ quiz_id: quizId, answers: submitted, grading: [{ is_correct: true }], score: 3 }),
  });
}
function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

Deno.test('grades only owned unfinished short answers, and finalizes only complete grading', async () => {
  const env = { SUPABASE_URL: 'http://supabase.test', SUPABASE_SERVICE_ROLE_KEY: 'test-key',
    OPENAI_API_KEY: 'test-openai-key', OPENAI_GRADING_MODEL: 'test-model' };
  const prior = Object.keys(env).map(key => [key, Deno.env.get(key)] as const);
  for (const [key, value] of Object.entries(env)) Deno.env.set(key, value);
  const originalFetch = globalThis.fetch;
  let mode = 'success';
  let modelCalls = 0;
  let finalizations = 0;
  globalThis.fetch = (async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname === '/auth/v1/user') {
      return mode === 'unauthorized' ? json({ message: 'Invalid token' }, 401)
        : json({ id: userId, app_metadata: {}, user_metadata: {} });
    }
    if (url.pathname === '/rest/v1/mock_quizzes') {
      assert.equal(url.searchParams.get('user_id'), `eq.${userId}`);
      assert.equal(url.searchParams.get('id'), `eq.${quizId}`);
      return json(mode === 'wrong-owner' ? null : mode === 'completed'
        ? { ...quiz, score: 2, completed_at: '2026-11-30T18:00:00Z' } : quiz);
    }
    if (url.href === 'https://api.openai.com/v1/responses') {
      modelCalls++;
      const body = JSON.parse(init?.body as string);
      assert.equal(body.model, 'test-model');
      assert.equal(body.store, false);
      assert.equal(body.text.format.strict, true);
      assert.deepEqual(JSON.parse(body.input[0].content[0].text).questions, [
        { question_index: 1, prompt: 'Explain a nucleus.', reference_answer: 'Holds genetic information.', student_answer: 'It stores DNA.' },
        { question_index: 2, prompt: 'Explain a ribosome.', reference_answer: 'Makes proteins.', student_answer: 'It releases oxygen.' },
      ]);
      if (mode === 'provider-error') return json({ error: 'busy' }, 429);
      const grades = [
        { question_index: mode === 'invalid-grades' ? 1 : 2, is_correct: false, feedback: 'Ribosomes make proteins.' },
        { question_index: 1, is_correct: true, feedback: 'DNA is genetic information.' },
      ];
      return json({ status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify({ grades }) }] }] });
    }
    if (url.pathname === '/rest/v1/rpc/finalize_mock_quiz') {
      finalizations++;
      const body = JSON.parse(init?.body as string);
      assert.deepEqual(body, {
        p_quiz_id: quizId, p_user_id: userId, p_grading_model: 'test-model',
        p_answers: [0, 'It stores DNA.', 'It releases oxygen.'],
        p_grading: [
          { is_correct: true, feedback: 'It controls entry.' },
          { is_correct: true, feedback: 'DNA is genetic information.' },
          { is_correct: false, feedback: 'Ribosomes make proteins.' },
        ],
      });
      return json({ ...quiz, score: 2, grading: body.p_grading });
    }
    throw new Error(`Unexpected test request: ${url.pathname}`);
  }) as typeof fetch;
  try {
    mode = 'unauthorized';
    assert.equal((await handleRequest(request())).status, 401);
    mode = 'wrong-owner';
    assert.equal((await handleRequest(request())).status, 404);
    mode = 'completed';
    assert.equal((await (await handleRequest(request(null))).json()).quiz.score, 2);
    mode = 'success';
    assert.equal((await handleRequest(request([0, ' \n ', 'Answer']))).status, 400);
    assert.equal((await handleRequest(request([0, 'é'.repeat(2001), 'Answer']))).status, 400);
    assert.equal(modelCalls, 0);
    mode = 'invalid-grades';
    assert.equal((await handleRequest(request())).status, 502);
    mode = 'provider-error';
    assert.equal((await handleRequest(request())).status, 502);
    assert.equal(finalizations, 0);
    mode = 'success';
    const response = await handleRequest(request());
    assert.equal(response.status, 200);
    assert.equal((await response.json()).quiz.score, 2);
    assert.equal(finalizations, 1);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of prior) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  }
});
