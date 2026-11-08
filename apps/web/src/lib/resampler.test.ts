import { describe, expect, it } from "vitest"

import { resampleToPcm16 } from "./resampler"

function sine(frequency: number, seconds: number, sampleRate: number): Float32Array {
  const samples = new Float32Array(Math.round(sampleRate * seconds))
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = Math.sin((2 * Math.PI * frequency * index) / sampleRate)
  }
  return samples
}

function zeroCrossings(samples: Int16Array): number {
  let crossings = 0
  for (let index = 1; index < samples.length; index += 1) {
    const previous = samples[index - 1] ?? 0
    const current = samples[index] ?? 0
    if ((previous < 0 && current >= 0) || (previous > 0 && current <= 0)) {
      crossings += 1
    }
  }
  return crossings
}

describe("resampleToPcm16", () => {
  it("produces 16 000 samples for one second at 44.1 kHz", () => {
    const output = resampleToPcm16(new Float32Array(44_100), 44_100)

    expect(output).toHaveLength(16_000)
  })

  it("produces 16 000 samples for one second at 48 kHz", () => {
    const output = resampleToPcm16(new Float32Array(48_000), 48_000)

    expect(output).toHaveLength(16_000)
  })

  it("preserves the frequency of a 440 Hz sine wave", () => {
    const output = resampleToPcm16(sine(440, 1, 48_000), 48_000)

    const crossings = zeroCrossings(output)
    expect(crossings).toBeGreaterThanOrEqual(876)
    expect(crossings).toBeLessThanOrEqual(884)
  })

  it("clips samples louder than full scale", () => {
    const output = resampleToPcm16(new Float32Array([2, -2, 0.5, -0.5]), 16_000)

    expect(Array.from(output)).toEqual([32_767, -32_768, 16_384, -16_384])
  })

  it("keeps silence silent", () => {
    const output = resampleToPcm16(new Float32Array(48_000), 48_000)

    expect(output.every((sample) => sample === 0)).toBe(true)
  })
})
