begin;

insert into public.awards (id, title, description, unit, target, criterion, sort_order)
values
  ('ten-notes', 'Ten Notes', 'Upload 10 files', 'files', 10, 'file-upload', 60),
  ('note-collector', 'Note Collector', 'Upload 25 files', 'files', 25, 'file-upload', 70),
  ('course-founder', 'Course Founder', 'Create your first course', 'courses', 1, 'course-count', 80),
  ('course-collector', 'Course Collector', 'Create 5 courses', 'courses', 5, 'course-count', 90),
  ('organized', 'Organized', 'Assign a course to 5 files', 'files', 5, 'files-in-course', 100),
  ('labeled', 'Labeled', 'Tag 5 files', 'files', 5, 'files-tagged', 110),
  ('quiz-regular', 'Quiz Regular', 'Generate 10 quizzes', 'quizzes', 10, 'quiz-generation', 120),
  ('quiz-veteran', 'Quiz Veteran', 'Generate 25 quizzes', 'quizzes', 25, 'quiz-generation', 130),
  ('quiz-finisher', 'Quiz Finisher', 'Complete 10 quizzes', 'quizzes', 10, 'quiz-dedication', 140),
  ('quiz-scholar', 'Quiz Scholar', 'Complete 25 quizzes', 'quizzes', 25, 'quiz-dedication', 150),
  ('five-star', 'Five Star', 'Score perfect on 5 quizzes', 'perfect scores', 5, 'quiz-perfect', 160),
  ('week-strong', 'Week Strong', 'Log in 7 days in a row', 'days', 7, 'login-streak', 170),
  ('two-week-habit', 'Two-Week Habit', 'Log in 14 days in a row', 'days', 14, 'login-streak', 180),
  ('monthly-habit', 'Monthly Habit', 'Log in 30 days in a row', 'days', 30, 'login-streak', 190)
on conflict (id) do nothing;

-- Checks every award against the caller's current counts, saves newly earned
-- awards, and returns only those so the client can show a notification.
create function public.unlock_earned_awards()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  caller uuid := (select auth.uid());
  login_streak integer := 0;
  file_count integer := 0;
  course_count integer := 0;
  files_in_course integer := 0;
  files_tagged integer := 0;
  quiz_generated integer := 0;
  quiz_completed integer := 0;
  quiz_perfect integer := 0;
  award_row public.awards;
  metric integer;
  inserted_id text;
  newly jsonb := '[]'::jsonb;
begin
  if caller is null then
    raise exception 'Sign in to unlock awards.';
  end if;

  login_streak := public.record_daily_login();

  select count(*)::integer into file_count
  from public.files where files.user_id = caller;

  select count(*)::integer into course_count
  from public.courses where courses.user_id = caller;

  select count(*)::integer into files_in_course
  from public.files where files.user_id = caller and files.course_id is not null;

  select count(*)::integer into files_tagged
  from public.files
  where files.user_id = caller and cardinality(files.tags) > 0;

  select count(*)::integer into quiz_generated
  from public.mock_quizzes where mock_quizzes.user_id = caller;

  select count(*)::integer into quiz_completed
  from public.mock_quizzes
  where mock_quizzes.user_id = caller and mock_quizzes.completed_at is not null;

  select count(*)::integer into quiz_perfect
  from public.mock_quizzes
  where mock_quizzes.user_id = caller
    and mock_quizzes.completed_at is not null
    and mock_quizzes.score is not null
    and mock_quizzes.score = jsonb_array_length(mock_quizzes.questions);

  for award_row in
    select * from public.awards as catalog order by catalog.sort_order, catalog.id
  loop
    metric := case award_row.criterion
      when 'login-streak' then login_streak
      when 'file-upload' then file_count
      when 'course-count' then course_count
      when 'files-in-course' then files_in_course
      when 'files-tagged' then files_tagged
      when 'quiz-generation' then quiz_generated
      when 'quiz-dedication' then quiz_completed
      when 'quiz-perfect' then quiz_perfect
      when 'quiz-mastery' then quiz_perfect
      else 0
    end;

    if metric >= award_row.target then
      insert into public.user_awards as earned (user_id, award_id, progress_at_unlock)
      values (caller, award_row.id, metric)
      on conflict (user_id, award_id) do nothing
      returning earned.award_id into inserted_id;

      if inserted_id is not null then
        newly := newly || jsonb_build_array(jsonb_build_object(
          'award_id', award_row.id,
          'title', award_row.title,
          'description', award_row.description
        ));
        inserted_id := null;
      end if;
    end if;
  end loop;

  return newly;
end;
$$;

create or replace function public.sync_user_awards()
returns table (
  award_id text,
  title text,
  description text,
  unit text,
  target integer,
  sort_order integer,
  current_progress integer,
  unlocked_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  caller uuid := (select auth.uid());
  login_streak integer := 0;
  file_count integer := 0;
  course_count integer := 0;
  files_in_course integer := 0;
  files_tagged integer := 0;
  quiz_generated integer := 0;
  quiz_completed integer := 0;
  quiz_perfect integer := 0;
begin
  if caller is null then
    raise exception 'Sign in to sync your awards.';
  end if;

  perform public.unlock_earned_awards();

  select coalesce(daily_logins.streak, 0) into login_streak
  from public.daily_logins where daily_logins.user_id = caller;

  select count(*)::integer into file_count
  from public.files where files.user_id = caller;

  select count(*)::integer into course_count
  from public.courses where courses.user_id = caller;

  select count(*)::integer into files_in_course
  from public.files where files.user_id = caller and files.course_id is not null;

  select count(*)::integer into files_tagged
  from public.files
  where files.user_id = caller and cardinality(files.tags) > 0;

  select count(*)::integer into quiz_generated
  from public.mock_quizzes where mock_quizzes.user_id = caller;

  select count(*)::integer into quiz_completed
  from public.mock_quizzes
  where mock_quizzes.user_id = caller and mock_quizzes.completed_at is not null;

  select count(*)::integer into quiz_perfect
  from public.mock_quizzes
  where mock_quizzes.user_id = caller
    and mock_quizzes.completed_at is not null
    and mock_quizzes.score is not null
    and mock_quizzes.score = jsonb_array_length(mock_quizzes.questions);

  return query
  select
    catalog.id,
    catalog.title,
    catalog.description,
    catalog.unit,
    catalog.target,
    catalog.sort_order,
    case catalog.criterion
      when 'login-streak' then login_streak
      when 'file-upload' then file_count
      when 'course-count' then course_count
      when 'files-in-course' then files_in_course
      when 'files-tagged' then files_tagged
      when 'quiz-generation' then quiz_generated
      when 'quiz-dedication' then quiz_completed
      when 'quiz-perfect' then quiz_perfect
      when 'quiz-mastery' then quiz_perfect
      else 0
    end,
    earned.unlocked_at
  from public.awards as catalog
  left join public.user_awards as earned
    on earned.award_id = catalog.id and earned.user_id = caller
  order by catalog.sort_order, catalog.id;
end;
$$;

revoke all on function public.unlock_earned_awards() from public, anon;
grant execute on function public.unlock_earned_awards() to authenticated;

revoke all on function public.sync_user_awards() from public, anon;
grant execute on function public.sync_user_awards() to authenticated;

commit;
