import { awardNotices, type AwardNoticeQueue, type AwardUnlockNotice } from "./award-queue";
import { createSupabaseBrowserClient } from "./supabase/browser";

export type { AwardUnlockNotice } from "./award-queue";

export type AwardRow = {
  award_id: string;
  title: string;
  description: string;
  unit: string;
  target: number;
  sort_order: number;
  current_progress: number;
  unlocked_at: string | null;
};

/** The only part of the Supabase client these functions use; tests pass a fake. */
type RpcClient = {
  rpc: (fn: string) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

/** Loads the signed-in user's awards, syncing their progress first. */
export async function loadAwards(supabase: RpcClient = createSupabaseBrowserClient()): Promise<AwardRow[]> {
  const { data, error } = await supabase.rpc("sync_user_awards");
  if (error) throw new Error(error.message || "Could not load your awards.");
  return (data ?? []) as AwardRow[];
}

/** Checks all awards for the signed-in user and queues a notice for each newly earned one. */
export async function checkEarnedAwards(
  supabase: RpcClient = createSupabaseBrowserClient(),
  queue: Pick<AwardNoticeQueue, "add"> = awardNotices,
): Promise<AwardUnlockNotice[]> {
  const { data, error } = await supabase.rpc("unlock_earned_awards");
  if (error) {
    console.error("Could not check awards:", error.message);
    return [];
  }

  const earned = Array.isArray(data) ? (data as AwardUnlockNotice[]) : [];
  earned.forEach(notice => queue.add(notice));
  return earned;
}
