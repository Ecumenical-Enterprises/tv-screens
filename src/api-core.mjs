// All server logic for the TV screens. Storage is passed in so it can be tested
// without Netlify.
import { createHash, timingSafeEqual } from 'node:crypto'

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/
const IMG_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const MAX_IMG = 4 * 1024 * 1024
const MAX_TV = 1024 * 1024
const MAX_TRIES = 5
const LOCK_MS = 15 * 60 * 1000

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  })

const sha = (s) => createHash('sha256').update(s).digest()

// What a TV should show right now: the newest scheduled update whose time has
// passed, otherwise its live content.
export function resolve(tv, now = Date.now()) {
  const due = (tv.queue || []).filter((q) => q.at <= now).sort((a, b) => a.at - b.at)
  const last = due[due.length - 1]
  return last
    ? { content: last.content, version: `${tv.id}:${last.at}` }
    : { content: tv.live, version: `${tv.id}:${tv.updated}` }
}

export function makeApi({ tvs, images, password }) {
  const authed = (req) => {
    if (!password) return false
    const given = req.headers.get('x-panel-key') || ''
    return timingSafeEqual(sha(given), sha(password))
  }

  return async function handle(req) {
    const url = new URL(req.url)
    const parts = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean)
    const [route, arg] = parts
    const m = req.method

    try {
      // ---- Public: what the TVs read ----
      if (route === 'screen' && m === 'GET') {
        // The TV's address is <tv-id>-<secret key>, so it can't be guessed
        const code = arg || ''
        if (!/^[a-z0-9][a-z0-9-]{0,70}$/.test(code)) return json({ error: 'Unknown TV' }, 404)
        const cut = code.lastIndexOf('-')
        const id = cut > 0 ? code.slice(0, cut) : code
        const key = cut > 0 ? code.slice(cut + 1) : ''
        let tv = ID.test(id) ? await tvs.get(`tv/${id}`, { type: 'json' }) : null
        if (tv && !(tv.key && timingSafeEqual(sha(key), sha(tv.key)))) tv = null
        if (!tv) return json({ error: 'Unknown TV' }, 404)
        // Repeating schedules are chosen on the TV itself, by its own clock
        const repeats = tv.repeats || []
        const res = resolve(tv)
        const tag = repeats.length ? ':' + createHash('sha256').update(JSON.stringify(repeats)).digest('hex').slice(0, 12) : ''
        return json({ name: tv.name, ...res, version: res.version + tag, repeats })
      }
      if (route === 'img' && m === 'GET') {
        if (!/^[a-f0-9]{32}$/.test(arg || '')) return new Response('Not found', { status: 404 })
        const hit = await images.getWithMetadata(arg, { type: 'arrayBuffer' })
        if (!hit) return new Response('Not found', { status: 404 })
        return new Response(hit.data, {
          headers: {
            'content-type': hit.metadata?.type || 'application/octet-stream',
            'cache-control': 'public, max-age=31536000, immutable',
          },
        })
      }

      // ---- Everything below needs the panel password ----
      if (!password) return json({ error: 'The PANEL_PASSWORD setting is missing in Netlify.' }, 500)
      // Lock out an address for 15 minutes after 5 wrong passwords
      const ip = (req.headers.get('x-nf-client-connection-ip') || 'unknown').replace(/[^0-9a-fA-F.:]/g, '')
      const lockKey = `lock/${ip}`
      const lock = (await tvs.get(lockKey, { type: 'json' })) || { n: 0, at: 0 }
      const now = Date.now()
      if (lock.n >= MAX_TRIES && now - lock.at < LOCK_MS) {
        return json({ error: 'Too many wrong passwords. Try again in 15 minutes.' }, 429)
      }
      if (!authed(req)) {
        const n = now - lock.at < LOCK_MS ? lock.n + 1 : 1
        await tvs.setJSON(lockKey, { n, at: now })
        return json({ error: 'Wrong password' }, 401)
      }
      if (lock.n) await tvs.delete(lockKey)

      if (route === 'login' && m === 'POST') return json({ ok: true })

      if (route === 'tvs' && !arg && m === 'GET') {
        const { blobs } = await tvs.list({ prefix: 'tv/' })
        const all = await Promise.all(blobs.map((b) => tvs.get(b.key, { type: 'json' })))
        return json(all.filter(Boolean).sort((a, b) => (a.created || 0) - (b.created || 0)))
      }

      if (route === 'tvs' && arg) {
        if (!ID.test(arg)) return json({ error: 'TV names can use letters, numbers and dashes' }, 400)
        if (m === 'PUT') {
          const text = await req.text()
          if (text.length > MAX_TV) return json({ error: 'Too much content for one TV' }, 413)
          let tv
          try { tv = JSON.parse(text) } catch { return json({ error: 'Bad data' }, 400) }
          if (!tv || typeof tv !== 'object' || !tv.live || tv.id !== arg) return json({ error: 'Bad data' }, 400)
          await tvs.setJSON(`tv/${arg}`, tv)
          return json({ ok: true })
        }
        if (m === 'DELETE') {
          await tvs.delete(`tv/${arg}`)
          return json({ ok: true })
        }
      }

      // Saved designs are shared by all TVs
      if (route === 'designs' && m === 'GET') {
        return json((await tvs.get('designs', { type: 'json' })) || [])
      }
      if (route === 'designs' && m === 'PUT') {
        const text = await req.text()
        if (text.length > MAX_TV) return json({ error: 'Too many designs' }, 413)
        let list
        try { list = JSON.parse(text) } catch { return json({ error: 'Bad data' }, 400) }
        if (!Array.isArray(list) || !list.every((d) => d && typeof d.name === 'string' && d.style && typeof d.style === 'object')) {
          return json({ error: 'Bad data' }, 400)
        }
        await tvs.setJSON('designs', list)
        return json({ ok: true })
      }

      if (route === 'images' && m === 'POST') {
        const type = (req.headers.get('content-type') || '').split(';')[0].trim()
        if (!IMG_TYPES.includes(type)) return json({ error: 'Pictures must be PNG, JPG, WebP or GIF' }, 415)
        const ab = await req.arrayBuffer()
        const buf = Buffer.from(ab)
        if (!buf.length) return json({ error: 'Empty picture' }, 400)
        if (buf.length > MAX_IMG) return json({ error: 'Picture is too large' }, 413)
        const key = createHash('sha256').update(buf).digest('hex').slice(0, 32)
        await images.set(key, ab, { metadata: { type } })
        return json({ url: `/api/img/${key}` })
      }

      return json({ error: 'Not found' }, 404)
    } catch (e) {
      console.error(e)
      return json({ error: 'Server error' }, 500)
    }
  }
}
