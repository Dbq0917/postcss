#!/usr/bin/env node
'use strict'
/* eslint-disable no-console */

// Reproducible end-to-end benchmark for the PostCSS visitor plugin chain.
//
// It generates a large stylesheet (default ~150k lines), attaches eight
// object-style visitor plugins covering enter/exit and per-property events,
// and times the whole round (parse + plugin dispatch + stringify). It also
// checks the three dispatch invariants on a small fixture: child events stay
// before parent exit events, a mutation triggers a second pass, and the
// node handed to a visitor is the stable transparent proxy of the AST node.
//
// Run:
//   node --expose-gc benchmark/visitor-chain.cjs
//   CSS_LINES=300000 ROUNDS=15 MUTATE=1 node --expose-gc benchmark/visitor-chain.cjs

let path = require('path')

let root = process.env.PCSS_ROOT || path.resolve(__dirname, '..')
let postcss = require(path.join(root, 'lib/postcss.js'))

const TARGET_LINES = Number(process.env.CSS_LINES || 150000)
const ROUNDS = Number(process.env.ROUNDS || 9)
const MUTATE = process.env.MUTATE === '1'

const DECLARATIONS = [
  'color:#333',
  'margin:0',
  'padding:10px 12px',
  'font-size:14px',
  'background:#ffffff',
  'border:1px solid #eeeeee',
  'border-radius:4px',
  'display:block',
  'position:relative',
  'z-index:1'
]

function buildStylesheet(targetLines) {
  let lines = []
  let count = 0
  let index = 0

  while (count < targetLines) {
    let n = index += 1
    if (n % 25 === 0) {
      lines.push(`@media (min-width: ${320 + (n % 10) * 100}px) {`)
      count += 1
    }
    lines.push(`.page-${n} .card-${n % 50} {`)
    count += 1
    for (let d = 0; d < 8; d += 1) {
      lines.push(`  ${DECLARATIONS[(n + d) % DECLARATIONS.length]};`)
      count += 1
    }
    lines.push('}')
    count += 1
    if (n % 25 === 0) {
      lines.push('}')
      count += 1
    }
    if (n % 17 === 0) {
      lines.push(`/* section marker ${n} */`)
      count += 1
    }
  }

  return lines.join('\n') + '\n'
}

function makePlugins(stats) {
  return [
    {
      postcssPlugin: 'bench-root',
      Root() {
        stats.root += 1
      },
      RootExit() {
        stats.rootExit += 1
      }
    },
    {
      Declaration(decl) {
        if (decl.value && decl.value.indexOf('#') !== -1) stats.colorLike += 1
        if (MUTATE && decl.prop === 'color' && decl.value === '#333') {
          decl.value = '#222222'
        }
      },
      postcssPlugin: 'bench-decl-all'
    },
    {
      Declaration: {
        color(decl) {
          stats.colorFilter += 1
          if (MUTATE && decl.value === '#ffffff') decl.value = '#fafafa'
        }
      },
      postcssPlugin: 'bench-decl-color'
    },
    {
      DeclarationExit(decl) {
        stats.declExit += 1
        if (decl.prop === 'z-index') stats.zindex += 1
      },
      postcssPlugin: 'bench-decl-exit'
    },
    {
      postcssPlugin: 'bench-rule-enter',
      Rule(rule) {
        stats.rules += 1
        stats.selectorChars += rule.selector.length
      }
    },
    {
      postcssPlugin: 'bench-rule-exit',
      RuleExit() {
        stats.ruleExit += 1
      }
    },
    {
      AtRule: {
        '*'() {
          stats.atAll += 1
        },
        media() {
          stats.media += 1
        }
      },
      AtRuleExit() {
        stats.atExit += 1
      },
      postcssPlugin: 'bench-atrule'
    },
    {
      Comment() {
        stats.comments += 1
      },
      Once() {
        stats.once += 1
      },
      postcssPlugin: 'bench-comment-once'
    }
  ]
}

function checkInvariants() {
  let order = []
  let orderPlugin = {
    postcssPlugin: 'bench-order',
    Rule(rule) {
      order.push(`enter:${rule.selector}`)
    },
    RuleExit(rule) {
      order.push(`exit:${rule.selector}`)
    }
  }
  postcss([orderPlugin]).process('a { b { color: red } }', { from: 'fixture.css' }).sync()

  let expectedOrder = [
    'enter:a',
    'enter:b',
    'exit:b',
    'exit:a'
  ]
  if (JSON.stringify(order) !== JSON.stringify(expectedOrder)) {
    throw new Error(`child-before-parent order mismatch: ${order.join(' > ')}`)
  }

  let visits = 0
  let revisitPlugin = {
    Declaration(decl) {
      visits += 1
      if (decl.prop === 'color') decl.value = 'blue'
    },
    postcssPlugin: 'bench-revisit'
  }
  let revisitCss = postcss([revisitPlugin]).process('a { color: red }', { from: 'fixture.css' }).css
  if (visits !== 2) {
    throw new Error(`expected mutated declaration to be revisited twice, got ${visits}`)
  }
  if (!/color:\s*blue/.test(revisitCss)) {
    throw new Error('mutation from the second pass was not serialized')
  }

  let received = null
  let identityPlugin = {
    Once(rootNode) {
      received = rootNode
    },
    postcssPlugin: 'bench-identity',
    Rule(rule) {
      if (!rule.proxyOf || rule.proxyOf.type !== 'rule') {
        throw new Error('visitor node lost its underlying AST node')
      }
      if (rule.proxyOf !== received.first) {
        throw new Error('proxy target is not the original AST node')
      }
    }
  }
  postcss([identityPlugin]).process('a { color: red }', { from: 'fixture.css' }).sync()

  return { identity: true, order: order.length, revisitVisits: visits }
}

function summarize(times) {
  let sorted = times.slice().sort((a, b) => a - b)
  let median = sorted[Math.floor(sorted.length / 2)]
  let mean = times.reduce((sum, value) => sum + value, 0) / times.length
  return {
    meanMs: Number(mean.toFixed(1)),
    medianMs: Number(median.toFixed(1)),
    minMs: Number(sorted[0].toFixed(1))
  }
}

function main() {
  let invariants = checkInvariants()
  let css = buildStylesheet(TARGET_LINES)
  let parsed = postcss.parse(css)
  let nodeCount = 0
  parsed.walk(() => {
    nodeCount += 1
  })

  let peakRss = process.memoryUsage().rss
  let sampler = setInterval(() => {
    let rss = process.memoryUsage().rss
    if (rss > peakRss) peakRss = rss
  }, 2)

  if (global.gc) global.gc()
  let heapBefore = process.memoryUsage().heapUsed
  let times = []
  let stats
  let outputLength = 0

  for (let round = 0; round < ROUNDS; round += 1) {
    stats = {
      atAll: 0,
      atExit: 0,
      colorFilter: 0,
      colorLike: 0,
      comments: 0,
      declExit: 0,
      media: 0,
      once: 0,
      root: 0,
      rootExit: 0,
      ruleExit: 0,
      rules: 0,
      selectorChars: 0,
      zindex: 0
    }
    let plugins = makePlugins(stats)
    let started = process.hrtime()
    let result = postcss(plugins).process(css, { from: 'big-site.css' })
    outputLength = result.css.length
    let elapsed = process.hrtime(started)
    times.push(elapsed[0] * 1000 + elapsed[1] / 1e6)
  }

  clearInterval(sampler)
  if (global.gc) global.gc()
  let memory = process.memoryUsage()
  let timing = summarize(times)

  let report = {
    cssKB: Math.round(css.length / 1024),
    mutate: MUTATE,
    nodeCount,
    outputKB: Math.round(outputLength / 1024),
    root,
    rounds: ROUNDS,
    targetLines: TARGET_LINES,
    ...timing,
    firstMs: Number(times[0].toFixed(1)),
    heapDeltaMB: Number(((memory.heapUsed - heapBefore) / 1048576).toFixed(1)),
    heapUsedMB: Number((memory.heapUsed / 1048576).toFixed(1)),
    invariants,
    peakRssMB: Number((peakRss / 1048576).toFixed(1)),
    rssMB: Number((memory.rss / 1048576).toFixed(1)),
    stats,
    timesMs: times.map(value => Number(value.toFixed(1)))
  }

  console.log(JSON.stringify(report, null, 2))
  console.error(
    `[bench] median ${timing.medianMs} ms (target < 1000 ms); ` +
      `peak RSS ${report.peakRssMB} MB; invariants OK`
  )
}

main()
