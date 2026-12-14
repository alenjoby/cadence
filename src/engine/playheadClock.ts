type PlayheadListener = (sec: number) => void;

class PlayheadClock {
  private currentSec = 0;
  private listeners = new Set<PlayheadListener>();

  public getTime(): number {
    return this.currentSec;
  }

  public setTime(sec: number, notifyListeners = true): void {
    const clamped = Math.max(0, Number.isFinite(sec) ? sec : 0);
    if (Math.abs(clamped - this.currentSec) < 0.0001 && !notifyListeners) {
      return;
    }
    this.currentSec = clamped;
    if (notifyListeners) {
      for (const fn of this.listeners) {
        fn(clamped);
      }
    }
  }

  public subscribe(listener: PlayheadListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

export const playheadClock = new PlayheadClock();
