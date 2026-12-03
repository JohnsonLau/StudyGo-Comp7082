export type AwardUnlockNotice = {
  award_id: string;
  title: string;
  description: string;
};

/**
 * Holds award notices that still need to be shown, one at a time.
 *
 * This lives outside React so notices survive page changes: each page renders
 * its own toast host, which unmounts and remounts on navigation.
 */
export class AwardNoticeQueue {
  private current: AwardUnlockNotice | null = null;
  private waiting: AwardUnlockNotice[] = [];
  private listeners = new Set<() => void>();

  /** The notice that should be on screen right now, if any. */
  getCurrent = (): AwardUnlockNotice | null => this.current;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Shows the notice now if nothing is showing, otherwise queues it. Duplicates are ignored. */
  add(notice: AwardUnlockNotice) {
    const alreadyKnown = this.current?.award_id === notice.award_id
      || this.waiting.some(item => item.award_id === notice.award_id);
    if (alreadyKnown) return;

    if (this.current === null) {
      this.current = notice;
    } else {
      this.waiting.push(notice);
    }
    this.emit();
  }

  /**
   * Moves on to the next notice. Ignored unless `awardId` is the notice on screen,
   * so a stale timer from an unmounted toast cannot skip a notice that was never seen.
   */
  dismiss(awardId: string) {
    if (this.current?.award_id !== awardId) return;
    this.current = this.waiting.shift() ?? null;
    this.emit();
  }

  clear() {
    if (this.current === null && this.waiting.length === 0) return;
    this.current = null;
    this.waiting = [];
    this.emit();
  }

  private emit() {
    this.listeners.forEach(listener => listener());
  }
}

/** Shared queue for the browser session. Only written to from client code. */
export const awardNotices = new AwardNoticeQueue();
