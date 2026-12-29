import { analyse } from './analyse.js'
import { getFiles } from './files.js'
import { readLock } from './lock.js'
export { analyse, readLock }

/** Looks at every install script of a project. Reads them, and never runs them. */
export async function review(root, { onProgress } = {}) {
  const packages = readLock(root)
  const out = []
  const queue = packages.map((p, i) => [p, i])
  const work = async () => {
    for (let next; (next = queue.shift()); ) {
      const [p, i] = next
      try {
        out[i] = { ...p, ...analyse(await getFiles(root, p), p.sisters) }
      } catch (e) {
        out[i] = { ...p, verdict: 'read', why: e.message, scripts: {}, does: [], platforms: [] }
      }
      onProgress?.(p.name)
    }
  }
  await Promise.all(Array.from({ length: 8 }, work))
  return out
}

const nameOf = (key) => (key.indexOf('@', 1) > 0 ? key.slice(0, key.indexOf('@', 1)) : key)

/**
 * The allowScripts setting that npm reads: true for one version, false for a whole package.
 * What a person has decided before stays, only an approval of an old version is replaced.
 */
export function answers(reviewed, before = {}) {
  const out = { ...before }
  for (const name of new Set(reviewed.map((p) => p.name))) {
    if (typeof before[name] === 'boolean') continue
    const list = reviewed.filter((p) => p.name === name)
    const needs = list.filter((p) => p.verdict === 'allow' || p.verdict === 'some')
    const known = Object.keys(before).filter((k) => nameOf(k) === name)
    if (needs.length) {
      for (const k of known) if (before[k] === true) delete out[k]
      for (const p of needs) if (before[`${name}@${p.version}`] !== false) out[`${name}@${p.version}`] = true
    } else if (!known.length && list.every((p) => p.verdict === 'skip')) out[name] = false
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)))
}
