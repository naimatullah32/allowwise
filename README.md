<p align="center"><img src="docs/logo.svg" width="84" alt=""></p>
<h1 align="center">AllowWise</h1>
<p align="center">npm 12 blocks install scripts. This tells you which ones you really need.</p>
<p align="center"><a href="https://github.com/naimatullah32/allowwise/actions/workflows/test.yml"><img src="https://github.com/naimatullah32/allowwise/actions/workflows/test.yml/badge.svg" alt="tests"></a></p>

Since version 12, npm does not run the install scripts of packages until you approve them. That is good, because this is how most npm malware gets in. But npm only gives you a list of names. So people run `npm install-scripts approve --all`, and are back where they were.

Most of these scripts are not needed. `core-js` prints a message. `bcrypt` brings its binary with it. `esbuild` gets it from a second package. AllowWise reads the scripts, tells you which is which, and writes the answers into `package.json`.

![AllowWise sorts nine packages into needed and not needed](docs/screen.png)

## Use it

You need Node 20.12 or newer, and a `package-lock.json`.

```sh
git clone https://github.com/naimatullah32/allowwise
node allowwise/src/cli.js path/to/your/project          # only look
node allowwise/src/cli.js path/to/your/project --write  # save allowScripts
```

It never runs a script. Packages that are not in `node_modules` are downloaded from the address in your lockfile, and checked against the hash in it.

## The answers

| | In `allowScripts` | Means |
| --- | --- | --- |
| **Not needed** | `"core-js": false` | Works without it on Linux, Alpine, Mac and Windows |
| **Needed** | `"canvas@3.2.5": true` | Builds or downloads something. Also if that is so on only one of these systems, and it says which |
| **Read these yourself** | nothing | AllowWise can not tell. npm keeps asking |

What you have already decided is never changed. An approval counts for one version only, so a hacked update has to ask again.

**"Needed" does not mean safe.** It says what the script is for. A script that goes near your tokens and uses the network, or that hides its code, is always left to you.

## How well it works

105 popular packages were installed with npm 12 and their scripts blocked, to see whether they still load or run (Linux x64, Node 22):

| AllowWise said | Packages | Right |
| --- | ---: | ---: |
| Not needed | 31 | 31 |
| Needed | 52 | 49 |
| Needed on some systems | 11 | not counted, only Linux was tried |
| Read these yourself | 11 | 9 of them work without |

The three wrong ones (`diskusage`, `ssh2`, `ttf2woff2`) load without their script and would have been approved for nothing.

**These are the same packages that the rules were built with.** Others will do worse. If one is judged wrongly, please [open an issue](https://github.com/naimatullah32/allowwise/issues) with its name.

"Still loads" is also not the same as "everything works". Run your own tests after `--write`.

## What it can not do

- Projects with pnpm, Yarn or Bun, which have settings of their own
- Look into other packages that a script hands its work to. Those are left to you
- A "not needed" is for the package, not for one version, because npm knows no other way. If a later version starts to need its script, npm will not tell you

## Others

[can-i-ignore-scripts](https://github.com/naugtur/can-i-ignore-scripts) has a list of known packages that people keep by hand. [allow-scripts-bot](https://github.com/fernforge/allow-scripts-bot) also writes `allowScripts`, but by well-known names, so it approves `esbuild`, which does not need it. For pnpm and Yarn, and for stricter control, see [LavaMoat](https://github.com/LavaMoat/LavaMoat).

MIT licence.
