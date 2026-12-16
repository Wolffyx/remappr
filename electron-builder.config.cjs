// pattern-check: skip — build config script loading JSON language list, no abstraction
const path = require('path')
const fs = require('fs')

const languagesFile = path.join(__dirname, 'build', 'electron-languages.json')
const { languages } = JSON.parse(fs.readFileSync(languagesFile, 'utf8'))

if (!Array.isArray(languages) || languages.length === 0) {
    throw new Error(
        `electron-languages.json must contain a non-empty "languages" array (got: ${JSON.stringify(
            languages,
        )})`,
    )
}

// Native-module prebuilds for platforms this build does not target are dead
// weight, and on macOS they break the CI universal-lipo assertion (lipo reads
// non-Mach-O files as "unreadable"). They MUST be excluded from the ONE
// top-level `files` list: electron-builder 26.8.1 resolves a platform-level
// `files` array into a second file matcher that silently drops every
// top-level negation (verified via builder-debug.yml), re-including the whole
// project. The config is a script, so derive the target platform from the CLI
// flag (falling back to the host platform) and compute the excludes here.
const target = process.argv.includes('--mac')
    ? 'darwin'
    : process.argv.includes('--win')
      ? 'win32'
      : process.argv.includes('--linux')
        ? 'linux'
        : process.platform
const foreignPrebuilds = [
    'android',
    'freebsd',
    ...(target === 'darwin'
        ? ['linux', 'win32']
        : target === 'win32'
          ? ['darwin', 'linux']
          : ['darwin', 'win32']),
]

/** @type {import('electron-builder').Configuration} */
// Real code signing turns on when its credentials are in the environment
// (release CI secrets); without them builds stay ad-hoc / unsigned as before.
// macOS: CSC_LINK + CSC_KEY_PASSWORD (Developer ID Application cert) and, to
// notarize, APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID.
// Windows: AZURE_* (Azure Trusted Signing; see winSigning below) or CSC_LINK.
const macDeveloperId = !!process.env.CSC_LINK && !!process.env.APPLE_TEAM_ID
const winAzure = process.env.AZURE_TRUSTED_SIGNING_ENDPOINT
    ? {
          publisherName: process.env.AZURE_PUBLISHER_NAME,
          endpoint: process.env.AZURE_TRUSTED_SIGNING_ENDPOINT,
          certificateProfileName: process.env.AZURE_CERT_PROFILE_NAME,
          codeSigningAccountName: process.env.AZURE_CODE_SIGNING_NAME,
      }
    : null

// The udev rules that let the logged-in user open a Remappr device's control
// interface (and MCUboot's DFU mode) whatever its USB ids, copied from the
// firmware's tools/udev. The installable packages put them where udev reads
// them, which picks them up on the next plug; AppImage and tar.gz cannot.
const udevFiles = [
    `${path.join(__dirname, 'build', 'linux', 'udev', '70-remappr.rules')}=/usr/lib/udev/rules.d/70-remappr.rules`,
    `${path.join(__dirname, 'build', 'linux', 'udev', 'remappr-hid-probe')}=/usr/lib/udev/remappr-hid-probe`,
]

module.exports = {
    appId: 'dev.remappr.app',
    productName: 'Remappr',
    // remappr:// carries the sign-in code back from the browser (main/deep-link.ts).
    // AppImage / tar.gz never register it; the bounce page shows a code to paste.
    protocols: [{ name: 'Remappr', schemes: ['remappr'] }],
    compression: 'maximum',
    electronLanguages: languages,
    removePackageScripts: true,
    removePackageKeywords: true,
    directories: {
        buildResources: 'build',
    },
    files: [
        '!**/.vscode/*',
        '!src/**',
        // Build-time source cache from link-remappr.cjs — contains cloned repos
        // whose committed symlinks dangle outside the app root; packaging them
        // breaks the mac universal asar merge.
        '!.remappr/**',
        '!.claude/**',
        '!.flowpatch/**',
        '!**/.flowpatch/**',
        '!docs/**',
        '!build/**/*.{ts,map}',
        '!scripts/**/*',
        '!**/*.test.{js,jsx,ts,tsx}',
        '!**/*.spec.{js,jsx,ts,tsx}',
        '!**/__tests__/**/*',
        '!**/__mocks__/**/*',
        '!**/*.map',
        '!**/.git/**/*',
        '!**/.github/**/*',
        '!**/coverage/**/*',
        '!**/docs/**/*',
        '!electron.vite.config.{js,ts,mjs,cjs}',
        '!vite.config.{js,ts,mjs,cjs}',
        '!vitest.config.{js,ts,mjs,cjs}',
        '!eslint.config.{js,mjs,cjs}',
        '!{.eslintcache,eslint.config.mjs,.prettierignore,.prettierrc.yaml,dev-app-update.yml,CHANGELOG.md,README.md,LICENSE,LICENSE.md}',
        '!{.env,.env.*,.npmrc,pnpm-lock.yaml,bun.lockb,yarn.lock,package-lock.json}',
        '!{tsconfig.json,tsconfig.node.json,tsconfig.web.json}',
        '!release.config.json',
        '!.release-manifest.json',
        '!build/electron-languages.json',
        // Size trimming — none of these are needed at runtime.
        '!**/*.{md,markdown,mkd}',
        '!**/*.d.ts',
        '!**/*.{ts,tsx,flow}',
        '!**/*.{h,hpp,c,cc,cpp,gyp,gypi,o,obj}',
        '!**/{LICENSE,LICENSE.txt,LICENCE,NOTICE,AUTHORS,CHANGELOG,HISTORY}*',
        '!**/{test,tests,__tests__,spec,powered-test,example,examples,demo,doc,docs}/**',
        '!**/{.editorconfig,.eslintrc*,.prettierrc*,.npmignore,.travis.yml,.gitattributes,tsconfig*.json,.nycrc,karma.conf.js}',
        '!**/{.github,.idea,.vscode}/**',
        '!**/*.{ts.map,js.map,css.map}',
        ...foreignPrebuilds.map((p) => `!**/prebuilds/*${p}*/**`),
    ],
    asarUnpack: ['resources/**'],
    win: {
        executableName: 'app',
        ...(winAzure ? { azureSignOptions: winAzure } : {}),
    },
    nsis: {
        artifactName: '${name}-electron-${version}-setup.${ext}',
        shortcutName: '${productName}',
        uninstallDisplayName: '${productName}',
        createDesktopShortcut: 'always',
    },
    mac: {
        // Canonical icon source is the 1024x1024 resources/icon.png;
        // electron-builder generates the full multi-size .icns from it at build
        // time. (The committed build/icon.icns only held a single 512px slice,
        // which macOS renders as a generic icon.)
        icon: 'resources/icon.png',
        // Ship a single universal (x64 + arm64) build so the DMG runs on both
        // Intel and Apple Silicon Macs. Release CI runs on one `macos-latest`
        // (Apple Silicon) runner, so without an explicit arch electron-builder
        // defaults to an arm64-only app that Intel Macs reject with
        // "not supported on this Mac". A Developer ID build also ships a zip:
        // Squirrel.Mac (electron-updater, src/main/updates.ts) installs from
        // it. Ad-hoc builds only notify, so they ship the dmg alone.
        target: [
            { target: 'dmg', arch: ['universal'] },
            ...(macDeveloperId ? [{ target: 'zip', arch: ['universal'] }] : []),
        ],
        // node-hid bundles prebuilt single-arch darwin binaries
        // (prebuilds/HID-darwin-{x64,arm64}/*.node) that are byte-identical in
        // the x64 and arm64 single-arch builds. @electron/universal refuses to
        // merge a Mach-O file that is identical in both unless it is declared
        // here — they are correct as-is (the arch-appropriate prebuild loads at
        // runtime). Files that genuinely differ per arch (node-hid's rebuilt
        // build/Release/HID.node) are still lipo-merged into a fat binary; this
        // rule only whitelists the identical-in-both case, so it can't mask a
        // broken single-arch merge of the real runtime binary.
        x64ArchFiles:
            '**/node_modules/{node-hid,@serialport/bindings-cpp}/**/*.node',
        // Ad-hoc code signature ('-'). We have no Apple Developer ID (this is an
        // open-source project), but macOS 15's TCC subsystem SIGABRTs an
        // *unsigned* app the moment it touches Bluetooth (CoreBluetooth) — the
        // renderer auto-scans BLE ~0.5s after load, so an unsigned build crashes
        // ~6s into every launch despite the NSBluetooth* usage strings. An
        // ad-hoc signature gives the app a stable cdhash so TCC can attribute the
        // Bluetooth grant; verified to stop the crash. It does NOT satisfy
        // Gatekeeper on download (users still right-click → Open once, or run
        // `xattr -dr com.apple.quarantine`), which only Developer ID +
        // notarization removes.
        // With a Developer ID in the environment, sign for real (identity
        // picked from CSC_LINK), under the hardened runtime, and notarize.
        identity: macDeveloperId ? undefined : '-',
        // hardenedRuntime is only needed for notarization (which requires a
        // Developer ID we don't have). With ad-hoc signing it forces library
        // validation, which would reject our own non-Apple-signed native modules
        // and fail launch unless further entitlements are added — so keep it off.
        hardenedRuntime: macDeveloperId,
        entitlements: 'build/entitlements.mac.plist',
        entitlementsInherit: 'build/entitlements.mac.plist',
        extendInfo: {
            NSBluetoothAlwaysUsageDescription:
                'Remappr uses Bluetooth to connect to keyboards over BLE.',
        },
        notarize: macDeveloperId && !!process.env.APPLE_ID,
    },
    dmg: {
        artifactName: '${name}-electron-${version}.${ext}',
        // Without notarization (no Apple Developer ID) Gatekeeper blocks the
        // first launch, and macOS 15 removed the right-click → Open bypass —
        // ship the unblock instructions inside the DMG where the user is
        // already looking.
        contents: [
            { x: 130, y: 220 },
            { x: 410, y: 220, type: 'link', path: '/Applications' },
            {
                x: 270,
                y: 90,
                type: 'file',
                path: path.join(__dirname, 'build', 'how-to-open.html'),
            },
        ],
    },
    linux: {
        target: ['AppImage', 'deb', 'rpm', 'pacman', 'tar.gz'],
        maintainer: 'Wolffyx <wolffyx@wolffyx.com>',
        category: 'Utility',
        // Applies only to the tar.gz archive — every other linux target has its
        // own artifactName below, which takes precedence. Without this the
        // tarball falls back to electron-builder's `${name}-${version}.${ext}`
        // default (`remappr-0.0.16.tar.gz`): no platform marker at all, and it
        // sorts first in the GitHub release asset list, so Mac users grab it,
        // extract a Linux ELF binary, and get "this application is not
        // supported on this type of Mac". The `-linux` suffix removes the trap.
        artifactName: '${name}-electron-${version}-linux.${ext}',
    },
    appImage: {
        artifactName: '${name}-electron-${version}.${ext}',
    },
    deb: {
        artifactName: '${name}-electron-${version}.${ext}',
        fpm: udevFiles,
    },
    rpm: {
        artifactName: '${name}-electron-${version}.${ext}',
        fpm: udevFiles,
    },
    pacman: {
        artifactName: '${name}-electron-${version}.${ext}',
        fpm: udevFiles,
    },
    // Electron fuses: no running the binary as plain Node, no NODE_OPTIONS or
    // --inspect, the app only loads from its (integrity-checked) ASAR, cookies
    // are encrypted, and file:// pages get no extra privileges (the packaged
    // renderer is served over app://, see src/main/app-scheme.ts).
    electronFuses: {
        runAsNode: false,
        enableCookieEncryption: true,
        enableNodeOptionsEnvironmentVariable: false,
        enableNodeCliInspectArguments: false,
        enableEmbeddedAsarIntegrityValidation: true,
        onlyLoadAppFromAsar: true,
        grantFileProtocolExtraPrivileges: false,
    },
    npmRebuild: true,
    afterPack: path.join(__dirname, 'build', 'afterPack.cjs'),
    // Where electron-updater looks (src/main/updates.ts): this repo's GitHub
    // releases. It makes electron-builder write app-update.yml into the app
    // and latest*.yml (+ .blockmap) beside the installers; build-release.yml
    // uploads them (`--publish never`: CI uploads, not electron-builder).
    publish: [{ provider: 'github', owner: 'Wolffyx', repo: 'remappr' }],
}
