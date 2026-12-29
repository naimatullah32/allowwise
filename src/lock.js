import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Every package in the lockfile that npm marks as having an install script, with the platform packages it can use. */
export function readLock(root) {
  const file = ['npm-shrinkwrap.json', 'package-lock.json'].map((f) => join(root, f)).find(existsSync)
  if (!file) {
    const other = ['pnpm-lock.yaml', 'yarn.lock', 'bun.lock'].find((f) => existsSync(join(root, f)))
    throw new Error(other ? `This project uses ${other}. AllowWise reads package-lock.json, because allowScripts is a setting of npm.` : 'There is no package-lock.json here. Run npm install first.')
  }
  const all = JSON.parse(readFileSync(file, 'utf8')).packages
  if (!all) throw new Error('This package-lock.json is from npm 6 or older. Run npm install once with a newer npm.')
  /** Node looks inside the package first, and then one folder up at a time. */
  const find = (from, name) => {
    const parts = from.split('/node_modules/')
    for (let n = parts.length; n > 0; n--) {
      const p = all[`${parts.slice(0, n).join('/node_modules/')}/node_modules/${name}`]
      if (p) return { name, ...p }
    }
    return all[`node_modules/${name}`] && { name, ...all[`node_modules/${name}`] }
  }
  const seen = new Map()
  for (const [path, p] of Object.entries(all)) {
    if (!p.hasInstallScript || p.link || !path.includes('node_modules/')) continue
    const name = p.name ?? path.slice(path.lastIndexOf('node_modules/') + 13)
    const key = `${name}@${p.version}`
    if (seen.has(key)) continue
    const sisters = Object.keys(p.optionalDependencies ?? {}).map((n) => find(path, n)).filter(Boolean)
    seen.set(key, { name, version: p.version, path, resolved: p.resolved, integrity: p.integrity, sisters })
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
}
