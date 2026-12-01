-- Run after all migrations; fixtures and results are rolled back.
begin;
do $$
declare
  owner_id uuid := gen_random_uuid();
  other_id uuid := gen_random_uuid();
  note_id uuid := gen_random_uuid();
  small_note_id uuid := gen_random_uuid();
  other_note_id uuid := gen_random_uuid();
  content jsonb := '{"title":"Biology","kind":"notes","summary":"Cells","sections":[],"key_terms":[{"term":"Membrane","definition":"Controls cell transport"},{"term":"Ribosome","definition":"Makes proteins"},{"term":"Nucleus","definition":"Stores genetic material"},{"term":"Chloroplast","definition":"Performs photosynthesis"},{"term":"Mitochondrion","definition":"Produces ATP"},{"term":" membrane ","definition":"Duplicate label"},{"term":"Synonym","definition":"Makes proteins"}]}'::jsonb;
begin
  insert into auth.users(id,email,raw_user_meta_data) values
    (owner_id,owner_id::text || '@example.invalid','{}'), (other_id,other_id::text || '@example.invalid','{}');
  insert into public.profiles(id,display_name) values(owner_id,'Short answer test'),(other_id,'Other test') on conflict(id) do nothing;
  insert into public.files(id,user_id,file_name,storage_path,mime_type,size_bytes) values
    (note_id,owner_id,'cells.pdf',owner_id::text || '/' || note_id::text || '/source.pdf','application/pdf',5),
    (small_note_id,owner_id,'three.pdf',owner_id::text || '/' || small_note_id::text || '/source.pdf','application/pdf',5),
    (other_note_id,other_id,'other.pdf',other_id::text || '/' || other_note_id::text || '/source.pdf','application/pdf',5);
  insert into public.file_extractions(file_id,status,content) values
    (note_id,'ready',content),(other_note_id,'ready',content),
    (small_note_id,'ready',jsonb_set(content,'{key_terms}',jsonb_path_query_array(content,'$.key_terms[0 to 2]')));
  perform set_config('test.sa_owner',owner_id::text,true);
  perform set_config('test.sa_other',other_id::text,true);
  perform set_config('test.sa_note',note_id::text,true);
  perform set_config('test.sa_small_note',small_note_id::text,true);
  perform set_config('test.sa_other_note',other_note_id::text,true);
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub', current_setting('test.sa_owner'), true);
do $$
declare
  saved public.mock_quizzes;
  question jsonb;
  question_count integer;
  format text;
begin
  if has_function_privilege('anon','public.create_mock_quiz(uuid[],integer,text)','EXECUTE')
    or has_function_privilege('anon','public.finalize_mock_quiz(uuid,uuid,jsonb,jsonb,text)','EXECUTE')
    or has_function_privilege('authenticated','public.finalize_mock_quiz(uuid,uuid,jsonb,jsonb,text)','EXECUTE')
    or not has_function_privilege('service_role','public.finalize_mock_quiz(uuid,uuid,jsonb,jsonb,text)','EXECUTE') then
    raise exception 'Grading function privileges are incorrect';
  end if;
  foreach question_count in array array[3,5] loop
    foreach format in array array['mixed','multiple_choice','short_answer'] loop
      saved := public.create_mock_quiz(array[current_setting('test.sa_note')::uuid],question_count,format);
      if jsonb_array_length(saved.questions) <> question_count or saved.grading is not null or saved.grading_model is not null then
        raise exception 'Invalid new quiz state';
      end if;
      if (select count(*) from jsonb_array_elements(saved.questions) q where q->>'type' = 'short_answer') <>
        (case format when 'mixed' then question_count / 2 when 'short_answer' then question_count else 0 end) then
        raise exception 'Incorrect question type mix';
      end if;
      if (select count(distinct q->>'explanation') from jsonb_array_elements(saved.questions) q) <> question_count then
        raise exception 'Repeated key terms';
      end if;
      for question in select value from jsonb_array_elements(saved.questions) loop
        if question->>'source_file_id' <> current_setting('test.sa_note') or question->>'source_name' <> 'cells.pdf' then
          raise exception 'Missing source provenance';
        end if;
        if question->>'type' = 'short_answer' then
          if question ? 'options' or question ? 'correct' or jsonb_typeof(question->'expected_answer') <> 'string'
            or question->>'prompt' not like 'Explain % in your own words.' then
            raise exception 'Invalid short-answer question';
          end if;
        elsif jsonb_array_length(question->'options') <> 4 then
          raise exception 'Invalid multiple-choice options';
        end if;
      end loop;
      if format = 'mixed' and question_count = 5 then perform set_config('test.sa_mixed_quiz',saved.id::text,true); end if;
      if format = 'short_answer' and question_count = 3 then perform set_config('test.sa_short_quiz',saved.id::text,true); end if;
    end loop;
  end loop;
  -- Short-answer-only quizzes do not need a fourth term for distractors.
  saved := public.create_mock_quiz(array[current_setting('test.sa_small_note')::uuid],3,'short_answer');
  if jsonb_array_length(saved.questions) <> 3 then raise exception 'Three-term short-answer quiz failed'; end if;
  perform set_config('test.sa_zero_quiz',saved.id::text,true);
  begin
    perform public.create_mock_quiz(array[current_setting('test.sa_small_note')::uuid],3,'mixed');
    raise exception 'Mixed quiz accepted too few distractors';
  exception when others then if sqlerrm not like 'Select notes with at least 4 distinct%' then raise; end if; end;
  begin
    perform public.create_mock_quiz(array[current_setting('test.sa_note')::uuid],3,'unknown');
    raise exception 'Invalid format accepted';
  exception when others then if sqlerrm <> 'Choose multiple choice, short answer, or mixed questions.' then raise; end if; end;
  begin
    perform public.create_mock_quiz(array[current_setting('test.sa_note')::uuid],3,null);
    raise exception 'Null format accepted';
  exception when others then if sqlerrm <> 'Choose multiple choice, short answer, or mixed questions.' then raise; end if; end;
  begin
    perform public.create_mock_quiz(array[current_setting('test.sa_other_note')::uuid],3,'short_answer');
    raise exception 'Another owner note accepted';
  exception when others then if sqlerrm <> 'Some selected notes are unavailable or have not finished processing.' then raise; end if; end;
  begin
    perform public.submit_mock_quiz(current_setting('test.sa_mixed_quiz')::uuid,'[0,"answer",0,"answer",0]');
    raise exception 'Client bypassed model grading';
  exception when others then if sqlerrm <> 'Short answers must be graded by the grading service.' then raise; end if; end;
  begin
    perform public.finalize_mock_quiz(current_setting('test.sa_short_quiz')::uuid,current_setting('test.sa_owner')::uuid,
      '["answer","answer","answer"]','[]','test-model');
    raise exception 'Client supplied its own grade';
  exception when insufficient_privilege then null; end;
end $$;

reset role;
set local role service_role;
do $$
declare
  saved public.mock_quizzes;
  done public.mock_quizzes;
  answers jsonb;
  grades jsonb;
  bad_answers jsonb;
  bad_grades jsonb;
  bad_model text;
  completed_time timestamptz;
begin
  select * into saved from public.mock_quizzes where id=current_setting('test.sa_short_quiz')::uuid;
  answers := '["  A valid explanation  ","Another explanation","Third explanation"]';
  grades := '[{"is_correct":true,"feedback":"  Correct idea.  "},{"is_correct":true,"feedback":"Correct idea."},{"is_correct":false,"feedback":"Review the reference definition."}]';
  -- Wrong types, blanks, Unicode whitespace, missing and extra responses fail.
  for bad_answers in select value from jsonb_array_elements(
    '[null,{},true,"answer",[],["only one"],[null,"answer","answer"],[0,"answer","answer"],[{},"answer","answer"],[true,"answer","answer"],["","answer","answer"],[" \t\n\r ","answer","answer"],["answer","answer","answer","extra"]]'::jsonb
  ) loop
    begin
      perform public.finalize_mock_quiz(saved.id,saved.user_id,bad_answers,grades,'test-model');
      raise exception 'Malformed answers accepted: %', bad_answers;
    exception when others then
      if sqlerrm not in ('Answer every question before finishing.','Write an answer of 1 to 2000 characters for every short-answer question.') then raise; end if;
    end;
  end loop;
  foreach bad_answers in array array[
    null::jsonb,
    jsonb_build_array(U&'\00A0\FEFF', 'answer', 'answer'),
    jsonb_build_array(repeat('a',2001), 'answer', 'answer'),
    jsonb_build_array(repeat('🧠',2001), 'answer', 'answer')
  ] loop
    begin
      perform public.finalize_mock_quiz(saved.id,saved.user_id,bad_answers,grades,'test-model');
      raise exception 'Invalid answer length accepted';
    exception when others then
      if sqlerrm not in ('Answer every question before finishing.','Write an answer of 1 to 2000 characters for every short-answer question.') then raise; end if;
    end;
  end loop;
  foreach bad_grades in array array[
    null::jsonb, 'null'::jsonb, '{}'::jsonb, '[]'::jsonb,
    jsonb_set(grades,'{0}','null'), jsonb_set(grades,'{0}','{}'),
    jsonb_set(grades,'{0,is_correct}','"true"'), jsonb_set(grades,'{0,is_correct}','1'),
    jsonb_set(grades,'{0,feedback}','null'), jsonb_set(grades,'{0,feedback}','" \n "'),
    jsonb_set(grades,'{0,feedback}',to_jsonb(repeat('a',2001)))
  ] loop
    begin
      perform public.finalize_mock_quiz(saved.id,saved.user_id,answers,bad_grades,'test-model');
      raise exception 'Malformed grade accepted';
    exception when others then if sqlerrm <> 'Invalid quiz grading.' then raise; end if; end;
  end loop;
  foreach bad_model in array array[null, '', E' \t\n ', repeat('m',201)] loop
    begin
      perform public.finalize_mock_quiz(saved.id,saved.user_id,answers,grades,bad_model);
      raise exception 'Missing or invalid model accepted';
    exception when others then if sqlerrm <> 'Invalid quiz grading.' then raise; end if; end;
  end loop;
  begin
    perform public.finalize_mock_quiz(saved.id,current_setting('test.sa_other')::uuid,answers,grades,'test-model');
    raise exception 'Other owner finalized a quiz';
  exception when others then if sqlerrm <> 'Quiz not found.' then raise; end if; end;
  if exists(select 1 from public.mock_quizzes q where q.id=saved.id and
    (q.answers is not null or q.score is not null or q.grading is not null or q.grading_model is not null or q.completed_at is not null)) then
    raise exception 'Invalid grading changed the attempt';
  end if;
  done := public.finalize_mock_quiz(saved.id,saved.user_id,answers,grades,'test-model');
  if done.score <> 2 or done.answers->>0 <> 'A valid explanation' or done.grading->0->>'feedback' <> 'Correct idea.'
    or done.grading_model <> 'test-model' or done.completed_at is null or done.elapsed_seconds < 0 then
    raise exception 'Short-answer grade, normalization or timing failed';
  end if;
  completed_time := done.completed_at;
  done := public.finalize_mock_quiz(saved.id,saved.user_id,null,null,null);
  if done.score <> 2 or done.completed_at <> completed_time or done.grading_model <> 'test-model' then
    raise exception 'Completed short-answer result changed';
  end if;

  select * into saved from public.mock_quizzes where id=current_setting('test.sa_mixed_quiz')::uuid;
  select jsonb_agg(case when q->>'type' = 'short_answer' then to_jsonb('Explanation'::text)
    else to_jsonb(((q->>'correct')::integer + 1) % 4) end order by position)
    into answers from jsonb_array_elements(saved.questions) with ordinality as items(q,position);
  -- Falsely claim every answer is correct: the database must still reject the MC answers.
  select jsonb_agg(jsonb_build_object('is_correct',true,'feedback','Correct idea.') order by position)
    into grades from jsonb_array_elements(saved.questions) with ordinality as items(q,position);
  done := public.finalize_mock_quiz(saved.id,saved.user_id,answers,grades,'test-model');
  if done.score <> 2 or (select count(*) from jsonb_array_elements(done.grading) g where g->>'is_correct' = 'false') <> 3 then
    raise exception 'Multiple-choice decisions were not recomputed';
  end if;

  select * into saved from public.mock_quizzes where id=current_setting('test.sa_zero_quiz')::uuid;
  -- The 2000-character limit counts Unicode characters, not UTF-16 code units.
  answers := jsonb_build_array(repeat('🧠',2000), 'Another answer', 'Third answer');
  grades := '[{"is_correct":false,"feedback":"Review the definition."},{"is_correct":false,"feedback":"Review the definition."},{"is_correct":false,"feedback":"Review the definition."}]';
  done := public.finalize_mock_quiz(saved.id,saved.user_id,answers,grades,'test-model');
  if done.score <> 0 or char_length(done.answers->>0) <> 2000 then raise exception 'Zero score or Unicode length failed'; end if;
end $$;

reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', current_setting('test.sa_owner'), true);
do $$
declare done public.mock_quizzes;
begin
  done := public.submit_mock_quiz(current_setting('test.sa_short_quiz')::uuid,'[]');
  if done.score <> 2 or done.grading is null then raise exception 'Completed result retry failed'; end if;
end $$;
select set_config('request.jwt.claim.sub', current_setting('test.sa_other'), true);
do $$ begin
  if exists(select 1 from public.mock_quizzes where id=current_setting('test.sa_short_quiz')::uuid) then
    raise exception 'Another user can read short-answer grades';
  end if;
end $$;
reset role;
select 'Short-answer generation, validation, service-only grading, normalization, ownership, scoring and retries passed' as result;
rollback;
