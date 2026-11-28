/**
 * Per-session "editor target" registry.
 *
 * The browser half reports what the user is looking at (file, method, range) so
 * the agent can resolve short replies like «добавь проверку здесь» without the
 * user re-typing the address every time. It is intentionally ephemeral: a
 * process-local map, expiring by itself, never written to disk — a stale target
 * silently redirecting an edit would be worse than no target at all.
 *
 * @module dsh-1c-explorer/host/focus
 */

import { renderFocusSection } from '../shared/bsl-context.js'

/** How long a reported target stays authoritative. */
export const FOCUS_TTL_MS = 60 * 60 * 1000

/**
 * Validate a target reported by the browser.
 * @param {unknown} raw - request payload.
 * @returns {object | null} normalized target, or null when unusable.
 */
export function normalizeTarget(raw) {
  if (raw === null || typeof raw !== 'object') return null
  const value = /** @type {Record<string, unknown>} */ (raw)
  if (typeof value.path !== 'string' || value.path.trim() === '') return null
  const startLine = Number(value.startLine)
  const endLine = Number(value.endLine)
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine) return null
  const directives = Array.isArray(value.directives) ? value.directives.filter((item) => typeof item === 'string') : []
  return {
    path: value.path.trim(),
    root: typeof value.root === 'string' ? value.root : '',
    startLine,
    endLine,
    method: typeof value.method === 'string' && value.method !== '' ? value.method : null,
    directives,
    exported: value.exported === true,
    kind: value.kind === 'method' || value.kind === 'file' ? value.kind : 'selection',
    fingerprint: typeof value.fingerprint === 'string' ? value.fingerprint : '',
  }
}

/**
 * Create the registry.
 * @param {object} [options] - registry options.
 * @param {number} [options.ttlMs] - how long a target stays authoritative.
 * @returns {{ set: Function, get: Function, clear: Function }} the registry.
 */
export function createFocusStore({ ttlMs = FOCUS_TTL_MS } = {}) {
  /** @type {Map<string, { target: object, updatedAt: number }>} */
  const records = new Map()

  return {
    /**
     * Report (or clear) the target for one session.
     * @param {string | null | undefined} sessionId - session the browser is showing.
     * @param {unknown} rawTarget - target payload; null clears it.
     * @returns {object | null} the stored record.
     */
    set(sessionId, rawTarget) {
      if (typeof sessionId !== 'string' || sessionId === '') return null
      if (rawTarget === null || rawTarget === undefined) {
        records.delete(sessionId)
        return null
      }
      const target = normalizeTarget(rawTarget)
      if (target === null) {
        records.delete(sessionId)
        return null
      }
      const record = { target, updatedAt: Date.now() }
      records.set(sessionId, record)
      return { ...target, updatedAt: record.updatedAt }
    },

    /**
     * The live target for one session, or null when absent or expired.
     * @param {string | null | undefined} sessionId - session id.
     */
    get(sessionId) {
      if (typeof sessionId !== 'string' || sessionId === '') return null
      const record = records.get(sessionId)
      if (record === undefined) return null
      if (Date.now() - record.updatedAt > ttlMs) {
        records.delete(sessionId)
        return null
      }
      return record
    },

    /** Drop the target for one session. */
    clear(sessionId) {
      if (typeof sessionId === 'string') records.delete(sessionId)
    },
  }
}

/**
 * Render the system-prompt section for a stored record.
 * @param {{ target: object, updatedAt: number } | null} record - registry record.
 * @param {'strict' | 'soft'} enforcement - enforcement mode in effect.
 * @returns {string} the section text, or '' when there is nothing to say.
 */
export function renderFocus(record, enforcement) {
  if (record === null) return ''
  const updatedAt = new Date(record.updatedAt).toTimeString().slice(0, 8)
  return renderFocusSection(record.target, { enforcement, updatedAt })
}
