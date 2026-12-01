-- Requires the upload deduplication migration. All fixtures roll back.
begin;

do $$
declare
  owner_id uuid := gen_random_uuid();
  other_id uuid := gen_random_uuid();
  fingerprint text := repeat('a', 64);
  duplicate_constraint text;
begin
  insert into auth.users (id, email) values
    (owner_id, owner_id::text || '@example.invalid'),
    (other_id, other_id::text || '@example.invalid');

  -- Pre-migration files can share a null hash, and the same hash is valid
  -- for different users. Files with the same name can have different hashes.
  insert into public.files (user_id, file_name, storage_path, mime_type, size_bytes, content_sha256) values
    (owner_id, 'legacy.pdf', owner_id || '/legacy.pdf', 'application/pdf', 5, null),
    (owner_id, 'old-copy.pdf', owner_id || '/old-copy.pdf', 'application/pdf', 5, null),
    (owner_id, 'notes.pdf', owner_id || '/1/source.pdf', 'application/pdf', 5, fingerprint),
    (owner_id, 'notes.pdf', owner_id || '/2/source.pdf', 'application/pdf', 5, repeat('b', 64)),
    (other_id, 'notes.pdf', other_id || '/1/source.pdf', 'application/pdf', 5, fingerprint);

  begin
    insert into public.files (user_id, file_name, storage_path, mime_type, size_bytes, content_sha256) values
      (owner_id, 'renamed.pdf', owner_id || '/3/source.pdf', 'application/pdf', 5, fingerprint);
    raise exception 'A renamed duplicate was accepted';
  exception when unique_violation then
    get stacked diagnostics duplicate_constraint = constraint_name;
    if duplicate_constraint <> 'files_user_content_sha256_key' then raise; end if;
  end;

  delete from public.files where user_id = owner_id and content_sha256 = fingerprint;
  insert into public.files (user_id, file_name, storage_path, mime_type, size_bytes, content_sha256) values
    (owner_id, 'renamed.pdf', owner_id || '/3/source.pdf', 'application/pdf', 5, fingerprint);

  if has_table_privilege('authenticated', 'public.files', 'INSERT')
     or has_table_privilege('authenticated', 'public.files', 'UPDATE')
     or not has_table_privilege('service_role', 'public.files', 'INSERT') then
    raise exception 'File write permissions do not require the trusted upload flow';
  end if;
end $$;

select 'File upload deduplication checks passed' as result;
rollback;
