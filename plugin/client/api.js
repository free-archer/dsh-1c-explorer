/**
 * Browser-side client for this plugin's own JSON API.
 *
 * Everything privileged goes through the host half; the browser never touches the
 * filesystem. Every helper normalizes failures into an Error with the host's
 * stable `code` prefix, so the UI can show a message instead of a broken panel.
 *
 * @module dsh-1c-explorer/client/api
 */

/** Public mount point of the host API (mirrors `API_PREFIX` on the host half). */
export const API = '/dsh-1c-explorer/api'

/** Build one URL with query parameters, dropping empty values. */
function url(route, params = {}) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue
    query.set(key, String(value))
  }
  const suffix = query.toString() === '' ? '' : `?${query.toString()}`
  return `${API}${route}${suffix}`
}

/**
 * Parse one response into `body`, throwing a coded Error on failure.
 *
 * The host's `code` is carried on the Error as `error.code` as well: a refusal is
 * not only a message to show — the save conflict is a decision the UI has to
 * offer (`FILE_CHANGED` → «Сохранить поверх»).
 */
async function decode(response) {
  const body = await response.json().catch(() => null)
  if (body === null) throw new Error(`HTTP ${response.status}: ответ не JSON`)
  if (body.ok !== true) {
    const error = new Error(`${body.code ?? `HTTP ${response.status}`}: ${body.error ?? 'запрос не удался'}`)
    error.code = body.code ?? null
    error.status = response.status
    error.body = body
    // A refused root carries the allowed list: the caller can resync and retry.
    if (body.code === 'ROOT_UNKNOWN' && Array.isArray(body.roots)) error.roots = body.roots
    throw error
  }
  return body
}

/** GET one route. */
export function apiGet(route, params) {
  return fetch(url(route, params)).then(decode)
}

/** POST JSON to one route. */
export function apiPost(route, body, params) {
  return fetch(url(route, params), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  }).then(decode)
}

/** DELETE one route. */
export function apiDelete(route, params) {
  return fetch(url(route, params), { method: 'DELETE' }).then(decode)
}
