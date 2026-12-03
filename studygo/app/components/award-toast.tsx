"use client";

import Image from "next/image";
import { useEffect, useSyncExternalStore } from "react";
import { checkEarnedAwards } from "../../utils/awards";
import { awardNotices } from "../../utils/award-queue";
import styles from "./award-toast.module.css";

const TOAST_MS = 5200;

export function AwardToastHost() {
  // The queue outlives this component, so notices survive page changes.
  const notice = useSyncExternalStore(awardNotices.subscribe, awardNotices.getCurrent, () => null);
  const noticeId = notice?.award_id;

  useEffect(() => {
    if (!noticeId) return;
    const timer = window.setTimeout(() => awardNotices.dismiss(noticeId), TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [noticeId]);

  useEffect(() => {
    void checkEarnedAwards();
  }, []);

  if (!notice) return null;

  return (
    <div className={styles.toast} role="status" aria-live="polite" key={notice.award_id}>
      <Image
        alt=""
        className={styles.toastArt}
        height={48}
        src="/images/awards/gold.png"
        width={48}
      />
      <div className={styles.toastCopy}>
        <p className={styles.toastLabel}>Award unlocked</p>
        <strong>{notice.title}</strong>
        <span>{notice.description}</span>
      </div>
      <button
        type="button"
        className={styles.toastDismiss}
        aria-label="Dismiss award notification"
        onClick={() => awardNotices.dismiss(notice.award_id)}
      >
        Close
      </button>
    </div>
  );
}
