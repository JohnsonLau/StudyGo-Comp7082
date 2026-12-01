begin;

-- Existing files keep a null hash and are checked against Storage on upload.
alter table public.files
  add column content_sha256 text check (content_sha256 ~ '^[0-9a-f]{64}$'),
  add constraint files_user_content_sha256_key unique (user_id, content_sha256);

-- The upload function computes the hash from the bytes it saves.
revoke insert, update on public.files from public, anon, authenticated;
grant insert on public.files to service_role;
drop policy "Upload own study materials" on storage.objects;

commit;
