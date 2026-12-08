import { test } from 'uvu'
import { equal, is } from 'uvu/assert'

import postcss, { Plugin } from '../lib/postcss.js'

test('plan dispatch keeps child exit before parent exit', () => {
  let order: string[] = []
  let plugin: Plugin = {
    postcssPlugin: 'dispatch-order',
    Rule(rule) {
      order.push(`enter ${rule.selector}`)
    },
    RuleExit(rule) {
      order.push(`exit ${rule.selector}`)
    }
  }

  postcss([plugin]).process('a { b { c {} } }', { from: 'order.css' }).css

  equal(order, [
    'enter a',
    'enter b',
    'enter c',
    'exit c',
    'exit b',
    'exit a'
  ])
})

test('mutation still triggers the second pass for value writes', () => {
  let visits = 0
  let plugin: Plugin = {
    Declaration(decl) {
      visits += 1
      if (decl.prop === 'color') decl.value = 'red'
    },
    postcssPlugin: 'dispatch-revisit-value'
  }

  let { css } = postcss([plugin]).process('a { color: black }', {
    from: 'revisit.css'
  })

  is(visits, 2)
  is(css, 'a { color: red }')
})

test('renaming a prop re-dispatches the new filtered event on the second pass', () => {
  let colorEvents = 0
  let backgroundEvents = 0
  let renamePlugin: Plugin = {
    Declaration(decl) {
      if (decl.prop === 'color' && decl.value === 'black') {
        decl.prop = 'background'
        decl.value = 'black'
      }
    },
    postcssPlugin: 'dispatch-rename-prop',
  }
  let filterPlugin: Plugin = {
    Declaration: {
      background() {
        backgroundEvents += 1
      },
      color() {
        colorEvents += 1
      }
    },
    postcssPlugin: 'dispatch-rename-filter'
  }

  let { css } = postcss([renamePlugin, filterPlugin]).process(
    'a { color: black }',
    { from: 'rename.css' }
  )

  is(colorEvents >= 1, true)
  is(backgroundEvents, 1)
  is(css, 'a { background: black }')
})

test('compiled plans dispatch every repeated filtered kind', () => {
  let colorCount = 0
  let marginCount = 0
  let declCount = 0
  let rules = 0
  let blocks: string[] = []
  for (let i = 0; i < 500; i += 1) {
    blocks.push(`.a${i} { color: red; margin: 0; padding: 1px }`)
  }
  let countPlugin: Plugin = {
    Declaration() {
      declCount += 1
    },
    postcssPlugin: 'dispatch-many-count',
    Rule() {
      rules += 1
    }
  }
  let filterPlugin: Plugin = {
    Declaration: {
      color() {
        colorCount += 1
      },
      margin() {
        marginCount += 1
      }
    },
    postcssPlugin: 'dispatch-many-filter'
  }

  postcss([countPlugin, filterPlugin])
    .process(blocks.join('\n'), { from: 'many.css' })
    .css

  is(rules, 500)
  is(declCount, 1500)
  is(colorCount, 500)
  is(marginCount, 500)
})

test('sync and async dispatch keep the same event order', async () => {
  let syncOrder: string[] = []
  let asyncOrder: string[] = []
  let syncPlugin: Plugin = {
    Declaration(decl) {
      syncOrder.push(`decl ${decl.prop}`)
    },
    DeclarationExit(decl) {
      syncOrder.push(`exit ${decl.prop}`)
    },
    postcssPlugin: 'dispatch-sync-order'
  }
  let asyncPlugin: Plugin = {
    Declaration(decl) {
      asyncOrder.push(`decl ${decl.prop}`)
    },
    DeclarationExit(decl) {
      asyncOrder.push(`exit ${decl.prop}`)
    },
    postcssPlugin: 'dispatch-async-order'
  }

  let css = 'a { color: red; margin: 0 }'
  postcss([syncPlugin]).process(css, { from: 'order.css' }).css
  await postcss([asyncPlugin]).process(css, { from: 'order.css' }).async()

  equal(asyncOrder, syncOrder)
  equal(syncOrder, ['decl color', 'exit color', 'decl margin', 'exit margin'])
})

test.run()
