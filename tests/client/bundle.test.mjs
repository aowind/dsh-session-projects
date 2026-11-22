/**
 * Browser-half contract tests: load the hand-written bundle through a stub
 * ModuleLoader + stub require, then prove the three registrations, the inject
 * roster, the four-endpoint network surface and the locale parity.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import test from 'node:test'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const SOURCE = readFileSync(join(ROOT, 'client.js'), 'utf8')
const NAMESPACE = 'session-projects'

const CONTRACT_ENDPOINTS = ['/state', '/plan', '/relocate', '/undo']
const REQUIRED_SERVICES = ['slots', 'locale', 'sessions', 'workspaces', 'remote', 'remote.directoryPicker']
const SLOT_NAMES = ['sidebar.workspaces.session.menu.item', 'shell.overlay', 'sidebar.footer.action']

/** Minimal React surface: the bundle only builds elements inside components, which these tests never render. */
const reactStub = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  Fragment: Symbol.for('react.fragment'),
  useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
  useEffect: () => {},
  useRef: (value) => ({ current: value }),
  useMemo: (compute) => compute(),
}

/** Run the bundle source in an isolated realm and return its module object. */
function loadBundle({ fetch, sandbox } = {}) {
  const loads = []
  const realm = {
    console,
    module: { exports: {} },
    window: { __ModuleLoader__: { load: (spec) => { loads.push(spec) } } },
    ...(sandbox || {}),
  }
  if (fetch) realm.fetch = fetch
  vm.createContext(realm)
  vm.runInNewContext(SOURCE, realm)
  assert.equal(loads.length, 1, 'the bundle calls __ModuleLoader__.load exactly once')
  const spec = loads[0]
  const required = []
  const requireStub = (id) => {
    required.push(id)
    if (id === 'react') return reactStub
    throw new Error('unexpected require(): ' + id)
  }
  const bundle = spec.factory(requireStub)
  assert.equal(spec.id, 'dsh-session-projects')
  return { spec, bundle, required, realm }
}

/**
 * Fake client root context that records every slot registration.
 * @param {object} [options]
 * @param {boolean} [options.services] provide fake Host services; false makes get() throw.
 * @param {boolean} [options.withLocale] whether ctx.locale exists at all.
 */
function createRecordingCtx({ services = true, withLocale = true } = {}) {
  const registrations = []
  const injections = []
  const localeRegistrations = []
  const effects = []
  const getLog = []
  const ctx = {
    effect(run, label) {
      effects.push(label)
      const dispose = run()
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    get(name) {
      getLog.push(name)
      if (!services) throw new Error('service unavailable: ' + name)
      if (name === 'locale') return ctx.locale
      if (name === 'sessions') return { list: { getSnapshot: () => ({ ids: [], byId: {} }), subscribe: () => () => {} } }
      if (name === 'workspaces') {
        return { list: { getSnapshot: () => ({ items: [{ workspaceId: 'w-1', path: '/repo/one', title: 'One' }] }), subscribe: () => () => {} } }
      }
      if (name === 'remote.directoryPicker') return { pick: async () => ({ ok: true, value: '/repo/new' }) }
      if (name === 'remote') return { directoryPicker: { pick: async () => ({ ok: true, value: '/repo/new' }) } }
      throw new Error('service unavailable: ' + name)
    },
    slots: {
      inject(name, factory) {
        injections.push(name)
        const dispose = factory()
        return typeof dispose === 'function' ? dispose : () => {}
      },
      register(options, component) {
        registrations.push({ ...options, component })
        return () => {}
      },
    },
  }
  if (withLocale) {
    ctx.locale = {
      register(namespace, dicts) {
        localeRegistrations.push({ namespace, dicts })
        return () => {}
      },
      bind(namespace) {
        return (key) => key
      },
    }
  }
  return { ctx, registrations, injections, localeRegistrations, effects, getLog }
}

const byName = (registrations, name) => registrations.find((entry) => entry.name === name)

/** Extract {placeholder} names in order, so zh and en templates stay interchangeable. */
function placeholders(template) {
  return [...String(template).matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()
}

test('registers the three contracted contributions', () => {
  const { bundle, required } = loadBundle()
  const recorder = createRecordingCtx()
  assert.doesNotThrow(() => bundle.apply(recorder.ctx))

  assert.deepEqual(recorder.injections.slice().sort(), SLOT_NAMES.slice().sort())
  assert.equal(recorder.registrations.length, 3)
  assert.deepEqual(recorder.registrations.map((entry) => entry.name).sort(), SLOT_NAMES.slice().sort())

  const menu = byName(recorder.registrations, 'sidebar.workspaces.session.menu.item')
  assert.equal(menu.id, 'session-projects:move')
  assert.equal(menu.order, 600)
  assert.equal(menu.locale, NAMESPACE)
  assert.equal(typeof menu.component, 'function')

  const overlay = byName(recorder.registrations, 'shell.overlay')
  assert.equal(overlay.id, 'session-projects:surfaces')
  assert.equal(overlay.locale, NAMESPACE)
  assert.equal(typeof overlay.component, 'function')

  const tidy = byName(recorder.registrations, 'sidebar.footer.action')
  assert.equal(tidy.id, 'session-projects:tidy')
  assert.equal(tidy.locale, NAMESPACE)
  assert.equal(typeof tidy.component, 'function')
  assert.equal(typeof tidy.label, 'function')

  assert.equal(recorder.localeRegistrations.length, 1)
  assert.equal(recorder.localeRegistrations[0].namespace, NAMESPACE)
  assert.deepEqual(Object.keys(recorder.localeRegistrations[0].dicts).sort(), ['en', 'zh'])

  assert.deepEqual(required, ['react'], 'react is the only require() external')
})

test('exports.inject covers every service the bundle reads', () => {
  const { bundle } = loadBundle()
  assert.ok(Array.isArray(bundle.inject))
  for (const name of REQUIRED_SERVICES) assert.ok(bundle.inject.includes(name), 'inject declares ' + name)
  assert.equal(new Set(bundle.inject).size, bundle.inject.length, 'no duplicate inject entries')

  const read = new Set()
  for (const match of SOURCE.matchAll(/(?:clientCtx|ctx)\.get\('([^']+)'\)/g)) read.add(match[1])
  read.add('slots')
  read.add('locale')
  for (const name of read) assert.ok(bundle.inject.includes(name), name + ' is read but not injected')
  for (const match of SOURCE.matchAll(/clientCtx\.remote\.directoryPicker/g)) assert.ok(bundle.inject.includes('remote.directoryPicker'))
})

test('apply() does not throw when host services and endpoints are unavailable', async () => {
  const calls = []
  const { bundle } = loadBundle({
    fetch: (...args) => {
      calls.push(args)
      throw new Error('offline')
    },
  })
  const recorder = createRecordingCtx({ services: false, withLocale: false })
  assert.doesNotThrow(() => bundle.apply(recorder.ctx))
  // Slot registrations do not depend on the other services.
  assert.equal(recorder.registrations.length, 3)
  // Nothing was fetched during apply: the bundle talks to the host only on demand.
  assert.equal(calls.length, 0)

  // A context without any slot service must not break apply either.
  assert.doesNotThrow(() => bundle.apply({}))
  assert.doesNotThrow(() => bundle.apply(undefined))

  // Host calls degrade to a localized error shape instead of throwing.
  const offline = await bundle.hostApi.state()
  assert.equal(offline.ok, false)
  assert.equal(offline.code, 'network')
})

test('every request uses one of the four contract endpoints with the contracted body', async () => {
  const calls = []
  const fetchStub = async (url, init) => {
    calls.push({ url, init })
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
  }
  const { bundle } = loadBundle({ fetch: fetchStub })

  await bundle.hostApi.state()
  await bundle.hostApi.plan(['s-1', 's-2'], { kind: 'existing', workspaceId: 'w-1' })
  await bundle.hostApi.relocate(['s-1'], { kind: 'new', path: '/repo/target', title: 'Target' })
  await bundle.hostApi.undo('j-1')

  assert.equal(calls.length, 4)
  const [state, plan, relocate, undo] = calls

  assert.equal(state.url, '/session-projects/api/state')
  assert.equal(state.init.method, 'GET')
  assert.equal(state.init.credentials, 'same-origin')
  assert.equal(state.init.body, undefined)

  for (const call of [plan, relocate, undo]) {
    assert.equal(call.init.method, 'POST')
    assert.equal(call.init.credentials, 'same-origin')
    assert.equal(call.init.headers['content-type'], 'application/json')
    assert.equal(typeof call.init.body, 'string')
  }

  assert.equal(plan.url, '/session-projects/api/plan')
  assert.deepEqual(JSON.parse(plan.init.body), {
    sessionIds: ['s-1', 's-2'],
    target: { kind: 'existing', workspaceId: 'w-1' },
  })

  assert.equal(relocate.url, '/session-projects/api/relocate')
  assert.deepEqual(JSON.parse(relocate.init.body), {
    sessionIds: ['s-1'],
    target: { kind: 'new', path: '/repo/target', title: 'Target' },
  })
  assert.equal(Object.keys(JSON.parse(relocate.init.body)).sort().join(','), 'sessionIds,target')

  assert.equal(undo.url, '/session-projects/api/undo')
  assert.deepEqual(JSON.parse(undo.init.body), { journalId: 'j-1' })
})

test('the bundle reaches no endpoint outside the contract', () => {
  assert.equal((SOURCE.match(/'\/session-projects\/api'/g) || []).length, 1, 'one base literal')
  const suffixes = [
    ...[...SOURCE.matchAll(/API_BASE \+ '([^']+)'/g)].map((match) => match[1]),
    ...[...SOURCE.matchAll(/postJson\('([^']+)'/g)].map((match) => match[1]),
  ].sort()
  assert.deepEqual(suffixes, ['/plan', '/relocate', '/state', '/undo'])
  assert.equal((SOURCE.match(/= await fetch\(/g) || []).length, 2, 'all traffic goes through the two helpers')
  assert.equal(suffixes.length, CONTRACT_ENDPOINTS.length)
})

test('locale files, dictionaries and templates agree', () => {
  const zh = JSON.parse(readFileSync(join(ROOT, 'locale', 'zh.json'), 'utf8'))
  const en = JSON.parse(readFileSync(join(ROOT, 'locale', 'en.json'), 'utf8'))
  const { bundle } = loadBundle()
  const zhKeys = Object.keys(zh).sort()
  const enKeys = Object.keys(en).sort()

  assert.deepEqual(zhKeys, enKeys, 'both locale files carry the same key set')
  assert.deepEqual(enKeys, Object.keys(bundle.locales.zh).sort(), 'zh.json mirrors the registered zh dictionary')
  assert.deepEqual(enKeys, Object.keys(bundle.locales.en).sort(), 'en.json mirrors the registered en dictionary')

  for (const key of zhKeys) {
    assert.equal(zh[key], bundle.locales.zh[key], 'zh.json matches the bundle for ' + key)
    assert.equal(en[key], bundle.locales.en[key], 'en.json matches the bundle for ' + key)
    assert.deepEqual(placeholders(zh[key]), placeholders(en[key]), 'placeholders agree for ' + key)
  }

  const cjk = zhKeys.filter((key) => /[\u4e00-\u9fff]/.test(zh[key]))
  assert.ok(cjk.length >= Math.floor(zhKeys.length * 0.85), 'Chinese is the primary language')
  const differing = zhKeys.filter((key) => zh[key] !== en[key])
  assert.ok(differing.length >= Math.floor(zhKeys.length * 0.9), 'labels are actually localized, not copied')
  assert.ok(zhKeys.length >= 40)
})
