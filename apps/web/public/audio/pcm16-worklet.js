/**
 * AudioWorklet that buffers the microphone stream into 200 ms PCM16 frames.
 *
 * The browser usually honours `new AudioContext({ sampleRate: 16000 })`, but
 * if it does not, the same linear resampler as `src/lib/resampler.ts` brings
 * each frame down to 16 kHz mono. The processor never writes its output, so
 * the graph produces silence while capturing.
 */
class Pcm16CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.inputSampleRate = sampleRate
    this.targetSampleRate = 16000
    this.frameSamples = 3200
    this.inputBuffer = new Float32Array(this.inputSamplesForFrame())
    this.writeIndex = 0

    this.port.onmessage = (event) => {
      const config = event.data
      if (!config || config.type !== "configure") {
        return
      }
      this.inputSampleRate = config.inputSampleRate
      this.targetSampleRate = config.targetSampleRate
      this.frameSamples = config.frameSamples
      this.inputBuffer = new Float32Array(this.inputSamplesForFrame())
      this.writeIndex = 0
    }
  }

  inputSamplesForFrame() {
    return Math.max(1, Math.round((this.frameSamples * this.inputSampleRate) / this.targetSampleRate))
  }

  process(inputs) {
    const input = inputs[0] && inputs[0][0]
    if (!input || input.length === 0) {
      return true
    }

    let offset = 0
    while (offset < input.length) {
      const remaining = this.inputBuffer.length - this.writeIndex
      const take = Math.min(remaining, input.length - offset)
      this.inputBuffer.set(input.subarray(offset, offset + take), this.writeIndex)
      this.writeIndex += take
      offset += take

      if (this.writeIndex === this.inputBuffer.length) {
        this.emitFrame()
        this.writeIndex = 0
      }
    }
    return true
  }

  emitFrame() {
    const pcm = new Int16Array(this.frameSamples)
    const ratio = this.inputSampleRate / this.targetSampleRate

    for (let index = 0; index < this.frameSamples; index += 1) {
      const position = index * ratio
      const lowerIndex = Math.floor(position)
      const upperIndex = Math.min(lowerIndex + 1, this.inputBuffer.length - 1)
      const lower = this.inputBuffer[lowerIndex]
      const upper = this.inputBuffer[upperIndex]
      const fraction = position - lowerIndex
      pcm[index] = this.clamp(lower + (upper - lower) * fraction)
    }

    this.port.postMessage(pcm.buffer, [pcm.buffer])
  }

  clamp(value) {
    if (value >= 1) {
      return 32767
    }
    if (value <= -1) {
      return -32768
    }
    return value < 0 ? Math.round(value * 32768) : Math.round(value * 32767)
  }
}

registerProcessor("pcm16-capture", Pcm16CaptureProcessor)
