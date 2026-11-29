// Builds the Dool2 v2 installers. Mac builds are signed with our fixed certificate (DOOL2_MAC_SIGN_IDENTITY), or
// ad-hoc without it (ADR 0028). Mac gets a dmg for first install and a zip (reserved for a later in-app update),
// Windows an installer exe (release: .github/workflows/release.yml).
//
//   pnpm build && pnpm --filter @dool2/desktop package
//
// 1. Bundle the Electron main process (dist/main.js, built by `pnpm build`) into one file with esbuild, so the pnpm
//    workspace links to @dool2/agentd, @dool2/engine, @dool2/browser, @dool2/sandbox and the rest are followed and
//    inlined (the stage folder then needs no node_modules). The QuickJS code sandbox is a single embedded-wasm module,
//    so it bundles in as-is; Dool2's own Chromium is NOT bundled — it is downloaded to the data folder on first use
//    (ADR 0046).
// 2. Gather the bundle with the preload bridge, the renderer the build step produced (build-renderer.mjs: the esbuild
//    renderer bundle + the @dool2/ui assets + index.html/style.css) and the app icons in a dependency-free stage
//    folder (stage/).
// 3. electron-builder makes the Mac dmg / Windows installer → release/
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build as esbuild } from 'esbuild'
import { assertMacArch } from './mac-arch-check.mjs'
import { DISPLAY_NAME } from './region/kr/app-name.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const stage = join(root, 'stage')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const electronVersion = JSON.parse(
  readFileSync(join(root, 'node_modules', 'electron', 'package.json'), 'utf8'),
).version

if (!existsSync(join(root, 'dist', 'main.js'))) {
  console.error('Run pnpm build first')
  process.exit(1)
}
rmSync(stage, { recursive: true, force: true })
mkdirSync(join(stage, 'dist'), { recursive: true })

// For dependencies (cjs) that need require inside the esm bundle
const banner = {
  js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
}
await esbuild({
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  banner,
  logLevel: 'warning',
  entryPoints: [join(root, 'dist', 'main.js')],
  outfile: join(stage, 'dist', 'main.js'),
  external: ['electron'],
})

cpSync(join(root, 'dist', 'preload.cjs'), join(stage, 'dist', 'preload.cjs'))
cpSync(join(root, 'dist', 'renderer'), join(stage, 'dist', 'renderer'), { recursive: true })
cpSync(join(root, 'assets'), join(stage, 'assets'), { recursive: true })
writeFileSync(
  join(stage, 'package.json'),
  JSON.stringify(
    {
      name: 'dool2',
      productName: 'Dool2',
      version: pkg.version,
      description: pkg.description,
      license: 'Apache-2.0',
      author: 'dool2 contributors',
      type: 'module',
      main: 'dist/main.js',
    },
    null,
    2,
  ),
)

// Mac chip: this Mac by default, DOOL2_ARCH for the other one (the Intel build machine's dmg tool is broken, so the
// Apple silicon machine builds both, 11-23)
const MAC_ARCH = (process.env.DOOL2_ARCH ?? process.arch) === 'arm64' ? 'arm64' : 'x64'
// DOOL2_DMG=hdiutil: electron-builder's dmg tool (dmgbuild) breaks on Intel build machines (struct.error, 11-23),
// so there the dmg is made with macOS's own hdiutil from the signed app instead. Used when releases build on Intel
// runners because Apple silicon runners get no capacity (11-23 to 11-24: a full day of cancelled jobs)
const HDIUTIL_DMG = process.platform === 'darwin' && process.env.DOOL2_DMG === 'hdiutil'
const { build } = await import('electron-builder')
await build({
  projectDir: root,
  config: {
    appId: 'com.dool2.desktop',
    // Keep the internal name in Latin letters. With a Korean name macOS cannot find the Electron helper
    // ("<name> Helper") and the app dies at launch (SIGTRAP, measured 2026-11-14). The display name is set below
    productName: 'Dool2',
    executableName: 'dool2',
    // Placeholders electron-builder fills in, so a plain string
    // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder placeholders
    artifactName: 'dool2-${version}-${os}-${arch}.${ext}',
    electronVersion,
    directories: { app: 'stage', output: 'release' },
    // Only the bundles. No node_modules at all (everything is inlined into the esbuild bundle above)
    files: ['**/*', '!**/node_modules/**'],
    // Re-sign the whole app. Electron's default signature leaves the bundle unsealed, so macOS does not recognize the
    // app and Accessibility / Screen Recording permissions do not take effect even when turned on (measured). Releases
    // use our fixed certificate: macOS sees each version as the same app, so permissions and the vault (keychain)
    // carry over. Ad-hoc (-) changes the fingerprint every build, so permissions reset on every update (ADR 0028)
    afterPack: async (ctx) => {
      if (ctx.electronPlatformName !== 'darwin') return
      const appPath = join(ctx.appOutDir, `${ctx.packager.appInfo.productFilename}.app`)
      // Every program in the app must be for MAC_ARCH, or macOS warns Apple silicon users about Intel apps (0.4.5)
      assertMacArch(appPath, MAC_ARCH)
      const identity = process.env.DOOL2_MAC_SIGN_IDENTITY || '-'
      const keychain = process.env.DOOL2_MAC_SIGN_KEYCHAIN
      execFileSync(
        'codesign',
        ['--force', '--deep', '--sign', identity, ...(keychain ? ['--keychain', keychain] : []), appPath],
        { stdio: 'inherit' },
      )
    },
    icon: 'assets/icon.png',
    mac: {
      category: 'public.app-category.productivity',
      extendInfo: {
        CFBundleDisplayName: DISPLAY_NAME,
        LSApplicationCategoryType: 'public.app-category.productivity',
      },
      // dmg for first install, zip reserved for a later in-app update (ADR 0028)
      target: (HDIUTIL_DMG ? ['zip'] : ['dmg', 'zip']).map((target) => ({
        target,
        arch: [MAC_ARCH],
      })),
      // electron-builder signing is off (no Apple developer certificate). afterPack above signs
      identity: null,
    },
    dmg: { title: DISPLAY_NAME },
    win: { target: [{ target: 'nsis', arch: ['x64'] }] },
    nsis: { oneClick: true, perMachine: false, shortcutName: DISPLAY_NAME },
    publish: null,
  },
})
if (HDIUTIL_DMG) {
  // The app electron-builder left in release/mac (x64) or release/mac-arm64, already signed by afterPack
  const appDir = join(root, 'release', MAC_ARCH === 'arm64' ? 'mac-arm64' : 'mac')
  const app = readdirSync(appDir).find((f) => f.endsWith('.app'))
  if (!app) throw new Error(`No app in ${appDir}`)
  const src = join(root, 'release', `dmg-src-${MAC_ARCH}`)
  rmSync(src, { recursive: true, force: true })
  mkdirSync(src, { recursive: true })
  // ditto keeps the signature, symlinks and extended attributes
  execFileSync('ditto', [join(appDir, app), join(src, app)], { stdio: 'inherit' })
  symlinkSync('/Applications', join(src, 'Applications'))
  const dmg = join(root, 'release', `dool2-${pkg.version}-mac-${MAC_ARCH}.dmg`)
  execFileSync(
    'hdiutil',
    ['create', '-volname', DISPLAY_NAME, '-srcfolder', src, '-ov', '-format', 'UDZO', dmg],
    { stdio: 'inherit' },
  )
  rmSync(src, { recursive: true, force: true })
}
console.log('Built installers: apps/desktop/release/')
