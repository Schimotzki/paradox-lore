import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyNavigation, createViewStateStore } from '../web/src/nav-state.js'
import { computeTableMinWidth } from '../web/src/table.js'

test('classifyNavigation distinguishes popstate/back targets from current rendered path', () => {
  // User clicked from list -> entry (currentPath is entry), then pressed Back (targetPath is list)
  assert.equal(
    classifyNavigation({
      currentPath: '/zh/eu5/event/mhe_figures.1116',
      targetPath: '/zh/eu5/list/event',
      hasLiveMap: false,
    }),
    'swap',
  )

  // Clicking a hash link on the same already-rendered path stays same-path
  assert.equal(
    classifyNavigation({
      currentPath: '/zh/eu5/event/mhe_figures.1116',
      targetPath: '/zh/eu5/event/mhe_figures.1116',
      hasLiveMap: false,
    }),
    'same-path',
  )

  // Back/forward between two locations on a live EU5 map uses map-loc fast path
  assert.equal(
    classifyNavigation({
      currentPath: '/zh/eu5/map/london',
      targetPath: '/zh/eu5/map/paris',
      hasLiveMap: true,
    }),
    'map-loc',
  )

  // Back from map location to EU5 home restores the sidebar via swap
  assert.equal(
    classifyNavigation({
      currentPath: '/zh/eu5/map/paris',
      targetPath: '/zh/eu5/',
      hasLiveMap: true,
    }),
    'swap',
  )
})

test('createViewStateStore preserves LRU view states and bounds memory', () => {
  const store = createViewStateStore(2)
  store.set(1, { scrollY: 120, tableState: { scrollTop: 480, globalQ: '明' } })
  store.set(2, { scrollY: 300, tableState: null })
  assert.deepEqual(store.get(1), { scrollY: 120, tableState: { scrollTop: 480, globalQ: '明' } })
  // Accessing key 1 refreshes its recency, so adding key 3 evicts key 2
  store.set(3, { scrollY: 0, tableState: null })
  assert.equal(store.size(), 2)
  assert.equal(store.get(2), null)
  assert.equal(store.get(1)?.tableState?.scrollTop, 480)
  assert.equal(store.get(3)?.scrollY, 0)
})

test('computeTableMinWidth picks sensible responsive minimums', () => {
  assert.equal(computeTableMinWidth([{}, {}, {}]), 540)
  assert.equal(computeTableMinWidth([{}, {}, {}, {}]), 660)
  assert.equal(computeTableMinWidth([{}, {}, {}, {}, {}, {}]), 820)
  assert.equal(computeTableMinWidth([{}, {}, {}, {}, {}, {}, {}, {}]), 960)
  assert.equal(computeTableMinWidth([{}, {}, {}], 920), 920)
})
