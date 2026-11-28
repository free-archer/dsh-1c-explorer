import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

/** Isolate the persisted plugin config before the plugin module is loaded. */
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-1c-home-'))

const { API_PREFIX, apply, inject, name } = await import('../plugin/host/index.js')

/** Minimal cordis context that records what the plugin contributes. */
function fakeContext() {
  const state = { tools: [], toolDisposers: [], contexts: [], routes: [] }
  const ctx = {
    effect: (callback) => callback(),
    get: () => undefined,
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    tools: {
      register: (definition) => {
        state.tools.push(definition)
        const dispose = () => {
          state.toolDisposers.push(definition.name)
          const index = state.tools.indexOf(definition)
          if (index !== -1) state.tools.splice(index, 1)
        }
        return dispose
      },
    },
    systemPrompt: {
      context: (contribution) => {
        state.contexts.push(contribution)
        return () => {}
      },
    },
    webServer: {
      register: (route) => {
        state.routes.push(route)
        return () => {}
      },
    },
  }
  return { ctx, state }
}

test('the plugin declares its identity and hard dependencies', () => {
  assert.equal(name, 'dsh-1c-explorer')
  assert.deepEqual(inject, ['webServer', 'tools', 'systemPrompt'])
  assert.equal(API_PREFIX, '/dsh-1c-explorer/api')
})

test('strict mode registers the guarded writer, soft mode removes it', async () => {
  const { ctx, state } = fakeContext()
  apply(ctx, {})

  assert.deepEqual(state.tools.map((tool) => tool.name).sort(), ['bsl_edit', 'bsl_find', 'bsl_outline', 'bsl_read'])
  assert.equal(state.routes.length, 1)
  assert.equal(state.routes[0].path, API_PREFIX)
  assert.equal(state.routes[0].kind, 'prefix')
  assert.equal(state.contexts.length, 1)
  assert.equal(state.contexts[0].name, '1c-explorer:target')
  assert.equal(state.contexts[0].text({ agent: { session: { id: 'unknown-session' } } }), '')

  // The browser patches the config through the API; the tool list must follow.
  const response = await callRoute(state.routes[0], 'POST', '/dsh-1c-explorer/api/config', { enforcement: 'soft' })
  assert.equal(response.body.config.enforcement, 'soft')
  assert.deepEqual(state.tools.map((tool) => tool.name).sort(), ['bsl_find', 'bsl_outline', 'bsl_read'])

  await callRoute(state.routes[0], 'POST', '/dsh-1c-explorer/api/config', { enforcement: 'strict' })
  assert.deepEqual(state.tools.map((tool) => tool.name).sort(), ['bsl_edit', 'bsl_find', 'bsl_outline', 'bsl_read'])
})

test('the focus route feeds the system-prompt section', async () => {
  const { ctx, state } = fakeContext()
  apply(ctx, {})
  const route = state.routes[0]

  await callRoute(route, 'POST', '/dsh-1c-explorer/api/focus', {
    sessionId: 'session-x',
    target: {
      path: 'CommonModules/Тест/Module.bsl',
      startLine: 4,
      endLine: 11,
      method: 'ПриОткрытии',
      directives: ['&НаКлиенте'],
      kind: 'method',
      fingerprint: 'abcdef0123456789',
    },
  })

  const section = state.contexts[0].text({ agent: { session: { id: 'session-x' } } })
  assert.match(section, /^### Текущая цель 1C-редактора/)
  assert.match(section, /Активный файл: CommonModules\/Тест\/Module\.bsl/)
  assert.match(section, /Активный метод: ПриОткрытии \(&НаКлиенте\), L4–L11/)
  assert.equal(state.contexts[0].text({ agent: { session: { id: 'other' } } }), '')
})

/** Drive a registered route with a fake request/response pair. */
function callRoute(route, method, path, body) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')]
  const request = {
    method,
    url: path,
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
  return new Promise((resolve, reject) => {
    const response = {
      status: 0,
      headers: {},
      payload: '',
      writeHead(status, headers) {
        this.status = status
        this.headers = headers ?? {}
      },
      end(payload) {
        this.payload = payload ?? ''
        try {
          resolve({ status: this.status, body: JSON.parse(this.payload) })
        } catch (error) {
          reject(error)
        }
      },
    }
    Promise.resolve(route.handler(request, response)).catch(reject)
  })
}
