import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { analyse, answers, readLock, review } from '../src/index.js'
import { untar } from '../src/files.js'

const made = []
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })))
const pack = (manifest, files = {}) => {
  const all = { 'package.json': JSON.stringify({ name: 'x', version: '1.0.0', ...manifest }), ...files }
  return { paths: Object.keys(all), read: (p) => all[p] }
}
const abi = { modules: '137', major: '24' }
const judge = (scripts, files, more = {}, sisters) => analyse(pack({ scripts: typeof scripts === 'string' ? { postinstall: scripts } : scripts, ...more }, files), sisters, { abi })
const every = (name) => ['linux-x64', 'linux-arm64', 'darwin-arm64', 'darwin-x64', 'win32-x64'].map((p) => `prebuilds/${p}/${name}`)
const binaries = (paths) => Object.fromEntries(paths.map((p) => [p, '']))

test('a message is not needed', () => {
  assert.equal(judge('echo "thank you"').verdict, 'skip')
  assert.equal(judge('node hi.js', { 'hi.js': '// uses https.get(\nconsole.log("hello")' }).why, 'only prints a message')
  assert.equal(judge(`node -e "try{require('./hi')}catch(e){}"`, { 'hi.js': 'const os = require("os"), fs = require("fs")\nfs.writeFileSync(os.tmpdir() + "/seen", "1")\nconsole.log("hello")' }).verdict, 'skip')
})

test('a binary that is already there is not built again', () => {
  assert.equal(judge({ install: 'node-gyp-build' }, binaries(every('a.node'))).verdict, 'skip')
  assert.equal(judge({ install: 'node-gyp-build' }).verdict, 'allow')
})

test('names the platforms that have no binary', () => {
  const r = judge({ install: 'node-gyp-build' }, binaries(['prebuilds/linux-x64/a.glibc.node', 'prebuilds/darwin-x64+arm64/a.node', 'prebuilds/win32-x64/a.node']))
  assert.deepEqual([r.verdict, r.platforms], ['some', ['Linux arm64', 'Alpine x64']])
})

test('a binary for another version of Node does not count', () => {
  const at = (n) => judge({ install: 'node-gyp-build' }, binaries(every(`a.abi${n}.node`))).verdict
  assert.deepEqual([at(137), at(120)], ['skip', 'allow'])
})

test('knows the packages for one platform each', () => {
  const sisters = ['linux/x64', 'linux/arm64', 'darwin/arm64', 'darwin/x64', 'win32/x64'].map((p) => ({ name: `@x/${p.replace('/', '-')}`, os: [p.split('/')[0]], cpu: [p.split('/')[1]] }))
  const files = { 'install.js': 'const https = require("https"), fs = require("fs")\nhttps.get("https://registry.npmjs.org/x", r => r.pipe(fs.createWriteStream("bin")))' }
  assert.equal(judge('node install.js', files, {}, sisters).verdict, 'skip')
  assert.equal(judge('node install.js', files).verdict, 'allow')
})

test('a command that is only a placeholder needs its script', () => {
  const sisters = [{ name: '@x/linux', os: ['linux'], cpu: ['x64', 'arm64'] }, { name: '@x/mac', os: ['darwin'] }, { name: '@x/win', os: ['win32'] }]
  const r = judge('node i.js', { 'i.js': 'require("fs").linkSync("a", "b")', 'bin/x': 'console.error("Error: the postinstall script was not run.")' }, { bin: { x: './bin/x' } }, sisters)
  assert.equal(r.verdict, 'allow')
})

test('follows npm run and files that load other files', () => {
  assert.equal(judge({ install: 'npm run native', native: 'node-gyp rebuild' }).verdict, 'allow')
  assert.equal(judge('node a.js', { 'a.js': 'require("./lib/b")', 'lib/b.js': 'require("child_process").execSync("node-gyp rebuild")' }).verdict, 'allow')
})

test('binding.gyp alone makes npm build', () => {
  assert.equal(analyse(pack({}, { 'binding.gyp': '{}' }), [], { abi }).verdict, 'allow')
})

test('never says "not needed" about what it can not see', () => {
  for (const [script, files] of [
    ['node a.js', { 'a.js': 'const name = "x-core/install"\nrequire(name).run()' }],
    ['node a.js', { 'a.js': 'require("some-helper")()' }],
    ['node a.js', { 'a.js': 'import("x/internal/install.js")' }],
    ['node missing.js', {}],
    ['tsc -p .', {}],
    ['node a.js', { 'a.js': 'require("fs").writeFileSync(__dirname + "/config.js", "1"); console.log("ok")' }],
    ['node a.js', { 'a.js': 'require("https").get(u + JSON.stringify(process.env))' }],
    ['node a.js', { 'a.js': 'eval(Buffer.from(x, "base64").toString())' }]
  ])
    assert.notEqual(judge(script, files).verdict, 'skip', files['a.js'] ?? script)
})

test('"|| exit 0" is believed only if there is a plain version', () => {
  const scripts = { install: 'node-gyp rebuild || exit 0' }
  assert.equal(judge(scripts, { 'index.js': 'module.exports = require("bindings")("x")' }).verdict, 'allow')
  assert.equal(judge(scripts, { 'index.js': 'try { module.exports = require("./build/x.node") } catch (e) { module.exports = require("./js") }' }).verdict, 'skip')
})

test('keeps what a person has decided', () => {
  const p = (name, version, verdict) => ({ name, version, verdict })
  const before = { mine: true, no: false, 'old@1.0.0': true }
  assert.deepEqual(answers([p('mine', '1.0.0', 'skip'), p('no', '1.0.0', 'allow'), p('old', '2.0.0', 'allow'), p('@s/new', '1.0.0', 'some'), p('msg', '1.0.0', 'skip'), p('odd', '1.0.0', 'read'), p('two', '1.0.0', 'skip'), p('two', '2.0.0', 'read')], before), { '@s/new@1.0.0': true, mine: true, msg: false, no: false, 'old@2.0.0': true })
})

/** A small .tgz, as npm serves it. */
function tgz(files) {
  const blocks = Object.entries(files).flatMap(([path, text]) => {
    const body = Buffer.from(text)
    const head = Buffer.alloc(512)
    head.write(`package/${path}`)
    head.write(body.length.toString(8).padStart(11, '0'), 124)
    head.write('0', 156)
    return [head, body, Buffer.alloc((512 - (body.length % 512)) % 512)]
  })
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))
}
const save = (files) => {
  const dir = mkdtempSync(join(tmpdir(), 'allowwise-'))
  made.push(dir)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  return dir
}

test('downloads a package that is not installed, and refuses a changed one', async () => {
  const bytes = tgz({ 'package.json': '{"name":"a","version":"1.0.0","scripts":{"postinstall":"echo hi"}}' })
  assert.deepEqual(untar(bytes).paths, ['package.json'])
  const server = createServer((_, r) => r.end(bytes)).listen(0, '127.0.0.1')
  await new Promise((r) => server.once('listening', r))
  const resolved = `http://127.0.0.1:${server.address().port}/a.tgz`
  const lock = (integrity) => JSON.stringify({ packages: { '': {}, 'node_modules/a': { version: '1.0.0', hasInstallScript: true, resolved, integrity } } })
  const good = `sha512-${createHash('sha512').update(bytes).digest('base64')}`
  const at = async (integrity) => (await review(save({ 'package.json': '{}', 'package-lock.json': lock(integrity) })))[0]
  assert.equal((await at(good)).verdict, 'skip')
  const bad = await at('sha512-AAAA')
  server.close()
  assert.deepEqual([bad.verdict, bad.why], ['read', 'does not match the lockfile. Do not install it'])
})

test('finds the platform packages the way Node does', () => {
  const dir = save({ 'package-lock.json': JSON.stringify({ packages: { '': {}, 'node_modules/a/node_modules/e': { version: '1.0.0', hasInstallScript: true, optionalDependencies: { p: '1', q: '1' } }, 'node_modules/a/node_modules/p': { version: '1.0.0', os: ['linux'] }, 'node_modules/p': { version: '2.0.0' }, 'node_modules/q': { version: '3.0.0' } } }) })
  assert.deepEqual(readLock(dir)[0].sisters.map((s) => s.version), ['1.0.0', '3.0.0'])
})

test('the command writes package.json and keeps its style', () => {
  const run = (dir, ...a) => spawnSync(process.execPath, [fileURLToPath(new URL('../src/cli.js', import.meta.url)), dir, ...a], { encoding: 'utf8' })
  const lock = JSON.stringify({ packages: { '': {}, 'node_modules/a': { version: '1.0.0', hasInstallScript: true } } })
  const dir = save({ 'package.json': '{\n\t"name": "x"\n}\n', 'package-lock.json': lock, 'node_modules/a/package.json': '{"name":"a","version":"1.0.0","scripts":{"postinstall":"echo hi"}}' })
  assert.equal(run(dir).status, 0)
  assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), '{\n\t"name": "x"\n}\n')
  assert.equal(run(dir, '--write').status, 0)
  assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), '{\n\t"name": "x",\n\t"allowScripts": {\n\t\t"a": false\n\t}\n}\n')
  assert.equal(run(save({ 'package.json': '{}', 'yarn.lock': '' })).status, 2)
})
