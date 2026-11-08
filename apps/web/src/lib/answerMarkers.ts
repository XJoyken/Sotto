/** Marker used by the answer prompt to flag answers without lecture data. */

export const GENERAL_ANSWER_MARKER = "НЕТ ДАННЫХ ЛЕКЦИИ:"

export type PresentedAnswer = {
  text: string
  isGeneral: boolean
  pendingMarker: boolean
}

/**
 * Hide a partial marker, strip a complete marker and flag general answers.
 * The check is case-insensitive so a model that changes casing still works.
 */
export function presentAnswer(raw: string): PresentedAnswer {
  const leading = raw.trimStart()
  const normalized = leading.toUpperCase()
  const marker = GENERAL_ANSWER_MARKER.toUpperCase()

  if (normalized.startsWith(marker)) {
    return {
      text: leading.slice(GENERAL_ANSWER_MARKER.length).trimStart(),
      isGeneral: true,
      pendingMarker: false,
    }
  }

  if (leading.length > 0 && marker.startsWith(normalized)) {
    return { text: "", isGeneral: false, pendingMarker: true }
  }

  return { text: raw, isGeneral: false, pendingMarker: false }
}
