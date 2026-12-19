// pattern-check: skip — unit test with electron and the secret store faked, real temp folders
import { execFileSync } from 'node:child_process'
import {
    mkdirSync,
    mkdtempSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs'
import { readFile as readFs } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IpcChannels } from '../shared/ipc-types'

type Handler = (...args: unknown[]) => unknown

const h = vi.hoisted(() => ({
    ipc: new Map<string, (...args: unknown[]) => unknown>(),
    secrets: new Map<string, string>(),
    userData: '',
    picked: null as string | null,
    fetches: [] as { url: string; init: RequestInit }[],
}))

vi.mock('electron', () => ({
    app: { getPath: () => h.userData },
    dialog: {
        showOpenDialog: async () =>
            h.picked
                ? { canceled: false, filePaths: [h.picked] }
                : { canceled: true, filePaths: [] },
    },
    ipcMain: {
        handle: (channel: string, fn: Handler) => h.ipc.set(channel, fn),
    },
}))
vi.mock('./secret-store', () => ({
    MAIN_ONLY_PREFIX: 'board-source:',
    getStoredSecret: (k: string) => h.secrets.get(k) ?? null,
    hasStoredSecret: (k: string) => h.secrets.has(k),
    setStoredSecret: (k: string, v: string) => (h.secrets.set(k, v), true),
    deleteStoredSecret: (k: string) => h.secrets.delete(k),
}))

import {
    listFiles,
    readFile,
    registerBoardSourceHandlers,
    resolveInside,
    syncClone,
    validGitRef,
    validGitUrl,
    writeFile,
} from './board-sources'

registerBoardSourceHandlers()
const call = async (ch: string, arg?: unknown): Promise<unknown> =>
    h.ipc.get(ch)!({}, arg)

let tmp: string
let root: string
let outside: string

beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'board-sources-'))
    root = join(tmp, 'boards')
    outside = join(tmp, 'outside')
    h.userData = join(tmp, 'userData')
    mkdirSync(h.userData)
    mkdirSync(join(root, 'controllers', 'nice'), { recursive: true })
    mkdirSync(join(root, '.git'))
    mkdirSync(outside)
    writeFileSync(join(root, 'index.json'), '{}')
    writeFileSync(
        join(root, 'controllers', 'nice', 'controller.json'),
        '{"a":1}',
    )
    writeFileSync(join(root, '.git', 'config'), 'x')
    writeFileSync(join(outside, 'secret.txt'), 'secret')
    symlinkSync(outside, join(root, 'escape'))
    symlinkSync(join(outside, 'secret.txt'), join(root, 'leak.txt'))
    h.secrets.clear()
    h.fetches = []
})

afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
    vi.unstubAllGlobals()
})

describe('path guard', () => {
    it.each([
        '../outside/secret.txt',
        'controllers/../../outside/secret.txt',
        '/etc/passwd',
        '\\\\server\\share',
        'C:\\Windows\\win.ini',
        '.git/config',
        '',
        'a\0b',
    ])('rejects %j', async (p) => {
        await expect(resolveInside(root, p)).rejects.toThrow()
    })

    it('rejects symlinks that leave the root, for reads and writes', async () => {
        await expect(readFile(root, 'leak.txt')).rejects.toThrow(/leaves/)
        await expect(readFile(root, 'escape/secret.txt')).rejects.toThrow(
            /leaves/,
        )
        await expect(writeFile(root, 'escape/new.json', 'x')).rejects.toThrow(
            /leaves/,
        )
        symlinkSync(join(outside, 'none.txt'), join(root, 'dangling.json'))
        await expect(writeFile(root, 'dangling.json', 'x')).rejects.toThrow()
    })
})

describe('folder files', () => {
    it('lists files without .git or symlinks', async () => {
        expect(await listFiles(root)).toEqual([
            'controllers/nice/controller.json',
            'index.json',
        ])
    })

    it('reads and writes inside the root', async () => {
        expect(await readFile(root, 'controllers/nice/controller.json')).toBe(
            '{"a":1}',
        )
        await writeFile(root, 'devices/acme/kb/device.json', '{"d":1}')
        expect(
            await readFs(join(root, 'devices/acme/kb/device.json'), 'utf8'),
        ).toBe('{"d":1}')
    })

    it('serves only folders picked through the dialog', async () => {
        await expect(
            call(IpcChannels.BOARD_SOURCE_FOLDER_LIST, { root }),
        ).rejects.toThrow(/not picked/)
        h.picked = root
        expect(await call(IpcChannels.BOARD_SOURCE_PICK_FOLDER)).toBe(root)
        expect(
            await call(IpcChannels.BOARD_SOURCE_FOLDER_READ, {
                root,
                path: 'index.json',
            }),
        ).toBe('{}')
        await call(IpcChannels.BOARD_SOURCE_FOLDER_WRITE, {
            root,
            path: 'x.json',
            text: '1',
        })
        expect(await readFs(join(root, 'x.json'), 'utf8')).toBe('1')
        await expect(
            call(IpcChannels.BOARD_SOURCE_FOLDER_READ, {
                root,
                path: '../outside/secret.txt',
            }),
        ).rejects.toThrow()
        await expect(
            call(IpcChannels.BOARD_SOURCE_FOLDER_LIST, { root: outside }),
        ).rejects.toThrow(/not picked/)
    })
})

describe('tokens', () => {
    it('stores under board-source:<id> and only reports presence', async () => {
        expect(
            await call(IpcChannels.BOARD_SOURCE_TOKEN_SET, {
                id: 'acme',
                token: 'github_pat_SECRET',
            }),
        ).toBe(true)
        expect(h.secrets.get('board-source:acme')).toBe('github_pat_SECRET')
        const has = await call(IpcChannels.BOARD_SOURCE_TOKEN_HAS, {
            id: 'acme',
        })
        expect(has).toBe(true)
        expect(JSON.stringify(has)).not.toContain('SECRET')
        await call(IpcChannels.BOARD_SOURCE_TOKEN_DELETE, { id: 'acme' })
        expect(
            await call(IpcChannels.BOARD_SOURCE_TOKEN_HAS, { id: 'acme' }),
        ).toBe(false)
    })

    it('rejects a bad source id', async () => {
        await expect(
            call(IpcChannels.BOARD_SOURCE_TOKEN_SET, {
                id: '../githubToken',
                token: 't',
            }),
        ).rejects.toThrow(/id/)
    })
})

describe('GitHub proxy', () => {
    const stubFetch = (): void => {
        vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
            h.fetches.push({ url, init })
            return new Response('body', { status: 200 })
        })
    }

    it.each([
        'http://api.github.com/repos/a/b',
        'https://evil.example/repos/a/b',
        'https://api.github.com.evil.example/x',
        'file:///etc/passwd',
    ])('refuses %s', async (url) => {
        stubFetch()
        await expect(
            call(IpcChannels.BOARD_SOURCE_GITHUB_FETCH, { sourceId: 'a', url }),
        ).rejects.toThrow(/api.github.com/)
        expect(h.fetches).toHaveLength(0)
    })

    it('attaches the stored token in main and returns only the body', async () => {
        stubFetch()
        h.secrets.set('board-source:acme', 'tok')
        const res = await call(IpcChannels.BOARD_SOURCE_GITHUB_FETCH, {
            sourceId: 'acme',
            url: 'https://api.github.com/repos/acme/kb/contents/index.json',
        })
        expect(res).toEqual({ status: 200, text: 'body' })
        const headers = h.fetches[0].init.headers as Record<string, string>
        expect(headers.Authorization).toBe('Bearer tok')
    })

    it('sends no token for a source without one, and limits write methods', async () => {
        stubFetch()
        await call(IpcChannels.BOARD_SOURCE_GITHUB_FETCH, {
            sourceId: 'pub',
            url: 'https://api.github.com/repos/a/b',
        })
        const headers = h.fetches[0].init.headers as Record<string, string>
        expect(headers.Authorization).toBeUndefined()
        await expect(
            call(IpcChannels.BOARD_SOURCE_GITHUB_WRITE, {
                sourceId: 'pub',
                url: 'https://api.github.com/repos/a/b',
                method: 'DELETE',
                body: '{}',
            }),
        ).rejects.toThrow(/method/)
    })
})

describe('git sources', () => {
    it.each([
        'https://gitlab.com/me/boards.git',
        'ssh://git@host/me/boards.git',
        'git@github.com:me/boards.git',
    ])('accepts %s', (u) => expect(validGitUrl(u)).toBe(u))

    it.each([
        '--upload-pack=touch /tmp/x',
        'ext::sh -c touch% /tmp/x',
        'file:///home/me/repo',
        '/home/me/repo',
        'ssh://-oProxyCommand=x/y',
        'git@-host:x',
        'https://a b',
    ])('refuses %s', (u) => expect(() => validGitUrl(u)).toThrow())

    it('validates refs', () => {
        expect(validGitRef(undefined)).toBe('HEAD')
        expect(validGitRef('v0.1.0')).toBe('v0.1.0')
        expect(() => validGitRef('--force')).toThrow()
        expect(() => validGitRef('a..b')).toThrow()
        expect(() => validGitRef('a b')).toThrow()
    })

    it('shallow-syncs a ref and reads files from the clone', async () => {
        const repo = join(tmp, 'repo')
        const g = (...a: string[]): string =>
            execFileSync('git', ['-C', repo, ...a], {
                env: {
                    ...process.env,
                    GIT_AUTHOR_NAME: 't',
                    GIT_AUTHOR_EMAIL: 't@t',
                    GIT_COMMITTER_NAME: 't',
                    GIT_COMMITTER_EMAIL: 't@t',
                },
            })
                .toString()
                .trim()
        mkdirSync(repo)
        g('init', '-q', '-b', 'main')
        writeFileSync(join(repo, 'index.json'), '{"v":1}')
        g('add', '.')
        g('commit', '-q', '-m', 'one')
        const sha = g('rev-parse', 'HEAD')
        const dir = join(h.userData, 'board-sources', 'mine')
        expect(await syncClone(dir, repo, 'main')).toBe(sha)
        expect(await readFile(dir, 'index.json')).toBe('{"v":1}')
        await expect(readFile(dir, '.git/config')).rejects.toThrow()
        expect(
            await call(IpcChannels.BOARD_SOURCE_GIT_READ, {
                id: 'mine',
                path: 'index.json',
            }),
        ).toBe('{"v":1}')
    })
})
