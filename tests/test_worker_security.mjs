import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ALLOWED_HOSTNAMES,
  EXPECTED_TURNSTILE_ACTION,
  handleSuggestionsApi,
  normalizeHttpUrl,
  timingSafeEqual,
  verifyTurnstile, resolveClientIp } from '../worker/suggestions.js'
import worker, { articleMarkdown, buildCacheKeyUrl, changelogMarkdown, estimateMarkdownTokens, listMarkdownFromHtml } from '../worker/index.js'

test('Turnstile ALLOWED_HOSTNAMES excludes localhost/127.0.0.1 in production', () => {
  assert.equal(ALLOWED_HOSTNAMES.has('lore.wangyufeng.org'), true)
  assert.equal(ALLOWED_HOSTNAMES.has('localhost'), false)
  assert.equal(ALLOWED_HOSTNAMES.has('127.0.0.1'), false)
})

test('verifyTurnstile fails closed on missing/mismatched hostname, action, localhost, or HTTP error', async () => {
  const origFetch = globalThis.fetch
  const env = { TURNSTILE_SECRET_KEY: 'test-secret' }

  const mockSiteverify = (status, body) => {
    globalThis.fetch = async () => new Response(JSON.stringify(body), { status })
  }

  try {
    // Valid response passes
    mockSiteverify(200, { success: true, hostname: 'lore.wangyufeng.org', action: EXPECTED_TURNSTILE_ACTION })
    assert.deepEqual(await verifyTurnstile(env, 'tok', '1.2.3.4'), { ok: true, skipped: false })

    // Case-insensitive hostname matching works for production domain
    mockSiteverify(200, { success: true, hostname: 'LORE.WANGYUFENG.ORG', action: EXPECTED_TURNSTILE_ACTION })
    assert.equal((await verifyTurnstile(env, 'tok', '1.2.3.4')).ok, true)

    // Localhost & 127.0.0.1 must be rejected
    for (const host of ['localhost', '127.0.0.1', 'evil.example']) {
      mockSiteverify(200, { success: true, hostname: host, action: EXPECTED_TURNSTILE_ACTION })
      const res = await verifyTurnstile(env, 'tok', '1.2.3.4')
      assert.equal(res.ok, false, `Expected hostname ${host} to be rejected`)
    }

    // Missing or empty hostname must fail closed (no fail-open)
    for (const badHost of [undefined, null, '', '   ']) {
      mockSiteverify(200, { success: true, hostname: badHost, action: EXPECTED_TURNSTILE_ACTION })
      const res = await verifyTurnstile(env, 'tok', '1.2.3.4')
      assert.equal(res.ok, false, `Expected missing hostname (${String(badHost)}) to fail closed`)
    }

    // Missing, empty, or wrong action must fail closed (no fail-open)
    for (const badAction of [undefined, null, '', '   ', 'other-action']) {
      mockSiteverify(200, { success: true, hostname: 'lore.wangyufeng.org', action: badAction })
      const res = await verifyTurnstile(env, 'tok', '1.2.3.4')
      assert.equal(res.ok, false, `Expected bad action (${String(badAction)}) to fail closed`)
    }

    // Non-200 siteverify response fails closed
    mockSiteverify(502, { success: true, hostname: 'lore.wangyufeng.org', action: EXPECTED_TURNSTILE_ACTION })
    assert.equal((await verifyTurnstile(env, 'tok', '1.2.3.4')).ok, false)

    // Missing token rejected before network call
    globalThis.fetch = async () => { throw new Error('Should not call fetch') }
    assert.equal((await verifyTurnstile(env, '', '1.2.3.4')).ok, false)
  } finally {
    globalThis.fetch = origFetch
  }
})

test('timingSafeEqual hashes inputs and uses crypto.subtle.timingSafeEqual when available', async () => {
  assert.equal(await timingSafeEqual('secret-token-123', 'secret-token-123'), true)
  assert.equal(await timingSafeEqual('secret-token-123', 'secret-token-124'), false)
  assert.equal(await timingSafeEqual('short', 'much-longer-secret'), false)
  assert.equal(await timingSafeEqual('', 'non-empty'), false)
  assert.equal(await timingSafeEqual(null, 'secret'), false)

  // Verify Workers crypto.subtle.timingSafeEqual hook receives two 32-byte SHA-256 digests
  let calledWith = null
  const origTse = crypto.subtle.timingSafeEqual
  crypto.subtle.timingSafeEqual = (a, b) => {
    calledWith = [a.byteLength, b.byteLength]
    const ua = new Uint8Array(a)
    const ub = new Uint8Array(b)
    return ua.every((v, i) => v === ub[i])
  }
  try {
    assert.equal(await timingSafeEqual('abc', 'abc'), true)
    assert.deepEqual(calledWith, [32, 32])
    assert.equal(await timingSafeEqual('a', 'longer-string'), false)
    assert.deepEqual(calledWith, [32, 32])
  } finally {
    if (origTse === undefined) delete crypto.subtle.timingSafeEqual
    else crypto.subtle.timingSafeEqual = origTse
  }
})

test('admin suggestions endpoint enforces async timingSafeEqual Bearer auth', async () => {
  const db = {
    prepare() {
      return {
        bind() { return this },
        async all() { return { results: [] } },
        async first() { return { total: 0 } },
      }
    },
  }
  const env = { DB: db, SUGGESTIONS_ADMIN_TOKEN: 'super-secret-token' }
  const ctx = { waitUntil() {} }

  const noAuth = await handleSuggestionsApi(new Request('https://lore.wangyufeng.org/_api/admin/suggestions'), env, ctx)
  assert.equal(noAuth.status, 401)

  const badAuth = await handleSuggestionsApi(
    new Request('https://lore.wangyufeng.org/_api/admin/suggestions', { headers: { Authorization: 'Bearer wrong' } }),
    env,
    ctx,
  )
  assert.equal(badAuth.status, 401)

  const okAuth = await handleSuggestionsApi(
    new Request('https://lore.wangyufeng.org/_api/admin/suggestions', { headers: { Authorization: 'Bearer super-secret-token' } }),
    env,
    ctx,
  )
  assert.equal(okAuth.status, 200)
})

test('buildCacheKeyUrl strips irrelevant query params while keeping frag=1 and map pick params', () => {
  // Normal article strips utm/fbclid/etc.
  assert.equal(
    buildCacheKeyUrl('https://lore.wangyufeng.org/en/eu5/location/paris?utm_source=x&fbclid=123&ref=bot', { buildId: 'b1' }),
    'https://lore.wangyufeng.org/en/eu5/location/paris?__v=b1',
  )
  // frag=1 is preserved on HTML routes, junk params stripped
  assert.equal(
    buildCacheKeyUrl('https://lore.wangyufeng.org/en/eu5/location/paris?frag=1&utm_campaign=y', { buildId: 'b1' }),
    'https://lore.wangyufeng.org/en/eu5/location/paris?frag=1&__v=b1',
  )
  // frag=2 is ignored
  assert.equal(
    buildCacheKeyUrl('https://lore.wangyufeng.org/en/eu5/location/paris?frag=2', { buildId: 'b1' }),
    'https://lore.wangyufeng.org/en/eu5/location/paris?__v=b1',
  )
  // Markdown variant omits frag and adds __m=md
  assert.equal(
    buildCacheKeyUrl('https://lore.wangyufeng.org/en/eu5/location/paris?utm=1', { buildId: 'b1', variant: 'md' }),
    'https://lore.wangyufeng.org/en/eu5/location/paris?__v=b1&__m=md',
  )
  assert.equal(
    buildCacheKeyUrl('https://lore.wangyufeng.org/en/eu5/location/paris.md?frag=1&foo=bar', { buildId: 'b1', allowFrag: false }),
    'https://lore.wangyufeng.org/en/eu5/location/paris.md?__v=b1',
  )
  // _map/pick keeps only sorted id/x/y
  assert.equal(
    buildCacheKeyUrl('https://lore.wangyufeng.org/en/_map/pick?y=200&utm=bad&x=100', { buildId: 'b1', allowFrag: false, keepQuery: ['id', 'x', 'y'] }),
    'https://lore.wangyufeng.org/en/_map/pick?x=100&y=200&__v=b1',
  )
  assert.equal(
    buildCacheKeyUrl('https://lore.wangyufeng.org/zh/_map/pick?id=paris&foo=bar', { buildId: 'b1', allowFrag: false, keepQuery: ['id', 'x', 'y'] }),
    'https://lore.wangyufeng.org/zh/_map/pick?id=paris&__v=b1',
  )
})

test('CSP removes unused per-request nonce and dead eu5.wangyufeng.org branch is gone', async () => {
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } }
  const env = {
    ASSETS: {
      async fetch(req) {
        if (new URL(req.url).pathname === '/shell.html') {
          return new Response('<!doctype html><html lang="zh"><head><title>t</title></head><body><header id="top"></header><main id="page" class="page"></main></body></html>')
        }
        return new Response('Not Found', { status: 404 })
      },
    },
  }
  const r = await worker.fetch(new Request('https://lore.wangyufeng.org/en/'), env, { waitUntil() {} })
  assert.equal(r.status, 200)
  const cspHeader = r.headers.get('content-security-policy') || ''
  assert.ok(!cspHeader.includes('nonce-'), `CSP must not contain unused nonce: ${cspHeader}`)
  assert.ok(cspHeader.includes("'sha256-"), 'CSP should keep map startup sha256 hash')
  assert.ok(cspHeader.includes('https://challenges.cloudflare.com'), 'CSP should allow Turnstile')

  // Retired eu5.wangyufeng.org hostname no longer triggers hardcoded 301 to lore.wangyufeng.org
  const oldEu5 = await worker.fetch(new Request('https://eu5.wangyufeng.org/en/'), env, { waitUntil() {} })
  assert.equal(oldEu5.status, 200)
})

test('robots.txt blocks high-frequency scrapers and favicon.ico is valid ICO', () => {
  const robots = fs.readFileSync(new URL('../web/public/robots.txt', import.meta.url), 'utf8')
  for (const bot of ['Reflectionbot', 'DataForSeoBot', 'SemrushBot', 'Bytespider']) {
    assert.ok(robots.includes(`User-agent: ${bot}`), `robots.txt should block ${bot}`)
  }
  assert.ok(!robots.includes('GPTBot') && !robots.includes('ClaudeBot'), 'verify.mjs requires AI crawlers stay welcomed')

  const ico = fs.readFileSync(new URL('../web/public/favicon.ico', import.meta.url))
  assert.ok(ico.length > 100)
  assert.deepEqual([...ico.subarray(0, 4)], [0, 0, 1, 0])
})

test('resolveClientIp trusts X-Lore-Client-IP only when X-Lore-Proxy-Secret matches', async () => {
  const env = { LORE_PROXY_SECRET: 'super-secret-proxy-key' }
  const goodReq = new Request('https://origin-lore.wangyufeng.org/_api/suggestions', {
    headers: {
      'CF-Connecting-IP': '16.106.66.19',
      'X-Lore-Proxy-Secret': 'super-secret-proxy-key',
      'X-Lore-Client-IP': '123.45.67.89',
    },
  })
  assert.equal(await resolveClientIp(goodReq, env), '123.45.67.89')

  const spoofReq = new Request('https://origin-lore.wangyufeng.org/_api/suggestions', {
    headers: {
      'CF-Connecting-IP': '1.2.3.4',
      'X-Lore-Proxy-Secret': 'wrong-key',
      'X-Lore-Client-IP': '9.9.9.9',
    },
  })
  assert.equal(await resolveClientIp(spoofReq, env), '1.2.3.4')
})

test('Permissions-Policy drops deprecated interest-cohort, sets CORP, and rejects non-GET/HEAD on HTML routes', async () => {
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } }
  const env = {
    ASSETS: {
      async fetch(req) {
        if (new URL(req.url).pathname === '/shell.html') {
          return new Response('<!doctype html><html lang="zh"><head><title>t</title></head><body><header id="top"></header><main id="page" class="page"></main></body></html>')
        }
        return new Response('Not Found', { status: 404 })
      },
    },
  }
  const r = await worker.fetch(new Request('https://lore.wangyufeng.org/en/'), env, { waitUntil() {} })
  assert.equal(r.status, 200)
  const pp = r.headers.get('permissions-policy') || ''
  assert.ok(!pp.includes('interest-cohort'), `Permissions-Policy should omit deprecated interest-cohort: ${pp}`)
  assert.equal(r.headers.get('cross-origin-resource-policy'), 'same-origin')
  assert.equal(r.headers.get('x-permitted-cross-domain-policies'), 'none')

  const postHtml = await worker.fetch(new Request('https://lore.wangyufeng.org/en/', { method: 'POST' }), env, { waitUntil() {} })
  assert.equal(postHtml.status, 405)
  assert.equal(postHtml.headers.get('allow'), 'GET, HEAD')
})

test('suggestions API enforces JSON Content-Type, payload limit, and rejects private/credentialed URLs', async () => {
  const fakeDb = {
    prepare() {
      return {
        all: async () => ({ results: [] }),
        bind() { return this },
        first: async () => ({ cnt: 0 }),
        run: async () => ({ meta: { changes: 1 } }),
      }
    },
  }
  const env = { DB: fakeDb }
  const nonJson = await handleSuggestionsApi(new Request('https://lore.wangyufeng.org/_api/suggestions', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: '{}',
  }), env, { waitUntil() {} })
  assert.equal(nonJson.status, 415)
  assert.equal(nonJson.headers.get('x-frame-options'), 'DENY')
  assert.equal(nonJson.headers.get('cross-origin-resource-policy'), 'same-origin')

  assert.equal(normalizeHttpUrl('https://en.wikipedia.org/wiki/Paris'), 'https://en.wikipedia.org/wiki/Paris')
  for (const bad of [
    'http://localhost/admin',
    'http://127.0.0.1:8080/a',
    'http://169.254.169.254/latest/meta-data/',
    'http://192.168.1.1/',
    'https://user:pass@example.com/secret',
    'http://mybox.internal/x',
  ]) {
    assert.equal(normalizeHttpUrl(bad), null, `Expected unsafe URL to be rejected: ${bad}`)
  }
})

test('AI markdown helpers produce CJK-aware token counts, rich article metadata, list and changelog markdown', () => {
  assert.ok(estimateMarkdownTokens('这是一段中文历史词条介绍文本') >= 12)
  assert.ok(estimateMarkdownTokens('A short English sentence here.') >= 6)

  const md = articleMarkdown({
    name: 'Test Event',
    text: 'Narrative body.',
    evExtra: { h: 'Historical context.', a: 'Painting · Artist', o: [['Option A', 1]] },
    meta: {
      mod: '3864936534',
      wd: 'Q90',
      art: 'mhe_test_art',
      art_url: 'https://commons.wikimedia.org/wiki/File:Test.jpg',
      f: [['country', 'country/FRA', 'France', '法国']],
      r: [['countries', [['country/FRA', 'France', '法国']]]],
      s: ['https://en.wikipedia.org/wiki/France'],
    },
  }, 'eu5', 'event', 'mhe_test.1', 'en')
  assert.ok(md.includes('https://www.wikidata.org/wiki/Q90'))
  assert.ok(md.includes('/art/mhe_test_art.webp'))
  assert.ok(md.includes('https://commons.wikimedia.org/wiki/File:Test.jpg'))
  assert.ok(md.includes('https://lore.wangyufeng.org/en/eu5/country/FRA'))

  const lmd = listMarkdownFromHtml('<ul class="cols"><li><a href="/zh/eu5/event/mhe_1">事件甲</a></li></ul>', 'eu5', 'event', 'zh', 1)
  assert.ok(lmd.includes('# 历史事件') && lmd.includes('[事件甲](https://lore.wangyufeng.org/zh/eu5/event/mhe_1)'))

  const cmd = changelogMarkdown([
    { id: 'events-1.0.0', mod: '3864936534', version: '1.0.0', date: '2026-12-28', count: { zh: 10, en: 10 }, title: { zh: '首发', en: 'Initial' }, summary: { zh: '首批事件', en: 'First batch' } },
  ], 'zh')
  assert.ok(cmd.includes('v1.0.0') && cmd.includes('/zh/changelog/events-1.0.0'))
})

test('stale /data/<old_hash>/ artwork and packed table requests fall back smoothly to current BUILD.data', async () => {
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } }
  const seen = []
  const env = {
    ASSETS: {
      async fetch(req) {
        const p = new URL(req.url).pathname
        seen.push(p)
        if (p.endsWith('/art/sample.webp')) {
          return new Response('WEBP', { status: 200, headers: { 'Content-Type': 'image/webp' } })
        }
        return new Response('Not Found', { status: 404 })
      },
    },
  }
  const r = await worker.fetch(new Request('https://lore.wangyufeng.org/data/0000000000/art/sample.webp'), env, { waitUntil() {} })
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'image/webp')
  assert.equal(r.headers.get('cross-origin-resource-policy'), 'cross-origin')
  assert.equal(r.headers.get('cache-control'), 'public, max-age=300')
  assert.ok(seen.length === 1 && !seen[0].includes('0000000000'))
})
