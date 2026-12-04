import assert from "node:assert/strict";
import { test } from "node:test";
import { AwardNoticeQueue, type AwardUnlockNotice } from "../utils/award-queue.ts";

function notice(id: string): AwardUnlockNotice {
  return { award_id: id, title: `Title ${id}`, description: `Description ${id}` };
}

test("the first notice shows immediately and later ones wait their turn", () => {
  const queue = new AwardNoticeQueue();
  queue.add(notice("a"));
  queue.add(notice("b"));
  queue.add(notice("c"));

  assert.equal(queue.getCurrent()?.award_id, "a");
  queue.dismiss("a");
  assert.equal(queue.getCurrent()?.award_id, "b");
  queue.dismiss("b");
  assert.equal(queue.getCurrent()?.award_id, "c");
  queue.dismiss("c");
  assert.equal(queue.getCurrent(), null);
});

test("duplicate notices are ignored while showing or waiting", () => {
  const queue = new AwardNoticeQueue();
  queue.add(notice("a"));
  queue.add(notice("b"));
  queue.add(notice("a"));
  queue.add(notice("b"));

  queue.dismiss("a");
  assert.equal(queue.getCurrent()?.award_id, "b");
  queue.dismiss("b");
  assert.equal(queue.getCurrent(), null);
});

test("dismissing a notice that is not on screen is ignored", () => {
  const queue = new AwardNoticeQueue();
  queue.add(notice("a"));
  queue.add(notice("b"));

  // A stale timer from an unmounted toast must not skip a notice nobody saw.
  queue.dismiss("b");
  assert.equal(queue.getCurrent()?.award_id, "a");
  queue.dismiss("missing");
  assert.equal(queue.getCurrent()?.award_id, "a");
});

test("notices added with no listener are still there for a host that mounts later", () => {
  const queue = new AwardNoticeQueue();
  queue.add(notice("a"));
  queue.add(notice("b"));

  // A new page's toast host subscribes after the notices were added.
  let notified = 0;
  const unsubscribe = queue.subscribe(() => { notified += 1; });
  assert.equal(queue.getCurrent()?.award_id, "a");

  queue.dismiss("a");
  assert.equal(queue.getCurrent()?.award_id, "b");
  assert.equal(notified, 1);
  unsubscribe();
});

test("listeners are told about changes until they unsubscribe", () => {
  const queue = new AwardNoticeQueue();
  let notified = 0;
  const unsubscribe = queue.subscribe(() => { notified += 1; });

  queue.add(notice("a"));
  queue.add(notice("a"));
  assert.equal(notified, 1);
  queue.dismiss("a");
  assert.equal(notified, 2);

  unsubscribe();
  queue.add(notice("b"));
  assert.equal(notified, 2);
});

test("clear removes the showing and waiting notices", () => {
  const queue = new AwardNoticeQueue();
  queue.add(notice("a"));
  queue.add(notice("b"));

  queue.clear();
  assert.equal(queue.getCurrent(), null);

  queue.add(notice("c"));
  assert.equal(queue.getCurrent()?.award_id, "c");
});
