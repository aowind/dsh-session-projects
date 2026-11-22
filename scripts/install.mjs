#!/usr/bin/env node
/**
 * Install or uninstall this plugin in one DSH profile.
 *
 * Usage:
 *   node scripts/install.mjs            # install into the desktop profile
 *   node scripts/install.mjs --remove   # uninstall
 *   DSH_HOME=/tmp/dsh-alt-home node scripts/install.mjs --profile desktop
 *
 * The script edits only the profile's package.json (dependency + bundle list),
 * runs the official plugin manager for the package install, and leaves a
 * timestamped backup of package.json next to it.
 */
import { execFileSync } from 'node:child_process'
import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PLUGIN_NAME = 'dsh-session-projects'
const here = dirname(fileURLToPath(import.meta.url))
const packageRoot = resolve(here, '..')

const argv = process.argv.slice(2)
const flag = (name, fallback) => {
  const index = argv.indexOf(name)
  return index >= 0 ? argv[index + 1] : fallback
}
const removing = argv.includes('--remove')
const profile = flag('--profile', 'desktop')
const dshHome = resolve(process.env.DSH_HOME ?? join(homedir(), '.dsh'))
const profileDirectory = join(dshHome, 'profiles', profile)
const manifestPath = join(profileDirectory, 'package.json')

const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
const backup = `${manifestPath}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`
await copyFile(manifestPath, backup)

manifest.dependencies ??= {}
manifest.dsh ??= {}
manifest.dsh.profile ??= {}
const bundles = new Set(manifest.dsh.profile.bundles ?? [])

if (removing) {
  delete manifest.dependencies[PLUGIN_NAME]
  bundles.delete(PLUGIN_NAME)
} else {
  manifest.dependencies[PLUGIN_NAME] = `file:${packageRoot}`
  bundles.add(PLUGIN_NAME)
}
manifest.dsh.profile.bundles = [...bundles]
await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
console.log(`[${PLUGIN_NAME}] profile manifest updated: ${manifestPath}`)
console.log(`[${PLUGIN_NAME}] backup: ${backup}`)
console.log(`[${PLUGIN_NAME}] bundles: ${manifest.dsh.profile.bundles.join(', ')}`)

const pnpmArgs = removing
  ? ['remove', PLUGIN_NAME]
  : ['add', `file:${packageRoot}`]
try {
  execFileSync('dsh', ['plugin', '--profile', profile, ...pnpmArgs], {
    stdio: 'inherit',
    env: { ...process.env, DSH_HOME: dshHome },
    cwd: profileDirectory,
  })
} catch (error) {
  console.error(`[${PLUGIN_NAME}] plugin manager failed: ${String(error?.message ?? error)}`)
  console.error(`[${PLUGIN_NAME}] profile manifest was still updated; restore ${backup} to revert`)
  process.exitCode = 1
}

console.log(`[${PLUGIN_NAME}] restart the app (or reload the profile) to load the host half; the browser half is served from /plugins/${PLUGIN_NAME}/client.js`)
