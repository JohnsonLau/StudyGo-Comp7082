import assert from 'node:assert/strict';
import { handleRequest } from './handler.ts';

const userId = '11111111-1111-4111-8111-111111111111';
const legacyPath = `${userId}/legacy/source.pdf`;

function upload(name: string, contents: string) {
  const body = new FormData();
  body.set('file', new File([contents], name));
  return handleRequest(new Request('http://localhost/upload-study-material', {
    method: 'POST', headers: { Authorization: 'Bearer test-token' }, body,
  }));
}

Deno.test('rejects matching contents, checks legacy files, and removes a concurrent duplicate', async () => {
  Deno.env.set('SUPABASE_URL', 'http://supabase.test');
  Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'test-key');
  const originalFetch = globalThis.fetch;
  const records = new Map<string, { id: string; storage_path: string }>();
  const objects = new Map([[legacyPath, 'legacy']]);
  let storageBarrier: (() => void) | undefined;
  let concurrentUploads = 0;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.pathname === '/auth/v1/user') {
      return Response.json({ id: userId, app_metadata: {}, user_metadata: {} });
    }
    if (url.pathname === '/rest/v1/files') {
      if (request.method === 'POST') {
        const file = await request.json();
        assert.equal(file.user_id, userId);
        assert.match(file.content_sha256, /^[0-9a-f]{64}$/);
        assert.equal(url.searchParams.get('on_conflict'), 'user_id,content_sha256');
        assert.match(request.headers.get('Prefer') ?? '', /resolution=ignore-duplicates/);
        if (records.has(file.content_sha256)) return Response.json([], { status: 201 });
        records.set(file.content_sha256, file);
        return Response.json([{ id: file.id }], { status: 201 });
      }
      assert.equal(url.searchParams.get('user_id'), `eq.${userId}`);
      const filter = url.searchParams.get('content_sha256');
      if (filter === 'is.null') {
        return Response.json(url.searchParams.get('size_bytes') === 'eq.6'
          ? [{ id: 'legacy-id', storage_path: legacyPath }] : []);
      }
      const match = records.get(filter!.slice(3));
      return Response.json(match ? [{ id: match.id }] : []);
    }
    if (url.pathname.startsWith('/storage/v1/object/')) {
      if (request.method === 'DELETE') {
        const { prefixes } = await request.json();
        for (const path of prefixes) objects.delete(path);
        return Response.json([]);
      }
      const path = url.pathname.split('/study-materials/')[1];
      if (request.method === 'GET') return new Response(objects.get(path));
      const bytes = await request.text();
      objects.set(path, bytes);
      if (bytes === 'concurrent') {
        concurrentUploads++;
        if (concurrentUploads === 1) await new Promise<void>(resolve => { storageBarrier = resolve; });
        else storageBarrier?.();
      }
      return Response.json({ Key: path });
    }
    throw new Error(`Unexpected test request: ${request.url}`);
  };

  try {
    const missingAuth = new Request('http://localhost/upload-study-material', { method: 'POST' });
    assert.equal((await handleRequest(missingAuth)).status, 401);
    assert.equal((await upload('notes.pdf', '')).status, 400);
    assert.equal((await upload('renamed-legacy.pdf', 'legacy')).status, 409);
    assert.equal(objects.size, 1);

    const first = await upload('notes.pdf', 'notes v1');
    assert.equal(first.status, 201);
    assert.equal(objects.get((await first.json()).path), 'notes v1');
    const duplicate = await upload('renamed.pdf', 'notes v1');
    assert.equal(duplicate.status, 409);
    assert.equal((await duplicate.json()).error, 'This file is already in your library.');
    assert.equal(objects.size, 2);
    assert.equal((await upload('notes.pdf', 'notes v2')).status, 201);

    const results = await Promise.all([upload('first.pdf', 'concurrent'), upload('second.pdf', 'concurrent')]);
    assert.deepEqual(results.map(response => response.status).sort(), [201, 409]);
    assert.equal(concurrentUploads, 2);
    assert.equal(records.size, 3);
    assert.equal(objects.size, 4);
    for (const file of records.values()) assert.ok(objects.has(file.storage_path));
  } finally {
    globalThis.fetch = originalFetch;
    Deno.env.delete('SUPABASE_URL');
    Deno.env.delete('SUPABASE_SERVICE_ROLE_KEY');
  }
});
