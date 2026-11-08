import type { WakeLockManager } from "@/lib/wakeLock"

/** In-memory wake lock used by UI tests; it never touches navigator.wakeLock. */
export class FakeWakeLock implements WakeLockManager {
  requestCalls = 0
  releaseCalls = 0
  granted = true

  async request(): Promise<boolean> {
    this.requestCalls += 1
    return this.granted
  }

  release(): void {
    this.releaseCalls += 1
  }
}
