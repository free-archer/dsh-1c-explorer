import assert from 'node:assert/strict'
import test from 'node:test'

import {
  composerActions,
  dropComposerActions,
  putComposerActions,
  subscribeComposer,
} from '../plugin/client/composer-bridge.js'

/**
 * The right-panel tab has no `inputActions` prop of its own: it borrows the
 * composer actions the invisible bridge publishes from `conversation.composer.dock`.
 * These tests pin the registry semantics the tab relies on.
 */

/** Stand-in composer actions; identity matters, so each call makes a new object. */
function actions() {
  return { setDraft: () => {}, submit: () => {} }
}

test('the bridge publishes, replaces and reads composer actions per session', () => {
  const first = actions()
  const second = actions()

  assert.equal(composerActions('session-a'), undefined)
  putComposerActions('session-a', first)
  assert.equal(composerActions('session-a'), first)
  // Another session keeps its own composer.
  assert.equal(composerActions('session-b'), undefined)

  putComposerActions('session-a', second)
  assert.equal(composerActions('session-a'), second)

  // A stale mount must not retract the newer mount's actions.
  dropComposerActions('session-a', first)
  assert.equal(composerActions('session-a'), second)
  dropComposerActions('session-a', second)
  assert.equal(composerActions('session-a'), undefined)
})

test('the bridge notifies subscribers and stops after unsubscribe', () => {
  let calls = 0
  const unsubscribe = subscribeComposer('session-c', () => {
    calls += 1
  })

  putComposerActions('session-c', actions())
  assert.equal(calls, 1)
  dropComposerActions('session-c')
  assert.equal(calls, 2)

  unsubscribe()
  putComposerActions('session-c', actions())
  assert.equal(calls, 2)
})

test('the bridge ignores a missing session', () => {
  const listener = () => {
    throw new Error('listener must not run without a session')
  }
  const unsubscribe = subscribeComposer(undefined, listener)
  putComposerActions(undefined, actions())
  dropComposerActions(undefined)
  assert.equal(composerActions(undefined), undefined)
  unsubscribe()
})
