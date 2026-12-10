#!/usr/bin/env node
/**
 * 打包并（可选）发布。
 *
 *   node scripts/release.mjs            # 只打包，产出 release/<name>-<version>.tgz
 *   node scripts/release.mjs --publish  # 打包后 npm publish 并创建 GitHub Release
 *
 * Release 同时上传版本化文件名与固定文件名：固定名配合 releases/latest/download
 * 直链，用户不带版本号就能安装。
 */

import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, readFile, readdir, rename, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'release')

/** Release 里的固定直链名。 */
const ASSET_NAME = 'dsh-stochastic-thinking.tgz'

const publish = process.argv.includes('--publish')

/** Windows 上 npm / gh 是 .cmd，经 cmd.exe 转一次才能直接调用。 */
function run(command, args) {
  const windows = process.platform === 'win32'
  const file = windows ? (process.env.ComSpec ?? 'cmd.exe') : command
  const argv = windows ? ['/d', '/s', '/c', command, ...args] : args
  execFileSync(file, argv, { cwd: root, stdio: 'inherit' })
}

async function main() {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  /** 去掉 scope，得到版本化文件名用的短名。 */
  const base = pkg.name.replace(/^@[^/]+\//, '')

  await rm(outDir, { recursive: true, force: true })
  await mkdir(outDir, { recursive: true })

  // npm pack 先跑 prepack（构建 dist），所以包里一定是新产物。
  run('npm', ['pack', '--pack-destination', outDir])

  const packed = (await readdir(outDir)).find((name) => name.endsWith('.tgz'))
  if (packed === undefined) throw new Error('npm pack did not produce a tarball')

  const versioned = `${base}-${pkg.version}.tgz`
  await rename(join(outDir, packed), join(outDir, versioned))
  await copyFile(join(outDir, versioned), join(outDir, ASSET_NAME))

  console.log(`\npacked: release/${versioned}`)
  console.log(`       release/${ASSET_NAME}`)

  if (!publish) {
    console.log('\ndry run; pass --publish to npm publish and create the GitHub Release')
    return
  }

  run('npm', ['publish', '--access', 'public'])
  run('gh', [
    'release', 'create', `v${pkg.version}`,
    join(outDir, versioned),
    join(outDir, ASSET_NAME),
    '--title', `v${pkg.version}`,
    '--notes', `npm: ${pkg.name}@${pkg.version}`,
  ])
  console.log(`released v${pkg.version}`)
}

await main()
