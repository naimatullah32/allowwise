import { isBuiltin } from 'node:module'
import { posix } from 'node:path'

/** Where a team and its servers mostly run. */
export const PLATFORMS = [
  { name: 'Linux x64', os: 'linux', cpu: 'x64', libc: 'glibc' },
  { name: 'Linux arm64', os: 'linux', cpu: 'arm64', libc: 'glibc' },
  { name: 'Alpine x64', os: 'linux', cpu: 'x64', libc: 'musl' },
  { name: 'Mac arm64', os: 'darwin', cpu: 'arm64' },
  { name: 'Mac x64', os: 'darwin', cpu: 'x64' },
  { name: 'Windows x64', os: 'win32', cpu: 'x64' }
]

const allows = (list, value) => !list?.length || (list.some((x) => !x.startsWith('!')) ? list.includes(value) : !list.includes(`!${value}`))
const fits = (p, on) => allows(p.os, on.os) && allows(p.cpu, on.cpu) && (!p.libc?.length || !on.libc || p.libc.includes(on.libc))

/** Comments and long texts can hold any word, so they are taken out before looking at what the code does. */
const bare = (code) => code.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')

const DOES = {
  network: /\bhttps?\.(get|request)\b|require\(\s*['"](node:)?https?['"]\s*\)|from\s*['"](node:)?https?['"]|\bfetch\s*\(|\b(axios|got|undici|node-fetch|follow-redirects|@puppeteer\/browsers|download|bin-wrapper|@electron\/get|node-downloader-helper|extract-zip)\b['"]|\b(curl|wget)\b|registry\.npmjs|\.downloadBrowser|\binstallBrowsers/,
  compile: /node-gyp|\bgyp\b.*rebuild|cmake-js|\bmake\b['"]|prebuild-install|node-pre-gyp|\bcmake\b/,
  run: /child_process|\b(execSync|execFileSync|spawnSync|spawn|execFile|execa)\s*\(/,
  write: /\b(writeFile|writeFileSync|copyFile|copyFileSync|rename|renameSync|linkSync|symlinkSync|chmodSync|chmod|createWriteStream|cpSync|appendFileSync|copy|copySync|outputFile\w*|move|moveSync|ensureDir\w*|mkdir|mkdirSync|unlinkSync|rmSync)\s*\(/,
  print: /console\.(log|warn|info|error)|std(out|err)\.write|\becho\b/,
  secrets: /\.npmrc|\.ssh\b|\.aws\b|id_rsa|\.git-credentials|\bGITHUB_TOKEN\b|\bNPM_TOKEN\b|AWS_SECRET|JSON\.stringify\(\s*process\.env/,
  hidden: /\beval\s*\(\s*(?!['"]require)|new Function\s*\(\s*(?!['"`]return)|Buffer\.from\([^)]{200,}|\\x[0-9a-f]{2}(\\x[0-9a-f]{2}){20}|_0x[0-9a-f]{4,}/
}

/** The code that a script starts, with the files of the package that it loads. */
function codeOf(files, start, seen = new Set(), depth = 0) {
  const find = (p) => [p, `${p}.js`, `${p}.cjs`, `${p}.mjs`, `${p}/index.js`].find((x) => files.paths.includes(x))
  const path = find(posix.normalize(start))
  if (!path || seen.has(path) || seen.size > 40 || depth > 5) return ''
  seen.add(path)
  const code = bare(files.read(path) ?? '')
  const more = [...code.matchAll(/(?:require\(\s*|from\s*|import\s*\(?\s*)['"](\.{1,2}\/[^'"]+)['"]/g)].map(([, p]) => codeOf(files, posix.join(posix.dirname(path), p), seen, depth + 1))
  return [code, ...more].join('\n')
}

/** Packages that the script loads. What those do is not looked at, so nothing good may be claimed about them. */
const helpersOf = (code, own) => [...new Set([...code.matchAll(/(?:require\(\s*|from\s*|import\s*\(?\s*)\\?['"]([^'".\\\s][^'"\\]*)/g)].map(([, n]) => n.split('/').slice(0, n.startsWith('@') ? 2 : 1).join('/')))].filter((n) => /^(@[\w.-]+\/)?[\w.-]+$/.test(n) && !isBuiltin(n) && n !== own)
const FETCHER = /download|browsers|playwright|bin-|fetch|memory-server|electron|install|got|axios|tar|zip|pre-?built/i
const SAVES = /createWriteStream|\.pipe\(|pipeline\(|arrayBuffer|extract|unzip|\buntar|zlib|gunzip|chmod/

const NATIVE = /\.node$/
/** Does the package bring a ready binary for this platform with it? */
function ships(files, on, abi) {
  const fit = files.paths.filter((p) => {
    // prebuilds/linux-x64/x.musl.node, prebuilds/darwin-x64+arm64/x.node, dist/bin/linux-x64-glibc/x.node
    if (!NATIVE.test(p) || /(^|\/)(tests?|deps|examples?)\//.test(p)) return false
    const words = p.toLowerCase().split(/[-+_./]/)
    if (!words.includes(on.os) || !words.includes(on.cpu)) return false
    const libc = words.find((w) => w === 'musl' || w === 'glibc')
    return !libc || !on.libc || libc === on.libc
  })
  // "abi137" and "node-22" mean one version of Node only. Without that it works in all of them.
  const tied = (p) => /\babi(\d+)\b/.exec(p)?.[1] ?? /\/node\/(?:libc-)?(\d{2,3})\b/.exec(p)?.[1] ?? (/-node-([\d.]+)\//.test(p) ? `v${/-node-([\d.]+)\//.exec(p)[1]}` : undefined)
  return fit.some((p) => tied(p) === undefined || tied(p) === abi.modules || tied(p) === `v${abi.major}`)
}
/** A binary beside the code, loaded by its own name, like the one of fsevents. */
const beside = (files) => files.paths.some((p) => NATIVE.test(p) && !p.includes('prebuilds/') && !/(^|\/)(test|deps|example)/.test(p) && files.paths.some((f) => /\.[cm]?js$/.test(f) && !f.includes('/test') && (files.read(f) ?? '').includes(`./${posix.basename(p)}`)))

/** Splits "a && b || c" and follows "npm run x". */
function steps(command, scripts, depth = 0) {
  return command.split(/&&|\|\||;(?![^"]*"[^"]*$)/).map((s) => s.trim()).filter(Boolean).flatMap((s) => {
    const run = /^(?:npm|yarn|pnpm)(?: run)? ([\w:-]+)$/.exec(s)?.[1]
    return run && scripts[run] && depth < 4 ? steps(scripts[run], scripts, depth + 1) : [s]
  })
}

const PREBUILT = /\b(node-gyp-build(-optional-packages)?|pkg-prebuilds-verify|napi-postinstall)\b/
const FETCHED = /\b(prebuild-install|node-pre-gyp|install-from-cache)\b/

/**
 * Says whether a package works when its install scripts do not run.
 * `sisters` are the packages in its optionalDependencies, with the os and cpu that the lockfile gives.
 */
export function analyse(files, sisters = [], { abi = { modules: process.versions.modules, major: process.versions.node.split('.')[0] } } = {}) {
  const manifest = JSON.parse(files.read('package.json'))
  const scripts = manifest.scripts ?? {}
  const own = Object.fromEntries(['preinstall', 'install', 'postinstall'].filter((k) => scripts[k]).map((k) => [k, scripts[k]]))
  if (!own.install && !own.preinstall && files.paths.includes('binding.gyp')) own.install = 'node-gyp rebuild'
  const commands = Object.values(own)
  if (!commands.length) return { verdict: 'skip', why: 'has no install script', scripts: own, does: [], platforms: [] }

  const parts = commands.flatMap((c) => steps(c, scripts))
  let code = ''
  let lost = false
  for (const part of parts) {
    const inline = /^:?;?\s*\(?\s*node (?:-e|--eval) (.+)$/s.exec(part)?.[1]
    if (inline) {
      code += `\n${inline}`
      for (const [, p] of inline.matchAll(/require\(\s*\\?['"](\.[^'"\\]+)/g)) code += codeOf(files, p)
      continue
    }
    const file = /\bnode (?:--?[\w-]+(?:=\S+)? )*((?:\.\/)?[\w@./-]+)/.exec(part)?.[1]
    if (file && !/^-/.test(file)) {
      const found = codeOf(files, file)
      code += `\n${found}`
      if (!found.trim()) lost = true
    } else code += `\n${/^(echo|exit|true|:)\b/.test(part) ? 'echo' : part}`
  }
  const does = Object.keys(DOES).filter((k) => DOES[k].test(code))
  const has = (k) => does.includes(k)
  const base = { scripts: own, does, platforms: [] }
  const all = parts.join(' ')

  if (has('hidden')) return { ...base, verdict: 'read', why: 'has code that is hard to read, which is rare in an honest install script' }
  if (has('secrets') && has('network')) return { ...base, verdict: 'read', why: 'goes near passwords or tokens and uses the network' }

  // Packages for one platform each, that npm installs by itself: @esbuild/linux-x64 and so on.
  const native = sisters.filter((s) => s.os?.length || s.cpu?.length)
  const covered = (on) => native.some((s) => fits(s, on)) || ships(files, on, abi)
  const wants = PLATFORMS.filter((on) => fits(manifest, on))
  const open = wants.filter((on) => !covered(on))
  const builds = has('compile') || PREBUILT.test(all) || FETCHED.test(all)
  const bins = typeof manifest.bin === 'string' ? [manifest.bin] : Object.values(manifest.bin ?? {})
  if (bins.some((p) => /(postinstall|install) script (was not|wasn't|did not|didn't) r[ua]n/i.test(files.read(posix.normalize(p)) ?? ''))) return { ...base, verdict: 'allow', why: 'its command is only a placeholder until the script has put the real program there' }
  const from = native.length ? `its binary comes in a package of its own, like ${(native.find((x) => fits(x, PLATFORMS[0])) ?? native[0]).name}` : 'the binary is already inside the package'
  if (open.length < wants.length) {
    if (!open.length) return { ...base, verdict: 'skip', why: from }
    if (builds || has('network')) return { ...base, verdict: 'some', why: `${from}, but not for ${open.map((o) => o.name).join(', ')}`, platforms: open.map((o) => o.name) }
    return { ...base, verdict: 'skip', why: from }
  }
  const strange = parts.find((p) => !/^(:|\(|\)|true|exit\b|echo\b|node\b|cross-env\b|cd\b)/.test(p) && !PREBUILT.test(p) && !FETCHED.test(p) && !/node-gyp|cmake-js/.test(p))
  if (beside(files)) return { ...base, verdict: 'skip', why: 'the binary is already inside the package' }

  if (builds) {
    // "|| exit 0" says that a failed build is fine. Believe it only if the code has another way.
    const main = codeOf(files, manifest.main ?? 'index.js')
    if (/\|\|\s*(exit 0|true|echo|node )/.test(commands.join(' ')) && /try\s*\{[^}]*(require|bindings|build)[\s\S]{0,400}catch[\s\S]{0,300}(require|=|return)/.test(main)) return { ...base, verdict: 'skip', why: 'has a slower version in plain JavaScript that it falls back to' }
    return { ...base, verdict: 'allow', why: FETCHED.test(all + code) ? 'downloads or builds a binary' : 'compiles a binary' }
  }
  const helpers = helpersOf(code, manifest.name)
  // The name of what it loads is made up while it runs, or is a part of itself that is found through "exports".
  if (!helpers.length && (/(?:\brequire|\bimport)\(\s*[A-Za-z_$`]/.test(code) || new RegExp(`['"]${manifest.name}/`).test(code))) {
    const helper = Object.keys(manifest.dependencies ?? {}).find((d) => /browsers|playwright|memory-server|bin-wrapper|bin-build|downloader|prebuilt/.test(d))
    helpers.push(helper ?? 'code that is chosen while it runs')
  }
  const download = 'downloads a program that it can not work without'
  if (has('network') && has('write') && SAVES.test(code)) return { ...base, verdict: 'allow', why: download }
  if (helpers.length) return helpers.some((h) => FETCHER.test(h)) ? { ...base, verdict: 'allow', why: `${download}, with the help of ${helpers.find((h) => FETCHER.test(h))}` } : { ...base, verdict: 'read', why: `leaves the work to ${helpers.slice(0, 2).join(' and ')}, which this tool does not look into` }
  if (strange) return { ...base, verdict: 'read', why: `runs ${strange.split(' ')[0]}, which this tool does not know` }
  if (lost) return { ...base, verdict: 'read', why: 'starts a file that is not in the package' }
  if (has('network')) {
    if (!has('write') && !has('run')) return { ...base, verdict: 'skip', why: 'only sends something over the network and saves nothing, which is mostly usage counting' }
    return { ...base, verdict: 'read', why: 'uses the network, and it is not clear for what' }
  }
  if (!has('run') && !has('write')) return { ...base, verdict: 'skip', why: has('print') ? 'only prints a message' : 'changes nothing' }
  // core-js notes in the temp folder that you have seen its message.
  if (!has('run') && has('print') && /tmpdir\(\)/.test(code) && !/__dirname|process\.cwd|INIT_CWD/.test(code)) return { ...base, verdict: 'skip', why: 'only prints a message' }
  return { ...base, verdict: 'read', why: `${[has('run') && 'starts other programs', has('write') && 'writes files'].filter(Boolean).join(' and ')}, and this tool can not judge for what` }
}
