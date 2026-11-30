/**
 * User preferences shared by both halves: the values the settings panel edits and
 * the host validates before writing them to the config file.
 *
 * They live in `shared/` for the same reason the lexer does — the browser must
 * not invent its own bounds while the host enforces a different pair. One
 * definition, two consumers.
 *
 * @module dsh-1c-explorer/shared/ui-prefs
 */

/**
 * Bounds of the code font size, in CSS pixels.
 *
 * The editor is a working surface beside the chat, so the range is what still
 * fits in the narrow right panel (10) up to a comfortable large module (24).
 */
export const CODE_FONT_SIZE = Object.freeze({ min: 10, max: 24, step: 0.5, defaultValue: 12.5 })

/**
 * Validate and snap one code font size to the allowed range and step.
 *
 * @param {unknown} value - a number, or a numeric string from a form field.
 * @returns {number} a size between `min` and `max`, on the `step` grid.
 * @throws {Error} when the value is not a number at all.
 */
export function normalizeCodeFontSize(value) {
  const size = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  if (typeof size !== 'number' || !Number.isFinite(size)) {
    throw new Error(
      `1c-explorer: config.codeFontSize должен быть числом от ${CODE_FONT_SIZE.min} до ${CODE_FONT_SIZE.max}`,
    )
  }
  const bounded = Math.min(CODE_FONT_SIZE.max, Math.max(CODE_FONT_SIZE.min, size))
  return Math.round(bounded / CODE_FONT_SIZE.step) * CODE_FONT_SIZE.step
}
