/** Pure PCM16 conversion and linear resampling used by the microphone worklet. */

export const TARGET_SAMPLE_RATE = 16_000

function clampToPcm16(value: number): number {
  if (value >= 1) {
    return 32_767
  }
  if (value <= -1) {
    return -32_768
  }
  return value < 0 ? Math.round(value * 32_768) : Math.round(value * 32_767)
}

export function floatToPcm16(input: Float32Array): Int16Array {
  const output = new Int16Array(input.length)
  for (let index = 0; index < input.length; index += 1) {
    output[index] = clampToPcm16(input[index] ?? 0)
  }
  return output
}

/**
 * Resample Float32 samples from the AudioContext rate to 16 kHz PCM16.
 *
 * Linear interpolation is enough for speech capture and keeps the worklet
 * implementation small. The output length is rounded so one second in is one
 * second out for 44.1 kHz and 48 kHz inputs.
 */
export function resampleToPcm16(
  input: Float32Array,
  inputRate: number,
  targetRate: number = TARGET_SAMPLE_RATE,
): Int16Array {
  if (inputRate <= 0 || targetRate <= 0) {
    throw new Error("Sample rates must be positive")
  }
  if (inputRate === targetRate) {
    return floatToPcm16(input)
  }

  const outputLength = Math.round((input.length * targetRate) / inputRate)
  const output = new Int16Array(outputLength)
  const ratio = inputRate / targetRate

  for (let index = 0; index < outputLength; index += 1) {
    const position = index * ratio
    const lowerIndex = Math.floor(position)
    const upperIndex = Math.min(lowerIndex + 1, input.length - 1)
    const lower = input[lowerIndex] ?? 0
    const upper = input[upperIndex] ?? lower
    const fraction = position - lowerIndex
    output[index] = clampToPcm16(lower + (upper - lower) * fraction)
  }

  return output
}
