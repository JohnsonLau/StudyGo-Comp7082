import { awardNotices, type AwardUnlockNotice } from "./award-queue";
import { createSupabaseBrowserClient } from "./supabase/browser";

export type { AwardUnlockNotice } from "./award-queue";

/** Checks all awards for the signed-in user and queues a notice for each newly earned one. */
export async function checkEarnedAwards(): Promise<AwardUnlockNotice[]> {
  const supabase = createSupabaseBrowserClient();
  const { data, error } = await supabase.rpc("unlock_earned_awards");
  if (error) {
    console.error("Could not check awards:", error.message);
    return [];
  }

  const earned = Array.isArray(data) ? (data as AwardUnlockNotice[]) : [];
  earned.forEach(notice => awardNotices.add(notice));
  return earned;
}
