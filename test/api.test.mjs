// Run with: npm test
import assert from 'node:assert/strict'
import { makeApi, resolve } from '../src/api-core.mjs'

// In-memory stand-in for a Netlify Blobs store
function memStore() {
  const m = new Map()
  return {
    async get(k, o) { const v = m.get(k); if (!v) return null; return o?.type === 'json' ? JSON.parse(v.data) : v.data },
    async getWithMetadata(k) { const v = m.get(k); return v ? { data: v.data, metadata: v.metadata } : null },
    async setJSON(k, val) { m.set(k, { data: JSON.stringify(val) }) },
    async set(k, data, o) { m.set(k, { data, metadata: o?.metadata }) },
    async delete(k) { m.delete(k) },
    async list({ prefix = '' } = {}) { return { blobs: [...m.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) } },
  }
}

const api = makeApi({ tvs: memStore(), images: memStore(), password: 'secret' })
const call = (method, path, { body, key, type } = {}) =>
  api(new Request('https://x.test' + path, {
    method, body,
    headers: { ...(key ? { 'x-panel-key': key } : {}), ...(type ? { 'content-type': type } : {}) },
  }))

let r = await call('POST', '/api/login', { key: 'nope' })
assert.equal(r.status, 401)
r = await call('POST', '/api/login', { key: 'secret' })
assert.equal(r.status, 200)

r = await call('GET', '/api/tvs')
assert.equal(r.status, 401, 'list needs password')

const tv = { id: 'lobby', key: 'k7q2x9ab', name: 'Lobby TV', created: 1, updated: 100, live: { slides: [{ title: 'Now' }] } }
r = await call('PUT', '/api/tvs/lobby', { key: 'secret', body: JSON.stringify(tv) })
assert.equal(r.status, 200)
r = await call('PUT', '/api/tvs/Bad_Id', { key: 'secret', body: JSON.stringify(tv) })
assert.equal(r.status, 400)
r = await call('PUT', '/api/tvs/other', { key: 'secret', body: JSON.stringify(tv) })
assert.equal(r.status, 400, 'id in body must match')

r = await call('GET', '/api/tvs', { key: 'secret' })
assert.deepEqual((await r.json()).map((t) => t.id), ['lobby'])

assert.equal((await call('GET', '/api/screen/lobby')).status, 404, 'address without the key is refused')
assert.equal((await call('GET', '/api/screen/lobby-wrongkey')).status, 404, 'wrong key is refused')
r = await call('GET', '/api/screen/lobby-k7q2x9ab')
let s = await r.json()
assert.equal(s.content.slides[0].title, 'Now')
assert.equal(s.version, 'lobby:100')
assert.equal((await call('GET', '/api/screen/missing')).status, 404)

// Scheduling: a past item wins, a future one waits
const now = Date.now()
const sched = { ...tv, queue: [{ at: now - 1000, content: { slides: [{ title: 'Due' }] } }, { at: now + 60000, content: { slides: [{ title: 'Later' }] } }] }
assert.equal(resolve(sched, now).content.slides[0].title, 'Due')
assert.equal(resolve({ ...tv, queue: [sched.queue[1]] }, now).content.slides[0].title, 'Now')
await call('PUT', '/api/tvs/lobby', { key: 'secret', body: JSON.stringify(sched) })
s = await (await call('GET', '/api/screen/lobby-k7q2x9ab')).json()
assert.equal(s.content.slides[0].title, 'Due')

// Saved designs
assert.deepEqual(await (await call('GET', '/api/designs', { key: 'secret' })).json(), [])
assert.equal((await call('PUT', '/api/designs', { key: 'secret', body: JSON.stringify([{ name: 'Holiday', style: { accent: '#f00' } }]) })).status, 200)
assert.equal((await (await call('GET', '/api/designs', { key: 'secret' })).json())[0].name, 'Holiday')
assert.equal((await call('PUT', '/api/designs', { key: 'secret', body: '[{"name":1}]' })).status, 400)
assert.equal((await call('GET', '/api/designs')).status, 401)

// Repeating schedules are passed to the TV and change the version
const withRep = { ...tv, repeats: [{ id: 'r1', name: 'Menu A', weeks: [1, 3], days: [], content: { slides: [{ title: 'A' }] } }] }
await call('PUT', '/api/tvs/lobby', { key: 'secret', body: JSON.stringify(withRep) })
s = await (await call('GET', '/api/screen/lobby-k7q2x9ab')).json()
assert.equal(s.repeats[0].name, 'Menu A')
assert.match(s.version, /^lobby:100:[a-f0-9]{12}$/)

// Pictures
const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3])
r = await call('POST', '/api/images', { key: 'secret', body: png, type: 'image/png' })
assert.equal(r.status, 200)
const { url } = await r.json()
assert.match(url, /^\/api\/img\/[a-f0-9]{32}$/)
r = await call('GET', url)
assert.equal(r.status, 200)
assert.equal(r.headers.get('content-type'), 'image/png')
assert.deepEqual(new Uint8Array(await r.arrayBuffer()), png)
assert.equal((await call('POST', '/api/images', { key: 'secret', body: png, type: 'text/html' })).status, 415)
assert.equal((await call('POST', '/api/images', { body: png, type: 'image/png' })).status, 401)

r = await call('DELETE', '/api/tvs/lobby', { key: 'secret' })
assert.equal(r.status, 200)
assert.equal((await call('GET', '/api/screen/lobby-k7q2x9ab')).status, 404)

// Lockout after 5 wrong passwords from the same address
const locked = makeApi({ tvs: memStore(), images: memStore(), password: 'secret' })
const tryKey = (k) => locked(new Request('https://x.test/api/login', { method: 'POST', headers: { 'x-panel-key': k, 'x-nf-client-connection-ip': '1.2.3.4' } }))
for (let i = 0; i < 5; i++) assert.equal((await tryKey('bad')).status, 401)
assert.equal((await tryKey('secret')).status, 429, 'locked even with the right password')
const other = await locked(new Request('https://x.test/api/login', { method: 'POST', headers: { 'x-panel-key': 'secret', 'x-nf-client-connection-ip': '5.6.7.8' } }))
assert.equal(other.status, 200, 'other addresses unaffected')

// No password configured: panel calls refuse, TVs still answer
const open = makeApi({ tvs: memStore(), images: memStore(), password: '' })
assert.equal((await open(new Request('https://x.test/api/login', { method: 'POST' }))).status, 500)

console.log('All API tests passed')
