/** Microphone capture seam: UI code never touches getUserMedia directly. */

export interface AudioCapture {
  start(onFrame: (frame: ArrayBuffer) => void): Promise<void>
  stop(): void
}

export const CAPTURE_FRAME_MS = 200
export const CAPTURE_FRAME_SAMPLES = (16_000 * CAPTURE_FRAME_MS) / 1000
const WORKLET_URL = "/audio/pcm16-worklet.js"

type WorkletConfig = {
  type: "configure"
  inputSampleRate: number
  targetSampleRate: number
  frameSamples: number
}

export class MicrophoneAudioCapture implements AudioCapture {
  private context: AudioContext | null = null
  private stream: MediaStream | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private node: AudioWorkletNode | null = null

  async start(onFrame: (frame: ArrayBuffer) => void): Promise<void> {
    if (this.context !== null) {
      throw new Error("Audio capture is already running")
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    })

    let context: AudioContext | null = null
    let source: MediaStreamAudioSourceNode | null = null
    let node: AudioWorkletNode | null = null
    try {
      context = new AudioContext({ sampleRate: 16_000 })
      await context.audioWorklet.addModule(WORKLET_URL)

      source = context.createMediaStreamSource(stream)
      node = new AudioWorkletNode(context, "pcm16-capture", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      })
      node.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
        onFrame(event.data)
      }
      const config: WorkletConfig = {
        type: "configure",
        inputSampleRate: context.sampleRate,
        targetSampleRate: 16_000,
        frameSamples: CAPTURE_FRAME_SAMPLES,
      }
      node.port.postMessage(config)

      source.connect(node)
      node.connect(context.destination)
      if (context.state === "suspended") {
        await context.resume()
      }
    } catch (error) {
      node?.port.close()
      node?.disconnect()
      source?.disconnect()
      for (const track of stream.getTracks()) {
        track.stop()
      }
      if (context !== null) {
        await context.close().catch(() => undefined)
      }
      throw error
    }

    this.context = context
    this.stream = stream
    this.source = source
    this.node = node
  }

  stop(): void {
    this.node?.port.close()
    this.node?.disconnect()
    this.source?.disconnect()
    for (const track of this.stream?.getTracks() ?? []) {
      track.stop()
    }
    if (this.context !== null) {
      void this.context.close().catch(() => undefined)
    }
    this.node = null
    this.source = null
    this.stream = null
    this.context = null
  }
}
