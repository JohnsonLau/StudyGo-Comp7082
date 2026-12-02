import { createClient, StorageApiError, type SupabaseClient } from 'npm:@supabase/supabase-js@2.117.3';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const mimeTypes: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
};
const maxFileSize = 2 * 1024 * 1024;

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: cors });
}

async function sha256(bytes: ArrayBuffer) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function hasDuplicate(admin: SupabaseClient, userId: string, hash: string, size: number) {
  const { data: match, error } = await admin.from('files').select('id')
    .eq('user_id', userId).eq('content_sha256', hash).maybeSingle();
  if (error) throw error;
  if (match) return true;

  // Compare only same-size legacy uploads, which predate stored hashes.
  const bucket = admin.storage.from('study-materials');
  const pageSize = 100;
  let afterId: string | undefined;
  while (true) {
    const query = admin.from('files').select('id, storage_path')
      .eq('user_id', userId).eq('size_bytes', size).is('content_sha256', null)
      .order('id').limit(pageSize);
    if (afterId) query.gt('id', afterId);
    const { data: legacyFiles, error: legacyError } = await query;
    if (legacyError) throw legacyError;

    for (const legacy of legacyFiles) {
      if (!legacy.storage_path?.startsWith(`${userId}/`)) continue;
      const { data: blob, error: downloadError } = await bucket.download(legacy.storage_path);
      if (downloadError instanceof StorageApiError &&
          (downloadError.code === 'NoSuchKey' || downloadError.statusCode === '404')) continue;
      if (downloadError) throw downloadError;
      if (blob && await sha256(await blob.arrayBuffer()) === hash) return true;
    }
    if (legacyFiles.length < pageSize) return false;
    afterId = legacyFiles[legacyFiles.length - 1].id;
  }
}

export async function handleRequest(request: Request) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);

  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return json({ error: 'Please sign in before uploading files.' }, 401);
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: { user }, error: authError } = await admin.auth.getUser(authorization.slice(7));
  if (authError || !user) return json({ error: 'Please sign in before uploading files.' }, 401);

  const form = await request.formData().catch(() => null);
  const file = form?.get('file');
  if (!(file instanceof File)) return json({ error: 'Select a file to upload.' }, 400);
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (!Object.hasOwn(mimeTypes, extension) || file.size === 0 || file.size > maxFileSize) {
    return json({ error: 'Use a nonempty PDF, DOCX, DOC, JPEG, or PNG file up to 2 MB.' }, 400);
  }

  const duplicate = () => json({ error: 'This file is already in your library.' }, 409);
  const bytes = await file.arrayBuffer();
  const hash = await sha256(bytes);
  try {
    if (await hasDuplicate(admin, user.id, hash, file.size)) return duplicate();
  } catch {
    return json({ error: 'Could not check for duplicate files. Please try again.' }, 502);
  }

  const id = crypto.randomUUID();
  const path = `${user.id}/${id}/source.${extension}`;
  const bucket = admin.storage.from('study-materials');
  const { error: uploadError } = await bucket.upload(path, bytes, { contentType: mimeTypes[extension] });
  if (uploadError) {
    await bucket.remove([path]);
    return json({ error: 'Could not upload this file. Please try again.' }, 502);
  }

  const { data: saved, error: insertError } = await admin.from('files').upsert({
    id, user_id: user.id, file_name: file.name, mime_type: mimeTypes[extension],
    size_bytes: file.size, storage_path: path, kind: 'other', content_sha256: hash,
  }, { onConflict: 'user_id,content_sha256', ignoreDuplicates: true }).select('id').maybeSingle();

  if (insertError) {
    // Check whether the insert committed before a failed response. Only remove
    // the object when the database confirms that this upload never registered.
    const { data: existing, error: lookupError } = await admin.from('files').select('id').eq('id', id).maybeSingle();
    if (existing) return json({ id, path }, 201);
    if (!lookupError) await bucket.remove([path]);
    return json({ error: 'Could not save the file record. Please try again.' }, 502);
  }
  if (!saved) {
    await bucket.remove([path]);
    return duplicate();
  }
  return json({ id, path }, 201);
}
