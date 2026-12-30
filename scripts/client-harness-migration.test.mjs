import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { currentSessionId, openAgentTeamMember } from '../lib/client/session-navigation.js'
import { toolResultFailed, teamCardsForTurn } from '../lib/client/agent-teams-card-definition.js'

// In isolated clients the factory's document is not the renderer's document.
// Load the shipped bundle so a regression in the CSS build also fails this test.
function loadClient(modules, { tabs = new Map(), native = true } = {}) {
  let entry
  let language = 'en'
  const dictionaries = new Map()
  const nativeDisposers = []
  const tags = new Set()
  const slots = []
  const panels = []
  const sources = []
  const disposers = []
  const noop = () => {}
  const document = {
    createElement: () => ({ dataset: {}, remove() { tags.delete(this) } }),
    head: { appendChild: tag => tags.add(tag) },
  }
  const window = { document, __ModuleLoader__: { load(row) { entry = row } } }
  const bundle = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.doesNotMatch(bundle, /dsh-css:(?:\/|[A-Za-z]:)/, 'CSS virtual IDs must be package-relative')
  runInNewContext(bundle, { window, document })
  const require = createRequire(import.meta.url)
  const client = entry.factory(id => id === '@deepseek-ai/dsh-client-ui-primitives' ? {} : require(id))
  assert.equal(tags.size, 0, 'factory must not inject styles into its own realm')
  const ctx = {
    get: key => key === 'modules' ? modules : undefined,
    effect: setup => disposers.push(setup()),
    locale: {
      register(namespace, values) { dictionaries.set(namespace, values); return () => dictionaries.delete(namespace) },
      bind: namespace => key => dictionaries.get(namespace)?.[language]?.[key] ?? key,
    },
    inject(deps, setup) {
      if (!deps.includes('sidebarRightTabs')) return setup(ctx)
      if (native) setup({ ...ctx, effect: install => nativeDisposers.push(install()) })
    },
    sidebarRight: {},
    sidebarRightTabs: { register(definition) {
      assert.equal(tabs.has(definition.id), false, 'duplicate tab registration')
      tabs.set(definition.id, definition)
      return () => tabs.delete(definition.id)
    } },
    layout: { selectPanel: id => panels.push(id) },
    slots: {
      inject: (_, setup) => setup(),
      register(spec) { slots.push(spec); return noop },
    },
    uiConversation: { events: { register: noop } },
    sessionPanelActivities: { register(source) { sources.push(source); return noop } },
  }
  client.apply(ctx)
  const disposeNative = () => { for (const dispose of nativeDisposers.splice(0).reverse()) dispose?.() }
  return { entry, tags, slots, panels, sources, tabs, disposeNative,
    setLanguage(value) { language = value },
    dispose() { disposeNative(); for (const dispose of disposers.splice(0).reverse()) dispose?.() },
  }
}

test('Harness renders every CSS module from metadata without touching the isolated document', () => {
  const { entry, tags, slots, panels, sources, dispose } = loadClient({ activeRecords() {} })
  const sheets = entry.meta().stylesheets
  const files = readdirSync(new URL('../src/client/', import.meta.url)).filter(name => name.endsWith('.module.css'))
  assert.deepEqual(Object.keys(sheets).sort(), files.map(name => 'src/client/' + name).sort())
  assert.match(sheets['src/client/AgentTeamsCard.module.css'].text(), /_chatEntry img\{[^}]*width:20px/)
  assert.equal(tags.size, 0)
  assert.deepEqual(slots.filter(({ name }) => /^(sidebar\.(?!right\.)|conversation\.input\.)/.test(name)), [])
  assert.ok(slots.some(slot => slot.id === 'agent-teams-entry'))
  assert.ok(slots.some(slot => slot.id === 'agent-teams-summary'))
  slots.find(slot => slot.name === 'sidebar.right.pane.tab').inject().openConsole()
  assert.deepEqual(panels, ['agent-teams-console'])
  assert.deepEqual(sources.map(source => source.id), ['agent-teams'])
  dispose()
})

test('legacy clients install one copy per stylesheet and dispose them with the plugin', () => {
  const { entry, tags, dispose } = loadClient(undefined)
  const sheets = entry.meta().stylesheets
  assert.equal(tags.size, Object.keys(sheets).length)
  for (const tag of tags) assert.equal(tag.textContent, sheets[tag.dataset.pluginCss].text())
  dispose()
  assert.equal(tags.size, 0)
})

test('Team workspace guide entry is locale-live and opens only its registered page kind', () => {
  const client = loadClient({ activeRecords() {} })
  try {
    const [definition] = client.tabs.values()
    assert.equal(client.tabs.size, 1)
    assert.equal(definition.kind, 'agent-teams')
    assert.equal(definition.guide.length, 1)
    const [guide] = definition.guide
    assert.equal(guide.id, 'workspace')
    assert.equal(guide.order, 50)
    assert.equal(guide.title(), 'Team workspace')
    assert.equal(guide.description(), 'Members, task dependencies, and execution progress')
    // Host owns the guide action: it derives kind from this definition and opens
    // that page. No plugin callback can start/approve/run a team from this entry.
    assert.deepEqual(Object.keys(guide).sort(), ['description', 'id', 'order', 'title'])
    assert.equal(definition.multiple, undefined)
    client.setLanguage('zh')
    assert.equal(guide.title(), '团队协作')
    assert.equal(guide.description(), '查看成员分工、任务依赖与执行进度')
    assert.equal(definition.title(), guide.title())
    client.setLanguage('en')
    assert.equal(guide.title(), 'Team workspace')
    assert.deepEqual(client.panels, [])
  } finally { client.dispose() }
})

test('native service disposal removes guide entry and remount does not duplicate it', () => {
  const tabs = new Map()
  for (let mount = 0; mount < 3; mount++) {
    const client = loadClient({ activeRecords() {} }, { tabs })
    assert.equal(tabs.size, 1)
    client.disposeNative()
    assert.equal(tabs.size, 0)
    client.disposeNative()
    client.dispose()
    assert.equal(tabs.size, 0)
  }
})

test('clients without native sidebar services keep legacy contributions without a guide', () => {
  const client = loadClient(undefined, { native: false })
  try {
    assert.equal(client.tabs.size, 0)
    assert.ok(client.tags.size > 0)
    assert.ok(client.slots.some(slot => slot.id === 'agent-teams-activity'))
  } finally { client.dispose() }
  assert.equal(client.tags.size, 0)
})

test('panel follows mainView ownership including retained subagents outside the list ids', () => {
  assert.equal(currentSessionId({ current: 'old', byId: {} }), 'old')
  assert.equal(currentSessionId({ current: undefined, byId: {} }), undefined)
  const byId = { root: { id: 'root', retainedBy: { background: 1 } }, child: { id: 'child', retainedBy: { mainView: 1 } } }
  assert.equal(currentSessionId({ byId, ids: ['root'] }), 'child')
  assert.equal(currentSessionId({ byId: { root: byId.root } }), undefined)
})

test('new workspace navigation opens an exact durable member address without removed session methods', async () => {
  const targets = []
  assert.equal(await openAgentTeamMember({}, 'captain', 'child', undefined, { openSession: target => targets.push(target) }), 'subagent')
  assert.deepEqual(targets, [{ parentSessionId: 'captain', childSessionId: 'child', mode: 'continuable' }])
  await assert.rejects(openAgentTeamMember({}, 'captain', 'child'), /does not expose session navigation/)
})

test('failed create results never become successful team cards across both message formats', () => {
  assert.equal(toolResultFailed({ content: [{ type: 'text', text: 'rejected' }], isError: true }), true)
  assert.equal(toolResultFailed({ content: [{ type: 'tool-result', isError: true, content: [] }] }), true)
  assert.equal(toolResultFailed({ content: [{ type: 'text', text: 'created' }] }), false)
})

test('legacy sessions keep their old address navigation even when uiWorkspace exists', async () => {
  const calls = []
  await openAgentTeamMember({ open: id => calls.push(id) }, 'parent', 'child', undefined, {
    openSession: () => { throw new Error('old uiWorkspace does not accept a subagent address') },
  })
  assert.deepEqual(calls, ['child'])
})


test('turn tail keeps each team summary on its create turn and supports multiple teams', () => {
  const first = { key: 'a', kind: 'agent-teams', location: { kind: 'step', turn: { turn: 1 } } }
  const second = { key: 'b', kind: 'agent-teams', location: { kind: 'turn', turn: { turn: 1 } } }
  const later = { key: 'c', kind: 'agent-teams', location: { kind: 'step', turn: { turn: 2 } } }
  const prose = { key: 'd', kind: 'assistant-step', location: first.location }
  const unbound = { key: 'e', kind: 'agent-teams', location: { kind: 'session' } }
  const nodes = new Map([first, second, later, prose, unbound].map(node => [node.key, node]))
  assert.deepEqual(teamCardsForTurn(nodes.values(), 1), [first, second])
  assert.deepEqual(teamCardsForTurn(nodes.values(), 2), [later])
  assert.deepEqual(teamCardsForTurn(nodes.values(), 3), [])
})
