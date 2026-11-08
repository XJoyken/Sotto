/** Screen Wake Lock seam: UI code never touches the browser API directly. */

export interface WakeLockManager {
  /** Returns true when the screen lock was acquired or is already held. */
  request(): Promise<boolean>
  release(): void
}

type WakeLockSentinelLike = {
  released: boolean
  release(): Promise<void>
}

type WakeLockApi = {
  request(type: "screen"): Promise<WakeLockSentinelLike>
}

type WakeLockNavigator = Navigator & {
  wakeLock?: WakeLockApi
}

export class BrowserWakeLockManager implements WakeLockManager {
  private sentinel: WakeLockSentinelLike | null = null

  async request(): Promise<boolean> {
    if (this.sentinel !== null && !this.sentinel.released) {
      return true
    }

    const api = (navigator as WakeLockNavigator).wakeLock
    if (api === undefined) {
      return false
    }

    try {
      this.sentinel = await api.request("screen")
      return true
    } catch {
      this.sentinel = null
      return false
    }
  }

  release(): void {
    const sentinel = this.sentinel
    this.sentinel = null
    if (sentinel !== null && !sentinel.released) {
      void sentinel.release().catch(() => undefined)
    }
  }
}
