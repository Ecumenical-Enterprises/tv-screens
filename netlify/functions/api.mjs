import { getStore } from '@netlify/blobs'
import { makeApi } from '../../src/api-core.mjs'

export default async (req) => {
  const api = makeApi({
    tvs: getStore({ name: 'tvs', consistency: 'strong' }),
    images: getStore({ name: 'images', consistency: 'strong' }),
    password: process.env.PANEL_PASSWORD,
  })
  return api(req)
}

export const config = { path: '/api/*' }
