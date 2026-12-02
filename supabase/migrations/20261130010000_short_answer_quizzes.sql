begin;

alter table public.mock_quizzes add column grading jsonb;
alter table public.mock_quizzes add column grading_model text;
-- Existing multiple-choice results keep their original answers and score.
alter table public.mock_quizzes add constraint mock_quizzes_grading_state check (
  (grading is null and grading_model is null) or
  (completed_at is not null and grading is not null and jsonb_typeof(grading) = 'array'
    and jsonb_array_length(grading) = jsonb_array_length(questions))
);

create function public.create_mock_quiz(p_file_ids uuid[], p_count integer, p_format text)
returns public.mock_quizzes
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  pool jsonb;
  item jsonb;
  choices text[];
  result_questions jsonb := '[]'::jsonb;
  saved public.mock_quizzes;
  quiz_title text;
  ids uuid[];
  minimum_terms integer;
  position integer := 0;
begin
  if caller is null then raise exception 'Sign in to create a quiz.'; end if;
  if p_count is null or p_count not in (3, 5) then raise exception 'Choose 3 or 5 questions.'; end if;
  if p_format is null or p_format not in ('multiple_choice', 'short_answer', 'mixed') then
    raise exception 'Choose multiple choice, short answer, or mixed questions.';
  end if;
  if p_file_ids is null or cardinality(p_file_ids) not between 1 and 50 then
    raise exception 'Select between 1 and 50 notes.';
  end if;
  select array_agg(distinct id) into ids from unnest(p_file_ids) as id;
  if exists (
    select 1 from unnest(ids) as chosen(file_id) where not exists (
      select 1 from public.files f join public.file_extractions e on e.file_id = f.id
      where f.id = chosen.file_id and f.user_id = caller and e.status = 'ready'
    )
  ) then raise exception 'Some selected notes are unavailable or have not finished processing.'; end if;

  -- Keep each definition and term unique, including across selected notes.
  select jsonb_agg(to_jsonb(t)) into pool from (
    select distinct on (lower(definition)) * from (
      select distinct on (lower(btrim(term->>'term')))
        btrim(term->>'term') as term, btrim(term->>'definition') as definition,
        f.id as source_file_id, f.file_name as source_name
      from public.files f join public.file_extractions e on e.file_id = f.id
      cross join lateral jsonb_array_elements(e.content->'key_terms') as term
      where f.id = any(ids) and f.user_id = caller and e.status = 'ready'
        and jsonb_typeof(term->'term') = 'string' and jsonb_typeof(term->'definition') = 'string'
        and btrim(term->>'term') <> '' and btrim(term->>'definition') <> ''
      order by lower(btrim(term->>'term')), f.id
    ) unique_terms order by lower(definition), term
  ) t;
  minimum_terms := case when p_format = 'short_answer' then p_count else greatest(4, p_count) end;
  if pool is null or jsonb_array_length(pool) < minimum_terms then
    raise exception 'Select notes with at least % distinct key terms and definitions. Process more notes or choose fewer questions.', minimum_terms;
  end if;

  for item in select value from jsonb_array_elements(pool) order by random() limit p_count loop
    position := position + 1;
    -- Alternating formats gives a mixed quiz floor(p_count / 2) short answers.
    if p_format = 'short_answer' or (p_format = 'mixed' and position % 2 = 0) then
      result_questions := result_questions || jsonb_build_array(jsonb_build_object(
        'type', 'short_answer',
        'prompt', 'Explain ' || (item->>'term') || ' in your own words.',
        'expected_answer', item->>'definition',
        'explanation', (item->>'term') || ': ' || (item->>'definition'),
        'source_file_id', item->>'source_file_id', 'source_name', item->>'source_name'
      ));
    else
      select array_agg(label order by random()) into choices from (
        (select value->>'term' as label from jsonb_array_elements(pool)
          where value->>'term' <> item->>'term' order by random() limit 3)
        union all select item->>'term'
      ) options;
      result_questions := result_questions || jsonb_build_array(jsonb_build_object(
        'type', 'multiple_choice',
        'prompt', 'Which term matches this definition?' || E'\n' || (item->>'definition'),
        'options', to_jsonb(choices), 'correct', array_position(choices, item->>'term') - 1,
        'explanation', (item->>'term') || ': ' || (item->>'definition'),
        'source_file_id', item->>'source_file_id', 'source_name', item->>'source_name'
      ));
    end if;
  end loop;
  select left(string_agg(f.file_name, ', ' order by f.file_name), 160) into quiz_title
    from public.files f where f.id = any(ids) and f.user_id = caller;
  insert into public.mock_quizzes(user_id, title, source_file_ids, questions)
    values(caller, quiz_title, ids, result_questions) returning * into saved;
  return saved;
end $$;
revoke all on function public.create_mock_quiz(uuid[], integer, text) from public, anon;
grant execute on function public.create_mock_quiz(uuid[], integer, text) to authenticated;

-- Preserve the old API and question format for existing clients.
create or replace function public.create_mock_quiz(p_file_ids uuid[], p_count integer)
returns public.mock_quizzes
language sql security definer set search_path = '' as $$
  select public.create_mock_quiz(p_file_ids, p_count, 'multiple_choice');
$$;
revoke all on function public.create_mock_quiz(uuid[], integer) from public, anon;
grant execute on function public.create_mock_quiz(uuid[], integer) to authenticated;

create or replace function public.submit_mock_quiz(p_quiz_id uuid, p_answers jsonb)
returns public.mock_quizzes
language plpgsql security definer set search_path = '' as $$
declare
  saved public.mock_quizzes;
  correct_count integer;
begin
  if auth.uid() is null then raise exception 'Sign in to submit a quiz.'; end if;
  select * into saved from public.mock_quizzes
    where id = p_quiz_id and user_id = auth.uid() for update;
  if saved.id is null then raise exception 'Quiz not found.'; end if;
  if saved.completed_at is not null then return saved; end if;
  if exists (select 1 from jsonb_array_elements(saved.questions) q where q->>'type' = 'short_answer') then
    raise exception 'Short answers must be graded by the grading service.';
  end if;
  if jsonb_typeof(p_answers) is distinct from 'array' then
    raise exception 'Answer every question before finishing.';
  end if;
  if jsonb_array_length(p_answers) <> jsonb_array_length(saved.questions) then
    raise exception 'Answer every question before finishing.';
  end if;
  if exists (
    select 1 from jsonb_array_elements(saved.questions) with ordinality as q(value, position)
    where not exists (
      select 1 from jsonb_array_elements(q.value->'options') with ordinality as o(value, position)
      where p_answers->(q.position::integer - 1) = to_jsonb(o.position - 1)
    )
  ) then raise exception 'Answer every question before finishing.'; end if;
  select count(*) into correct_count
    from jsonb_array_elements(saved.questions) with ordinality as q(value, position)
    where q.value->'correct' = p_answers->(q.position::integer - 1);
  update public.mock_quizzes
    set answers = p_answers, score = correct_count, completed_at = clock_timestamp()
    where id = saved.id returning * into saved;
  return saved;
end $$;
revoke all on function public.submit_mock_quiz(uuid, jsonb) from public, anon;
grant execute on function public.submit_mock_quiz(uuid, jsonb) to authenticated;

-- The authenticated Edge Function verifies identity and obtains model decisions.
-- Only that service may provide short-answer grades; clients cannot forge them.
create function public.finalize_mock_quiz(
  p_quiz_id uuid, p_user_id uuid, p_answers jsonb, p_grading jsonb, p_grading_model text
)
returns public.mock_quizzes
language plpgsql security definer set search_path = '' as $$
declare
  saved public.mock_quizzes;
  question jsonb;
  answer jsonb;
  grade jsonb;
  answer_text text;
  feedback text;
  is_correct boolean;
  position integer := 0;
  correct_count integer := 0;
  normalized_answers jsonb := '[]'::jsonb;
  normalized_grading jsonb := '[]'::jsonb;
  -- Match JavaScript String.trim() so whitespace-only answers cannot pass the RPC.
  trim_chars constant text := E' \t\n\r\f' || chr(11) || U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
begin
  select * into saved from public.mock_quizzes
    where id = p_quiz_id and user_id = p_user_id for update;
  if saved.id is null then raise exception 'Quiz not found.'; end if;
  -- Concurrent submissions and later retries always return the first saved result.
  if saved.completed_at is not null then return saved; end if;
  if jsonb_typeof(p_answers) is distinct from 'array' then
    raise exception 'Answer every question before finishing.';
  end if;
  if jsonb_array_length(p_answers) <> jsonb_array_length(saved.questions) then
    raise exception 'Answer every question before finishing.';
  end if;
  if jsonb_typeof(p_grading) is distinct from 'array' then
    raise exception 'Invalid quiz grading.';
  end if;
  if jsonb_array_length(p_grading) <> jsonb_array_length(saved.questions) then
    raise exception 'Invalid quiz grading.';
  end if;
  for question in select value from jsonb_array_elements(saved.questions) loop
    answer := p_answers->position;
    grade := p_grading->position;
    if jsonb_typeof(grade) is distinct from 'object'
      or jsonb_typeof(grade->'is_correct') is distinct from 'boolean'
      or jsonb_typeof(grade->'feedback') is distinct from 'string' then
      raise exception 'Invalid quiz grading.';
    end if;
    if question->>'type' = 'short_answer' then
      if jsonb_typeof(answer) is distinct from 'string' then
        raise exception 'Write an answer of 1 to 2000 characters for every short-answer question.';
      end if;
      answer_text := btrim(p_answers->>position, trim_chars);
      if char_length(answer_text) not between 1 and 2000 then
        raise exception 'Write an answer of 1 to 2000 characters for every short-answer question.';
      end if;
      feedback := btrim(grade->>'feedback', trim_chars);
      if char_length(feedback) not between 1 and 2000
        or p_grading_model is null or char_length(btrim(p_grading_model, trim_chars)) not between 1 and 200 then
        raise exception 'Invalid quiz grading.';
      end if;
      answer := to_jsonb(answer_text);
      is_correct := (grade->>'is_correct')::boolean;
    elsif coalesce(question->>'type', 'multiple_choice') = 'multiple_choice' then
      if not exists (
        select 1 from jsonb_array_elements(question->'options') with ordinality as o(value, position)
        where answer = to_jsonb(o.position - 1)
      ) then raise exception 'Answer every question before finishing.'; end if;
      -- Recompute choice grades from the saved snapshot, ignoring supplied decisions.
      is_correct := question->'correct' = answer;
      feedback := coalesce(question->>'explanation', '');
    else
      raise exception 'Unsupported quiz question type.';
    end if;
    normalized_answers := normalized_answers || jsonb_build_array(answer);
    normalized_grading := normalized_grading || jsonb_build_array(jsonb_build_object(
      'is_correct', is_correct, 'feedback', feedback
    ));
    if is_correct then correct_count := correct_count + 1; end if;
    position := position + 1;
  end loop;
  update public.mock_quizzes
    set answers = normalized_answers, grading = normalized_grading,
      grading_model = nullif(btrim(p_grading_model, trim_chars), ''),
      score = correct_count, completed_at = clock_timestamp()
    where id = saved.id returning * into saved;
  return saved;
end $$;
revoke all on function public.finalize_mock_quiz(uuid, uuid, jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function public.finalize_mock_quiz(uuid, uuid, jsonb, jsonb, text) to service_role;

commit;
