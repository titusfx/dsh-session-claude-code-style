import assert from 'node:assert/strict'
import { test } from 'node:test'

let definition
globalThis.window = {
  __ModuleLoader__: {
    load(value) {
      definition = value
    },
  },
}
await import('../lib/client.js')

const bundle = definition.factory(name => {
  assert.equal(name, 'react')
  return {
    createElement() {},
    useEffect() {},
  }
})
const { normalizeParents, extractCardData, decorateTree } = bundle.__test

function fakeElement(tag) {
  const classes = new Set()
  const style = new Map()
  const node = {
    tagName: tag,
    attrs: {},
    parentElement: null,
    children: [],
    classList: {
      add(value) { classes.add(value) },
      remove(value) { classes.delete(value) },
      contains(value) { return classes.has(value) },
    },
    style: {
      setProperty(key, value) { style.set(key, value) },
      removeProperty(key) { style.delete(key) },
      getPropertyValue(key) { return style.get(key) ?? '' },
    },
    getAttribute(key) { return Object.hasOwn(this.attrs, key) ? this.attrs[key] : null },
    setAttribute(key, value) { this.attrs[key] = String(value) },
    removeAttribute(key) { delete this.attrs[key] },
    appendChild(child) {
      if (child.parentElement !== null) child.remove()
      this.children.push(child)
      child.parentElement = this
      return child
    },
    insertBefore(child, reference) {
      if (child.parentElement !== null) child.remove()
      const index = reference === null ? this.children.length : this.children.indexOf(reference)
      if (index < 0) throw new Error('reference is not a child of this element')
      this.children.splice(index, 0, child)
      child.parentElement = this
      return child
    },
    remove() {
      if (this.parentElement === null) return
      const index = this.parentElement.children.indexOf(this)
      if (index >= 0) this.parentElement.children.splice(index, 1)
      this.parentElement = null
    },
    get nextSibling() {
      if (this.parentElement === null) return null
      return this.parentElement.children[this.parentElement.children.indexOf(this) + 1] ?? null
    },
    get previousElementSibling() {
      if (this.parentElement === null) return null
      return this.parentElement.children[this.parentElement.children.indexOf(this) - 1] ?? null
    },
  }
  return node
}

function makeDoc() {
  const all = []
  return {
    all,
    querySelectorAll(selector) {
      if (selector.includes('data-row-key')) {
        return all.filter(node => String(node.getAttribute('data-row-key') ?? '').startsWith('session:'))
      }
      if (selector === '.dshso-child') return all.filter(node => node.classList.contains('dshso-child'))
      return []
    },
  }
}

/** A minimal DOM-shaped workspace group: group > HoverCard wrapper > session row. */
function addRow(doc, group, id) {
  const wrapper = fakeElement('span')
  const row = fakeElement('div')
  row.setAttribute('data-row-key', 'session:' + id)
  wrapper.appendChild(row)
  group.appendChild(wrapper)
  doc.all.push(row)
  return { id, wrapper, row }
}

function orderOf(group) {
  return group.children.map(wrapper => wrapper.children[0].getAttribute('data-row-key').slice(8))
}

test('client bundle registers the stable package id and slot/locale services', () => {
  assert.equal(definition.id, 'dsh-session-claude-code-style')
  assert.equal(bundle.inject[0], 'slots')
  assert.equal(bundle.inject[1], 'locale')
})

test('normalizeParents keeps only valid non-self links', () => {
  assert.deepEqual({ ...normalizeParents({
    'child-a': 'parent-a',
    'child-b': 42,
    'child-c': 'child-c',
    '': 'parent',
  }) }, { 'child-a': 'parent-a' })
})

test('extractCardData reads new presentationMeta and falls back to old text results', () => {
  const fromMeta = extractCardData({
    meta: {
      sessionId: 'session-11111111-1111-1111-1111-111111111111',
      title: 'Audit permissions',
      workspaceTitle: 'Alpha',
      workspacePath: 'C:\\work\\alpha',
    },
    content: [],
  })
  assert.deepEqual(fromMeta, {
    sessionId: 'session-11111111-1111-1111-1111-111111111111',
    title: 'Audit permissions',
    workspaceTitle: 'Alpha',
    workspacePath: 'C:\\work\\alpha',
  })

  const fromText = extractCardData({
    content: [{
      type: 'text',
      text: 'Started main Session "Legacy child" (session-22222222-2222-2222-2222-222222222222) in workspace "Alpha" (C:\\work\\alpha).\nFirst prompt: queued.',
    }],
  })
  assert.equal(fromText.sessionId, 'session-22222222-2222-2222-2222-222222222222')
  assert.equal(fromText.title, 'Legacy child')
  assert.equal(fromText.workspaceTitle, 'Alpha')

  assert.equal(extractCardData({ error: { message: 'failed' }, content: [] }), undefined)
})

test('decorateTree reorders parent, child, grandchild inside one sidebar group and marks depth', () => {
  const doc = makeDoc()
  const group = fakeElement('div')
  addRow(doc, group, 'child-b')
  addRow(doc, group, 'unrelated')
  addRow(doc, group, 'parent-a')
  addRow(doc, group, 'grandchild-c')

  const moved = decorateTree(doc, {
    'child-b': 'parent-a',
    'grandchild-c': 'child-b',
  })
  assert.equal(moved, 2)
  assert.deepEqual(orderOf(group), ['unrelated', 'parent-a', 'child-b', 'grandchild-c'])

  const rows = new Map(doc.all.map(row => [row.getAttribute('data-row-key').slice(8), row]))
  assert.equal(rows.get('parent-a').classList.contains('dshso-child'), false)
  assert.equal(rows.get('child-b').classList.contains('dshso-child'), true)
  assert.equal(rows.get('child-b').getAttribute('data-dshso-parent'), 'parent-a')
  assert.equal(rows.get('child-b').style.getPropertyValue('--dshso-indent'), '18px')
  assert.equal(rows.get('grandchild-c').style.getPropertyValue('--dshso-indent'), '36px')

  // A second pass is stable and does not double-indent or move rows again.
  assert.equal(decorateTree(doc, { 'child-b': 'parent-a', 'grandchild-c': 'child-b' }), 2)
  assert.deepEqual(orderOf(group), ['unrelated', 'parent-a', 'child-b', 'grandchild-c'])
})

test('decorateTree never moves a row across workspace groups, but nestles grandchildren there', () => {
  const doc = makeDoc()
  const firstGroup = fakeElement('div')
  const secondGroup = fakeElement('div')
  addRow(doc, firstGroup, 'parent-a')
  addRow(doc, secondGroup, 'child-b')
  addRow(doc, secondGroup, 'grandchild-c')

  const moved = decorateTree(doc, {
    'child-b': 'parent-a',
    'grandchild-c': 'child-b',
  })
  assert.equal(moved, 1)
  assert.deepEqual(orderOf(firstGroup), ['parent-a'])
  assert.deepEqual(orderOf(secondGroup), ['child-b', 'grandchild-c'])
  const rows = new Map(doc.all.map(row => [row.getAttribute('data-row-key').slice(8), row]))
  assert.equal(rows.get('child-b').classList.contains('dshso-child'), false)
  assert.equal(rows.get('grandchild-c').style.getPropertyValue('--dshso-indent'), '18px')
})

test('decorateTree stops safely on a parent cycle and ignores absent rows', () => {
  const doc = makeDoc()
  const group = fakeElement('div')
  addRow(doc, group, 'a')
  addRow(doc, group, 'b')
  const moved = decorateTree(doc, { a: 'b', b: 'a', missing: 'a' })
  assert.equal(moved, 0)
  assert.deepEqual(orderOf(group), ['a', 'b'])
})

test('client apply wires the session_create view and opens sessions through uiWorkspace', () => {
  const opened = []
  const registrations = []
  const ctx = {
    locale: {
      register(ns, dictionaries) {
        assert.equal(ns, 'session-orchestrator')
        assert.ok(dictionaries.en && dictionaries.zh)
        return () => {}
      },
    },
    slots: {
      inject(name, factory) {
        assert.equal(name, 'tool.call.toolview')
        const dispose = factory()
        assert.equal(typeof dispose, 'function')
        return dispose
      },
      register(options, component) {
        registrations.push({ options, component })
        return () => {}
      },
    },
    effect(fn) { return fn() },
    get(name) {
      if (name !== 'uiWorkspace') return undefined
      return { openSession(id) { opened.push(id) } }
    },
  }
  bundle.apply(ctx)
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].options.name, 'tool.call.toolview')
  assert.equal(registrations[0].options.key, 'session_create')
  assert.equal(registrations[0].options.locale, 'session-orchestrator')
  const injected = registrations[0].options.inject('parent-session')
  injected.openChildSession('child-session')
  assert.deepEqual(opened, ['child-session'])
})
