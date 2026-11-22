/**
 * Behavioural flow test: a ~120-line hook runtime renders the three registered
 * components and drives the tidy flow / move dialog through real handlers.
 * It is not a browser test — it proves the wiring, the request bodies and the
 * localized copy the surfaces render, not pixels.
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

/* ------------------------------ mini React runtime ------------------------ */

const stateMap = new Map()
let currentStore = null
let renderQueue = []
let effectsToRun = []

const React = {
  Fragment: Symbol.for('react.fragment'),
  createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
  useRef: (value) => {
    const store = currentStore
    const index = store.index++
    if (!(index in store.values)) store.values[index] = { current: value }
    return store.values[index]
  },
  useState: (initial) => {
    const store = currentStore
    const index = store.index++
    if (!(index in store.values)) store.values[index] = typeof initial === 'function' ? initial() : initial
    const setter = (next) => {
      const resolved = typeof next === 'function' ? next(store.values[index]) : next
      if (Object.is(resolved, store.values[index])) return
      store.values[index] = resolved
      renderQueue.push(true)
    }
    return [store.values[index], setter]
  },
  useMemo: (compute) => compute(),
  useEffect: (fn) => {
    const store = currentStore
    const index = store.index++
    store.effects[index] = fn
    if (!store.mounted) store.pending.push(index)
  },
}

function renderNode(node, path, out) {
  if (node === null || node === undefined || node === false) return
  if (typeof node === 'string' || typeof node === 'number') {
    out.push({ kind: 'text', text: String(node), path, props: {}, children: [] })
    return
  }
  if (Array.isArray(node)) {
    node.forEach((child, index) => renderNode(child, path + '.' + index, out))
    return
  }
  const { type, props, children } = node
  if (type === React.Fragment) {
    renderNode(children, path, out)
    return
  }
  if (typeof type === 'function') {
    const store = stateMap.get(path) || { index: 0, values: [], effects: {}, pending: [], mounted: false }
    store.index = 0
    stateMap.set(path, store)
    const previous = currentStore
    currentStore = store
    let rendered
    try {
      rendered = type(children.length === 0
        ? props
        : { ...props, children: children.length === 1 ? children[0] : children })
    } finally {
      currentStore = previous
    }
    for (const index of store.pending.splice(0)) effectsToRun.push(store.effects[index])
    store.mounted = true
    renderNode(rendered, path + '/', out)
    return
  }
  const element = { kind: String(type), props, path, children }
  out.push(element)
  renderNode(props.children === undefined ? children : [].concat(props.children, children), path + '>', out)
}

/** Render to a flat node list, replaying state updates until the tree settles. */
function renderAll(roots) {
  for (let pass = 0; pass < 40; pass += 1) {
    renderQueue = []
    effectsToRun = []
    const out = []
    roots.forEach((root, index) => renderNode(root, 'r' + index, out))
    for (const effect of effectsToRun) effect()
    if (renderQueue.length === 0) return out
  }
  throw new Error('render did not settle')
}

const textOf = (nodes) => nodes.filter((node) => node.kind === 'text').map((node) => node.text).join(' ')
const subtreeText = (node) => {
  const out = []
  renderNode(node.children, node.path + '!', out)
  return textOf(out)
}
const buttons = (nodes) => nodes.filter((node) => node.kind === 'button' && typeof node.props.onClick === 'function')
const clickText = async (nodes, needle) => {
  const button = buttons(nodes).find((node) => subtreeText(node).includes(needle))
  assert.ok(button, 'expected a "' + needle + '" button, found: ' + buttons(nodes).map(subtreeText).join(' | '))
  await button.props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 5))
}
const inputsOf = (nodes, type) => nodes.filter((node) => node.kind === 'input' && node.props.type === type)

/* -------------------------------- harness -------------------------------- */

const STATE = {
  ok: true,
  projects: [{ workspaceId: 'w1', path: '/repo/one', title: 'One', sessionCount: 2 }],
  sessions: [
    { sessionId: 's1', workspaceId: 'w1', live: false, archived: false, filesCount: 2 },
    { sessionId: 's2', workspaceId: 'w1', live: true, archived: false },
    { sessionId: 's3', cwd: '/repo/loose', live: false, archived: true },
  ],
  journals: [{ journalId: 'j-0', createdAt: '2024-05-01T10:00:00.000Z', status: 'done', sessionCount: 1, targetPath: '/repo/x' }],
}
const PLAN = {
  targetPath: '/repo/one',
  sessions: [{
    sessionId: 's1', fromCwd: '/repo/loose', sessionDir: '/repo/one/s1', logFrom: 'l1', logTo: 'l2',
    files: [{ from: '/repo/loose/a.txt', to: '/repo/one/a.txt', action: 'move', sharedWith: [], renamed: false }],
    notes: [],
  }],
  totals: { move: 1, copy: 0, sessions: 1 },
  blockers: [{ sessionId: 's2', code: 'session-live', message: 'open' }],
}

/** One applied bundle over a recording context, with a stubbed host. */
function setup() {
  // Fresh hook memory: each setup() loads a new module realm.
  stateMap.clear()
  const calls = []
  const fetchStub = async (url, init) => {
    calls.push({ url, init })
    const body = init && init.body ? JSON.parse(init.body) : null
    let payload = null
    if (url.endsWith('/state')) payload = STATE
    else if (url.endsWith('/plan')) payload = { ok: true, plan: PLAN }
    else if (url.endsWith('/relocate')) payload = { ok: true, journalId: 'j-1', plan: PLAN, result: { completed: ['s1'], failed: [] } }
    else if (url.endsWith('/undo')) payload = { ok: true, journalId: body.journalId, result: { completed: ['s1'], failed: [] } }
    return { ok: true, status: 200, text: async () => JSON.stringify(payload) }
  }
  let spec = null
  const sandbox = {
    console,
    module: { exports: {} },
    fetch: fetchStub,
    window: {
      __ModuleLoader__: { load: (value) => { spec = value } },
      addEventListener() {},
      removeEventListener() {},
    },
  }
  vm.createContext(sandbox)
  vm.runInNewContext(SOURCE, sandbox)
  const bundle = spec.factory((id) => {
    if (id === 'react') return React
    throw new Error('unexpected require ' + id)
  })

  const sessions = {
    list: {
      getSnapshot: () => ({ ids: ['s1', 's2', 's3'], byId: {
        s1: { displayTitle: 'Alpha' },
        s2: { displayTitle: 'Live Beta' },
        s3: { displayTitle: 'Loose Gamma' },
      } }),
      subscribe: () => () => {},
    },
  }
  const workspaces = { list: { getSnapshot: () => ({ items: [] }), subscribe: () => () => {} } }
  const zh = bundle.locales.zh
  const t = (key, params) => {
    const template = zh[key] !== undefined ? zh[key] : key
    return params
      ? template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
      : template
  }
  const registrations = []
  const ctx = {
    effect(run) { return run() || (() => {}) },
    get(name) {
      if (name === 'sessions') return sessions
      if (name === 'workspaces') return workspaces
      if (name === 'locale') return ctx.locale
      if (name === 'remote.directoryPicker') return { pick: async () => ({ ok: true, value: '/repo/picked' }) }
      throw new Error('service unavailable: ' + name)
    },
    slots: {
      inject(name, factory) { factory() },
      register(options, component) { registrations.push({ ...options, component }); return () => {} },
    },
    locale: { register() { return () => {} }, bind() { return t } },
  }
  bundle.apply(ctx)
  assert.equal(calls.length, 0, 'apply() performs no network I/O')

  const byName = (name) => registrations.find((entry) => entry.name === name)
  const overlay = { type: byName('shell.overlay').component, props: { t }, children: [] }
  const footer = { type: byName('sidebar.footer.action').component, props: { t, wide: true }, children: [] }
  const menu = (sessionId, displayTitle) => ({
    type: byName('sidebar.workspaces.session.menu.item').component,
    props: { t, sessionId, displayTitle, useMenuOpenState: () => [true, () => {}] },
    children: [],
  })
  return { bundle, calls, t, overlay, footer, menu, registrations }
}

/* ---------------------------------- tests -------------------------------- */

test('tidy panel lists sessions grouped by project with a checkbox per session', async () => {
  const { t, overlay, footer } = setup()
  const roots = [overlay, footer]
  let tree = renderAll(roots)
  assert.equal(buttons(tree).length, 1, 'only the sidebar launcher is mounted before launch')

  await clickText(tree, t('tidy.launch'))
  tree = renderAll(roots)

  const checkboxes = inputsOf(tree, 'checkbox')
  assert.equal(checkboxes.length, 3)
  const disabled = checkboxes.filter((node) => node.props.disabled)
  assert.equal(disabled.length, 1, 'the live session cannot be selected')
  const text = textOf(tree)
  assert.ok(text.includes('Alpha') && text.includes('Live Beta') && text.includes('Loose Gamma'))
  assert.ok(text.includes(t('tidy.live')), 'the live refusal is inline')
  assert.ok(text.includes(t('tidy.archived')), 'archived rows stay visible')
  assert.ok(text.includes('One'), 'sessions are grouped under their project')
  assert.ok(text.includes('/repo/loose'), 'sessions without a project keep their own group')
  assert.ok(text.includes(t('undo.title')) && text.includes('j-0'.replace('j-0', '/repo/x')), 'the undo list is shown')
})

test('dry run, execute and undo use the contract bodies the preview shows', async () => {
  const { calls, t, overlay, footer } = setup()
  const roots = [overlay, footer]
  await clickText(renderAll(roots), t('tidy.launch'))
  let tree = renderAll(roots)

  await inputsOf(tree, 'checkbox')[0].props.onChange()
  tree = renderAll(roots)
  await inputsOf(tree, 'radio')[0].props.onChange()
  tree = renderAll(roots)

  await clickText(tree, t('tidy.preview'))
  tree = renderAll(roots)
  const planCall = calls.find((call) => call.url.endsWith('/plan'))
  assert.deepEqual(JSON.parse(planCall.init.body), { sessionIds: ['s1'], target: { kind: 'existing', workspaceId: 'w1' } })
  const preview = textOf(tree)
  assert.ok(preview.includes(t('blocker.sessionLive')), 'a session-live blocker is explained inline')
  assert.ok(preview.includes('/repo/one/a.txt'), 'the planned file destination is listed')

  await clickText(tree, t('tidy.execute'))
  tree = renderAll(roots)
  const relocateCall = calls.find((call) => call.url.endsWith('/relocate'))
  assert.deepEqual(JSON.parse(relocateCall.init.body), { sessionIds: ['s1'], target: { kind: 'existing', workspaceId: 'w1' } })
  assert.ok(textOf(tree).includes(t('result.summary', { completed: 1, failed: 0 })))

  await clickText(tree, t('undo.undoThis'))
  tree = renderAll(roots)
  const undoCall = calls.find((call) => call.url.endsWith('/undo'))
  assert.deepEqual(JSON.parse(undoCall.init.body), { journalId: 'j-1' })
  assert.ok(textOf(tree).includes(t('undo.done')))
  assert.deepEqual(
    calls.map((call) => call.url.replace('/session-projects/api', '')),
    ['/state', '/plan', '/relocate', '/state', '/undo', '/state'],
  )
})

test('the row menu entry opens the move dialog for that session', async () => {
  const { t, overlay, menu } = setup()
  const menuTree = renderAll([menu('s1', 'Alpha')])
  await clickText(menuTree, t('menu.move'))

  const tree = renderAll([overlay])
  const text = textOf(tree)
  assert.ok(text.includes(t('move.title')))
  assert.ok(text.includes(t('move.subtitle', { title: 'Alpha' })))
  assert.ok(inputsOf(tree, 'radio').length >= 2, 'existing projects and 新建项目… are both offered')
  assert.ok(text.includes(t('target.newOption')))
})

test('a live session is refused inline instead of failing the batch', async () => {
  const { calls, t, overlay, footer } = setup()
  const roots = [overlay, footer]
  await clickText(renderAll(roots), t('tidy.launch'))
  let tree = renderAll(roots)
  const live = inputsOf(tree, 'checkbox')[1]
  assert.equal(live.props.disabled, true)
  assert.ok(textOf(tree).includes(t('tidy.live')))
  assert.equal(calls.filter((call) => call.url.endsWith('/plan')).length, 0)
})

test('engine plan notes render localized copy', async () => {
  const saved = PLAN.sessions[0].notes
  PLAN.sessions[0].notes = [
    'no files attributed to this session',
    '3 file(s) are also owned by another session and will be copied',
  ]
  try {
    const { t, overlay, footer } = setup()
    const roots = [overlay, footer]
    await clickText(renderAll(roots), t('tidy.launch'))
    let tree = renderAll(roots)
    await inputsOf(tree, 'checkbox')[0].props.onChange()
    tree = renderAll(roots)
    await inputsOf(tree, 'radio')[0].props.onChange()
    tree = renderAll(roots)
    await clickText(tree, t('tidy.preview'))
    tree = renderAll(roots)
    const text = textOf(tree)
    assert.ok(text.includes(t('note.noFiles')), 'the zero-file note is localized')
    assert.ok(text.includes(t('note.copies', { count: 3 })), 'the shared-copy note is localized with its count')
  } finally {
    PLAN.sessions[0].notes = saved
  }
})
