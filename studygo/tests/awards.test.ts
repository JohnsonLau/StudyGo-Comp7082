import assert from "node:assert/strict";
import { test } from "node:test";
import { AwardNoticeQueue, type AwardUnlockNotice } from "../utils/award-queue.ts";
import { checkEarnedAwards, loadAwards } from "../utils/awards.ts";

type RpcResult = { data: unknown; error: { message: string } | null };

function fakeClient(result: RpcResult) {
  const calls: string[] = [];
  return {
    calls,
    client: {
      rpc(fn: string) {
        calls.push(fn);
        return Promise.resolve(result);
      },
    },
  };
}

function notice(id: string): AwardUnlockNotice {
  return { award_id: id, title: `Title ${id}`, description: `Description ${id}` };
}

test("checkEarnedAwards calls unlock_earned_awards and queues each new award in order", async () => {
  const { client, calls } = fakeClient({ data: [notice("a"), notice("b")], error: null });
  const queue = new AwardNoticeQueue();

  const earned = await checkEarnedAwards(client, queue);

  assert.deepEqual(calls, ["unlock_earned_awards"]);
  assert.deepEqual(earned.map(item => item.award_id), ["a", "b"]);
  assert.equal(queue.getCurrent()?.award_id, "a");
  queue.dismiss("a");
  assert.equal(queue.getCurrent()?.award_id, "b");
});

test("checkEarnedAwards returns nothing, queues nothing, and logs when the RPC fails", async t => {
  const logged = t.mock.method(console, "error", () => {});
  const { client } = fakeClient({ data: null, error: { message: "not signed in" } });
  const queue = new AwardNoticeQueue();

  assert.deepEqual(await checkEarnedAwards(client, queue), []);
  assert.equal(queue.getCurrent(), null);
  assert.equal(logged.mock.callCount(), 1);
});

test("checkEarnedAwards ignores a response that is not a list", async () => {
  const queue = new AwardNoticeQueue();

  for (const data of [null, { award_id: "a" }, "oops"]) {
    const { client } = fakeClient({ data, error: null });
    assert.deepEqual(await checkEarnedAwards(client, queue), []);
  }
  assert.equal(queue.getCurrent(), null);
});

test("loadAwards throws the RPC error message, or a default when it has none", async () => {
  await assert.rejects(
    () => loadAwards(fakeClient({ data: null, error: { message: "permission denied" } }).client),
    { message: "permission denied" },
  );
  await assert.rejects(
    () => loadAwards(fakeClient({ data: null, error: { message: "" } }).client),
    { message: "Could not load your awards." },
  );
});

test("loadAwards syncs through sync_user_awards and treats null data as an empty list", async () => {
  const { client, calls } = fakeClient({ data: null, error: null });

  assert.deepEqual(await loadAwards(client), []);
  assert.deepEqual(calls, ["sync_user_awards"]);
});
