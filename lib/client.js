/**
 * dsh-session-claude-code-style — browser half.
 *
 * Two visual additions over the Host tools:
 *   1. Nest plugin-created Sessions under their creator in the sidebar tree.
 *   2. Replace the session_create tool result with a clickable Session card.
 *
 * The sidebar tree is owned by the shipped Workspace browser. We do not replace
 * that single slot; a MutationObserver only moves the existing HoverCard
 * wrapper of a child row directly after its parent row *inside the same
 * container*, then marks the row for indentation via our own class/CSS.
 * Children in a different Workspace group stay in their own group so React is
 * never asked to reconcile a node crossing two parents.
 */
(function () {
  'use strict'

  if (typeof window === 'undefined' || !window.__ModuleLoader__) return

  window.__ModuleLoader__.load({
    id: 'dsh-session-claude-code-style',
    factory: function (require) {
      var module = { exports: {} }
      var exports = module.exports
      var React = require('react')
      var h = React.createElement

      var NS = 'session-orchestrator'
      var TREE_ROUTE = '/api/session-orchestrator/tree'
      var REPORT_ROUTE = '/api/session-orchestrator/ui-report'
      var STYLE_ID = 'dsh-session-orchestrator-style'
      var TRIGGER_EVENT = 'dsh-session-orchestrator:refresh-tree'

      var CSS = [
        'button.dshso-card{box-sizing:border-box;display:flex;align-items:center;gap:10px;width:100%;max-width:540px;margin:4px 0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer;appearance:none}',
        'button.dshso-card:hover{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}',
        'button.dshso-card:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
        '.dshso-card.dshso-pending,.dshso-card.dshso-muted{box-sizing:border-box;display:flex;align-items:center;gap:10px;width:100%;max-width:540px;margin:4px 0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;text-align:left}',
        '.dshso-card.dshso-pending{opacity:.75}',
        '.dshso-card.dshso-muted{color:var(--dsw-alias-label-secondary);font-size:13px;line-height:18px;overflow-wrap:anywhere}',
        '.dshso-icon{flex:none;display:inline-flex;width:28px;height:28px;align-items:center;justify-content:center;border-radius:7px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-brand-primary)}',
        '.dshso-copy{min-width:0;flex:1;display:flex;flex-direction:column;gap:1px}',
        '.dshso-eyebrow{font-size:11px;line-height:15px;letter-spacing:.02em;text-transform:uppercase;color:var(--dsw-alias-label-secondary)}',
        '.dshso-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;line-height:20px;font-weight:600}',
        '.dshso-detail{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:17px;color:var(--dsw-alias-label-secondary)}',
        '.dshso-open{flex:none;display:inline-flex;align-items:center;gap:4px;font-size:12px;line-height:17px;color:var(--dsw-alias-brand-primary)}',
        '.dshso-chevron{flex:none}',
        '[role="tree"] [data-row-key^="session:"].dshso-child{padding-inline-start:calc(var(--dsh-sidebar-row-padding,16px) - var(--dsh-sidebar-paint-inset,0px) + var(--dsh-workspace-indent,0px) + var(--dshso-indent,0px))!important;background-image:linear-gradient(var(--dsw-alias-border-l2),var(--dsw-alias-border-l2)),linear-gradient(var(--dsw-alias-border-l2),var(--dsw-alias-border-l2));background-size:1px 100%,7px 1px;background-repeat:no-repeat,no-repeat;background-position:calc(var(--dsh-workspace-indent,0px) + var(--dshso-indent,0px) + 2px) 0,calc(var(--dsh-workspace-indent,0px) + var(--dshso-indent,0px) + 3px) 50%}',
      ].join('\n')

      var tree = {
        parents: Object.create(null),
        loaded: false,
        lastKey: '',
        inflight: null,
        lastRequestAt: 0,
        lastReportKey: '',
        lastFetch: null,
        lastError: null,
      }

      /** Accept only non-empty string -> string links, never a self-parent. */
      function normalizeParents(input) {
        var out = Object.create(null)
        if (!input || typeof input !== 'object') return out
        var keys = Object.keys(input)
        for (var i = 0; i < keys.length; i += 1) {
          var childId = keys[i]
          var parentId = input[childId]
          if (typeof childId !== 'string' || typeof parentId !== 'string') continue
          if (childId.length === 0 || parentId.length === 0 || childId === parentId) continue
          out[childId] = parentId
        }
        return out
      }

      function blockText(block) {
        if (!block || !Array.isArray(block.content)) return ''
        var parts = []
        for (var i = 0; i < block.content.length; i += 1) {
          var part = block.content[i]
          if (part && part.type === 'text' && typeof part.text === 'string') parts.push(part.text)
        }
        return parts.join('\n')
      }

      /** Reconstruct the card from old session_create results that predate presentationMeta. */
      function parseTextCard(block) {
        var text = blockText(block)
        var idMatch = /\((session-[0-9a-fA-F-]+)\)/.exec(text)
        if (!idMatch) return undefined
        var titleMatch = /Session "([\s\S]*?)" \(session-/.exec(text)
        var workspaceMatch = /in workspace "([\s\S]*?)" \(/.exec(text)
        return {
          sessionId: idMatch[1],
          title: titleMatch ? titleMatch[1] : idMatch[1],
          workspaceTitle: workspaceMatch ? workspaceMatch[1] : '',
          workspacePath: '',
        }
      }

      function extractCardData(block) {
        if (block && block.meta && typeof block.meta === 'object'
          && typeof block.meta.sessionId === 'string' && block.meta.sessionId.length > 0) {
          return {
            sessionId: block.meta.sessionId,
            title: typeof block.meta.title === 'string' && block.meta.title.length > 0
              ? block.meta.title : block.meta.sessionId,
            workspaceTitle: typeof block.meta.workspaceTitle === 'string' ? block.meta.workspaceTitle : '',
            workspacePath: typeof block.meta.workspacePath === 'string' ? block.meta.workspacePath : '',
          }
        }
        return block && !block.error ? parseTextCard(block) : undefined
      }

      function resetRowMark(row) {
        if (!row) return
        row.classList.remove('dshso-child')
        row.style.removeProperty('--dshso-indent')
        row.removeAttribute('data-dshso-parent')
      }

      /**
       * Reorder and mark visible sidebar Session rows according to the creator
       * map. Only children whose row and parent row share the same DOM
       * container (workspace group or flat list) are moved.
       * @returns number of visible child rows nested.
       */
      function decorateTree(doc, parents) {
        if (!doc || !parents) return 0
        var found = doc.querySelectorAll('[role="tree"] [data-row-key^="session:"]')
        var rows = new Map()
        for (var i = 0; i < found.length; i += 1) {
          var key = found[i].getAttribute('data-row-key')
          if (typeof key === 'string' && key.slice(0, 8) === 'session:') rows.set(key.slice(8), found[i])
        }
        for (var each of rows.values()) resetRowMark(each)
        if (rows.size === 0) return 0

        var childrenByParent = new Map()
        var childIds = Object.keys(parents)
        for (var c = 0; c < childIds.length; c += 1) {
          var childId = childIds[c]
          var parentId = parents[childId]
          if (!rows.has(childId) || typeof parentId !== 'string') continue
          var list = childrenByParent.get(parentId)
          if (list === undefined) childrenByParent.set(parentId, [childId])
          else list.push(childId)
        }
        if (childrenByParent.size === 0) return 0

        function wrapperOf(row) { return row ? row.parentElement : null }
        function containerOf(row) {
          var wrapper = wrapperOf(row)
          return wrapper ? wrapper.parentElement : null
        }
        function sameContainer(left, right) {
          if (!left || !right) return false
          var leftContainer = containerOf(left)
          return leftContainer !== null && leftContainer === containerOf(right)
        }

        var moved = new Set()
        function placeChildren(parentId, parentRow, depth) {
          var anchor = wrapperOf(parentRow)
          var children = childrenByParent.get(parentId) || []
          for (var k = 0; k < children.length; k += 1) {
            var childId = children[k]
            if (moved.has(childId)) continue
            var childRow = rows.get(childId)
            if (!childRow || !sameContainer(parentRow, childRow)) continue
            var childWrapper = wrapperOf(childRow)
            if (!childWrapper || !anchor) continue
            var containerEl = anchor.parentElement
            if (!containerEl || childWrapper.parentElement !== containerEl) continue
            if (childWrapper.previousElementSibling !== anchor) {
              containerEl.insertBefore(childWrapper, anchor.nextSibling)
            }
            anchor = childWrapper
            moved.add(childId)
            childRow.classList.add('dshso-child')
            childRow.style.setProperty('--dshso-indent', String(depth * 18) + 'px')
            childRow.setAttribute('data-dshso-parent', parentId)
            anchor = placeChildren(childId, childRow, depth + 1) || childWrapper
          }
          return anchor
        }

        var roots = []
        for (var parentKey of childrenByParent.keys()) {
          var parentRow = rows.get(parentKey)
          if (!parentRow) continue
          var upperId = parents[parentKey]
          var upperRow = typeof upperId === 'string' ? rows.get(upperId) : undefined
          // If an upper row is visible in the same container, that ancestor's
          // recursive placement owns this branch. A cross-group upper row is
          // not a visual parent here, so this row starts its own nested branch.
          if (upperRow && sameContainer(parentRow, upperRow)) continue
          roots.push(parentKey)
        }
        for (var r = 0; r < roots.length; r += 1) {
          var rootRow = rows.get(roots[r])
          if (rootRow) placeChildren(roots[r], rootRow, 1)
        }
        return moved.size
      }

      function installStyle() {
        var existing = document.getElementById(STYLE_ID)
        if (existing) existing.remove()
        var style = document.createElement('style')
        style.id = STYLE_ID
        style.textContent = CSS
        document.head.appendChild(style)
        return function removeStyle() {
          if (style.parentNode) style.parentNode.removeChild(style)
        }
      }

      /** Send a tiny local diagnostic after the sidebar DOM was processed. */
      function reportUiState(nested) {
        if (typeof fetch !== 'function' || typeof document === 'undefined') return
        var rows = document.querySelectorAll('[role="tree"] [data-row-key^="session:"]')
        var reportRows = []
        for (var i = 0; i < rows.length; i += 1) {
          var row = rows[i]
          var key = row.getAttribute('data-row-key')
          if (typeof key !== 'string') continue
          reportRows.push({
            sessionId: key.slice(8),
            parentId: row.getAttribute('data-dshso-parent'),
            indent: row.style.getPropertyValue('--dshso-indent') || null,
          })
        }
        var cards = document.querySelectorAll('.dshso-card')
        var cardButtons = document.querySelectorAll('button.dshso-card')
        var report = {
          at: Date.now(),
          nested: nested,
          rows: reportRows,
          cards: cards.length,
          cardButtons: cardButtons.length,
          visibility: typeof document.visibilityState === 'string' ? document.visibilityState : null,
          focused: typeof document.hasFocus === 'function' ? document.hasFocus() : null,
          origin: typeof location === 'object' && location ? String(location.origin) : null,
          treeParents: Object.keys(tree.parents).length,
          treeFetch: tree.lastFetch,
          lastError: tree.lastError,
        }
        var keyText = JSON.stringify(reportRows)
        if (keyText === tree.lastReportKey) return
        tree.lastReportKey = keyText
        fetch(REPORT_ROUTE, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(report),
        }).catch(function () { /* diagnostic only */ })
      }

      function scheduleDecorate() {
        if (tree.decorateQueued) return
        tree.decorateQueued = true
        Promise.resolve().then(function () {
          tree.decorateQueued = false
          try {
            tree.lastError = null
            var nested = decorateTree(document, tree.parents)
            reportUiState(nested)
          } catch (error) {
            // A temporary DOM shape during a React commit must not break the UI.
            tree.lastError = String(error && error.stack || error)
          }
        })
      }

      function refreshTreeNow() {
        if (tree.inflight) return tree.inflight
        if (typeof fetch !== 'function') return Promise.resolve()
        tree.inflight = fetch(TREE_ROUTE, {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { accept: 'application/json' },
        }).then(function (response) {
          tree.lastFetch = {
            at: Date.now(),
            status: response ? response.status : 0,
            ok: !!(response && response.ok),
          }
          return response && response.ok ? response.json() : null
        }).then(function (payload) {
          if (!payload || typeof payload !== 'object') return
          var next = normalizeParents(payload.parents)
          var key = JSON.stringify(next)
          if (key !== tree.lastKey) {
            tree.parents = next
            tree.lastKey = key
            tree.loaded = true
            scheduleDecorate()
          }
        }).catch(function (error) {
          tree.lastFetch = {
            at: Date.now(),
            status: 0,
            ok: false,
            error: String(error && error.message || error),
          }
          // The tree route is optional (for example when the Host is reloading).
        }).then(function () {
          tree.inflight = null
        })
        return tree.inflight
      }

      function requestTreeRefresh() {
        var now = Date.now()
        if (now - tree.lastRequestAt < 500) return
        tree.lastRequestAt = now
        refreshTreeNow()
      }

      function startTreeUI() {
        if (typeof document === 'undefined') return function () {}
        var removeStyle = installStyle()
        var observer = null
        if (typeof MutationObserver === 'function' && document.body) {
          observer = new MutationObserver(function () { scheduleDecorate() })
          observer.observe(document.body, { childList: true, subtree: true })
        }
        var timer = setInterval(function () {
          if (document.visibilityState !== 'hidden') refreshTreeNow()
        }, 2500)
        var onVisibility = function () {
          if (document.visibilityState === 'visible') refreshTreeNow()
        }
        var onTrigger = function () { requestTreeRefresh() }
        document.addEventListener('visibilitychange', onVisibility)
        window.addEventListener(TRIGGER_EVENT, onTrigger)
        refreshTreeNow()
        scheduleDecorate()
        return function stopTreeUI() {
          if (observer) observer.disconnect()
          clearInterval(timer)
          document.removeEventListener('visibilitychange', onVisibility)
          window.removeEventListener(TRIGGER_EVENT, onTrigger)
          var marked = document.querySelectorAll('.dshso-child')
          for (var i = 0; i < marked.length; i += 1) resetRowMark(marked[i])
          removeStyle()
        }
      }

      function IconBranch() {
        return h('svg', { width: 17, height: 17, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': 'true' },
          h('rect', { x: 3, y: 3, width: 8, height: 6, rx: 1.6, stroke: 'currentColor', strokeWidth: 1.5 }),
          h('rect', { x: 9, y: 11, width: 8, height: 6, rx: 1.6, stroke: 'currentColor', strokeWidth: 1.5 }),
          h('path', { d: 'M7 9v3.2a1.8 1.8 0 0 0 1.8 1.8h.2', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }),
        )
      }

      function IconArrow() {
        return h('svg', { className: 'dshso-chevron', width: 14, height: 14, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': 'true' },
          h('path', { d: 'M4 10h11M10.5 5.5 15 10l-4.5 4.5', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }),
        )
      }

      function labelOf(props, key, fallback) {
        try {
          if (props && typeof props.t === 'function') {
            var value = props.t(key)
            if (typeof value === 'string' && value !== key) return value
          }
        } catch (error) { /* fall back to the English literal */ }
        return fallback
      }

      /**
       * Keyed replacement for the session_create tool row. A successful call
       * becomes a genuine button that opens the child Session; an error or an
       * old result without an id remains visible as compact text.
       */
      function SessionCreateCard(props) {
        var block = props.block
        var phase = props.phase
        var data = phase === 'result' && block && !block.isError ? extractCardData(block) : undefined
        var sessionId = data && typeof data.sessionId === 'string' ? data.sessionId : ''

        React.useEffect(function () {
          if (sessionId.length > 0) requestTreeRefresh()
        }, [sessionId])

        if (phase !== 'result') {
          return h('div', { className: 'dshso-card dshso-pending', role: 'status' },
            h('span', { className: 'dshso-icon' }, h(IconBranch)),
            h('span', { className: 'dshso-copy' }, labelOf(props, 'card.creating', 'Opening a child session…')),
          )
        }

        if (!block || block.isError) {
          var detail = blockText(block)
          return h('div', { className: 'dshso-card dshso-muted' },
            labelOf(props, 'card.error', 'Could not create the child session.')
            + (detail.length > 0 ? ' ' + detail.slice(0, 360) : ''),
          )
        }

        if (!data) {
          var fallback = blockText(block)
          return h('div', { className: 'dshso-card dshso-muted' },
            fallback.slice(0, 420) || labelOf(props, 'card.opened', 'Child session created.'),
          )
        }

        var title = data.title || sessionId
        var workspace = data.workspaceTitle || data.workspacePath || ''
        return h('button', {
          type: 'button',
          className: 'dshso-card',
          title: labelOf(props, 'card.open', 'Open session'),
          'aria-label': labelOf(props, 'card.openAria', 'Open child session: ') + title,
          onClick: function (event) {
            event.preventDefault()
            event.stopPropagation()
            if (typeof props.openChildSession === 'function') props.openChildSession(sessionId)
          },
        },
        h('span', { className: 'dshso-icon' }, h(IconBranch)),
        h('span', { className: 'dshso-copy' },
          h('span', { className: 'dshso-eyebrow' }, labelOf(props, 'card.eyebrow', 'Child session')),
          h('span', { className: 'dshso-title' }, title),
          workspace.length > 0
            ? h('span', { className: 'dshso-detail' }, workspace)
            : null,
        ),
        h('span', { className: 'dshso-open' },
          labelOf(props, 'card.open', 'Open session'),
          h(IconArrow),
        ))
      }

      function apply(ctx) {
        var openChildSession = function (sessionId) {
          try {
            var workspaceService = typeof ctx.get === 'function' ? ctx.get('uiWorkspace') : ctx.uiWorkspace
            if (workspaceService && typeof workspaceService.openSession === 'function') {
              workspaceService.openSession(sessionId)
            }
          } catch (error) { /* the sidebar entry is still a native fallback */ }
        }

        try {
          ctx.effect(function () {
            return ctx.locale.register(NS, { en: LOCALE_EN, zh: LOCALE_ZH })
          }, 'session-orchestrator: client locale')
        } catch (error) { /* t() falls back to the literals above */ }

        if (ctx.slots && typeof ctx.slots.inject === 'function') {
          ctx.slots.inject('tool.call.toolview', function () {
            return ctx.slots.register({
              name: 'tool.call.toolview',
              key: 'session_create',
              locale: NS,
              inject: function () { return { openChildSession: openChildSession } },
            }, SessionCreateCard)
          })
        }

        try {
          ctx.effect(startTreeUI, 'session-orchestrator: sidebar tree')
        } catch (error) { /* the Host tools still work without the browser decoration */ }
      }

      var LOCALE_EN = {
        'card.creating': 'Opening a child session…',
        'card.error': 'Could not create the child session.',
        'card.opened': 'Child session created.',
        'card.eyebrow': 'Child session',
        'card.open': 'Open session',
        'card.openAria': 'Open child session: ',
      }

      var LOCALE_ZH = {
        'card.creating': '正在打开子会话…',
        'card.error': '无法创建子会话。',
        'card.opened': '子会话已创建。',
        'card.eyebrow': '子会话',
        'card.open': '打开会话',
        'card.openAria': '打开子会话：',
      }

      exports.apply = apply
      exports.inject = ['slots', 'locale']
      exports.__test = {
        normalizeParents: normalizeParents,
        extractCardData: extractCardData,
        decorateTree: decorateTree,
      }
      return module.exports
    },
  })
})()
