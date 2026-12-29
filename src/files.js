import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, posix } from 'node:path'
import { gunzipSync } from 'node:zlib'

/** The files of a .tgz, as a map from path to bytes. */
export function untar(tgz) {
  const tar = gunzipSync(tgz)
  const files = new Map()
  let long
  for (let at = 0; at + 512 <= tar.length; ) {
    const text = (from, size) => tar.toString('utf8', at + from, at + from + size).replace(/\0.*$/s, '')
    const name = text(0, 100)
    if (!name && !tar[at]) break
    const size = parseInt(text(124, 12).trim() || '0', 8)
    const type = String.fromCharCode(tar[at + 156])
    const body = tar.subarray(at + 512, at + 512 + size)
    if (type === 'x' || type === 'L') long = type === 'L' ? body.toString().replace(/\0.*$/s, '') : (/\d+ path=(.*)\n/.exec(body.toString())?.[1] ?? long)
    else {
      const prefix = text(257, 5) === 'ustar' ? text(345, 155) : ''
      const path = long ?? (prefix ? `${prefix}/${name}` : name)
      // Everything sits in one folder, mostly called "package".
      if (type === '0' || type === '\0') files.set(posix.normalize(path).split('/').slice(1).join('/'), body)
      long = undefined
    }
    at += 512 + Math.ceil(size / 512) * 512
  }
  return { paths: [...files.keys()], read: (p) => files.get(p)?.toString('utf8') }
}

export function folder(dir) {
  const paths = []
  const walk = (sub, depth) => {
    for (const e of readdirSync(join(dir, sub), { withFileTypes: true })) {
      if (e.name === 'node_modules') continue
      const path = sub ? `${sub}/${e.name}` : e.name
      if (e.isDirectory()) depth < 12 && walk(path, depth + 1)
      else paths.push(path)
    }
  }
  walk('', 0)
  return { paths, read: (p) => (paths.includes(p) ? readFileSync(join(dir, p), 'utf8') : undefined) }
}

/** Takes the package from node_modules, or else downloads it and checks it against the lockfile. Nothing is run. */
export async function getFiles(root, p) {
  const dir = join(root, p.path)
  if (existsSync(join(dir, 'package.json')) && JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version === p.version) return folder(dir)
  if (!/^https?:/.test(p.resolved ?? '')) throw new Error('is not in node_modules and the lockfile does not say where it is')
  const r = await fetch(p.resolved).catch((e) => {
    throw new Error(`could not be downloaded (${e.cause?.code ?? e.message})`)
  })
  if (!r.ok) throw new Error(`could not be downloaded (${r.status})`)
  const bytes = Buffer.from(await r.arrayBuffer())
  const [kind, hash] = /^(sha\d+)-(\S+)/.exec(p.integrity ?? '')?.slice(1) ?? []
  if (kind && createHash(kind).update(bytes).digest('base64') !== hash) throw new Error('does not match the lockfile. Do not install it')
  return untar(bytes)
}
