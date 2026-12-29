#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs, styleText } from 'node:util'
import { answers, review } from './index.js'

const HELP = `allowwise tells you which install scripts npm 12 has to run, and which it does not

  allowwise [folder]

  --write        save the answers as allowScripts in package.json
  --json         print everything as JSON
  --help

It reads the scripts and never runs them. Packages that are not in node_modules
are downloaded from the address in your lockfile and checked against it.
Exit code 1 means that there are scripts you have to read yourself.`

const fail = (message) => {
  console.error(message)
  process.exit(2)
}
let args
try {
  args = parseArgs({ allowPositionals: true, options: { write: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } })
} catch (e) {
  fail(e.message)
}
const { values, positionals } = args
if (values.help) {
  console.log(HELP)
  process.exit(0)
}
const root = positionals[0] ?? '.'
const file = join(root, 'package.json')
if (!existsSync(file)) fail(`There is no package.json in ${root}`)
const reviewed = await review(root).catch((e) => fail(e.message))
const text = readFileSync(file, 'utf8')
const before = JSON.parse(text).allowScripts ?? {}
const after = answers(reviewed, before)

if (values.write) {
  const indent = /^([ \t]+)"/m.exec(text)?.[1] ?? '  '
  const out = JSON.stringify({ ...JSON.parse(text), allowScripts: after }, null, indent)
  writeFileSync(file, (text.includes('\r\n') ? out.replaceAll('\n', '\r\n') : out) + (/\n$/.test(text) ? (text.includes('\r\n') ? '\r\n' : '\n') : ''))
}
const open = reviewed.filter((p) => p.verdict === 'read')
if (values.json) console.log(JSON.stringify({ packages: reviewed.map(({ sisters, ...p }) => p), allowScripts: after }, null, 2))
else {
  const paint = (style, s) => (process.stdout.isTTY || process.env.FORCE_COLOR ? styleText(style, s) : s)
  const n = (list) => list.length
  const of = (...verdicts) => reviewed.filter((p) => verdicts.includes(p.verdict))
  const wide = Math.min(38, Math.max(0, ...reviewed.map((p) => p.name.length + p.version.length + 1)))
  const show = (title, color, list, more) => {
    if (!list.length) return
    console.log(paint(['bold', color], `${title} (${list.length})`))
    for (const p of list) {
      console.log(`  ${`${p.name}@${p.version}`.padEnd(wide)}  ${p.why}`)
      if (more) for (const [k, v] of Object.entries(p.scripts)) console.log(`  ${' '.repeat(wide)}  ${k}: ${v.length > 70 ? `${v.slice(0, 67)}...` : v}`)
    }
    console.log()
  }
  if (!n(reviewed)) console.log('No package in this lockfile has an install script.')
  else {
    console.log(`${n(reviewed)} ${n(reviewed) === 1 ? 'package has' : 'packages have'} an install script.\n`)
    show('Not needed', 'green', of('skip'))
    show('Needed', 'cyan', of('allow', 'some'))
    show('Read these yourself', 'yellow', open, true)
    if (values.write) console.log(`Saved in package.json. ${n(open) ? 'The ones to read yourself were left out, so npm keeps asking about them.' : 'npm will not ask about these again.'}`)
    else console.log(`Run again with --write to save this in package.json.`)
    if (of('allow', 'some').length) console.log('"Needed" says what a script is for, not that it is safe.')
  }
}
process.exitCode = open.length ? 1 : 0
