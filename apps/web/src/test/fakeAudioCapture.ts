import type { AudioCapture } from "@/lib/audioCapture"

/** In-memory microphone used by UI tests; it never touches getUserMedia. */
export class FakeAudioCapture implements AudioCapture {
  startCalls = 0
  stopCalls = 0
  manualStart = false
  failWith: Error | null = null

  private onFrame: ((frame: ArrayBuffer) => void) | null = null
  private resolveStart: (() => void) | null = null

  start(onFrame: (frame: ArrayBuffer) => void): Promise<void> {
    this.startCalls += 1
    this.onFrame = onFrame

    if (this.manualStart) {
      return new Promise<void>((resolve) => {
        this.resolveStart = resolve
      })
    }
    if (this.failWith !== null) {
      return Promise.reject(this.failWith)
    }
    return Promise.resolve()
  }

  stop(): void {
    this.stopCalls += 1
    this.onFrame = null
  }

  resolve(): void {
    this.resolveStart?.()
    this.resolveStart = null
  }

  emitFrame(frame: ArrayBuffer): void {
    this.onFrame?.(frame)
  }
}
