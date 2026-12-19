// pattern-check: skip — assertions over board-source configs and adapters with a fake IPC bridge
import { describe, expect, it } from 'vitest'
import { type ElectronIpcApi, IpcChannels } from '@shared/ipc-types'
import {
    cleanBoardSource,
    createBoardSource,
    newSourceId,
    refreshBoardSource,
} from './boardSources'

function fakeApi(answer: (ch: string, arg: unknown) => unknown): {
    api: ElectronIpcApi
    calls: [string, unknown][]
} {
    const calls: [string, unknown][] = []
    return {
        calls,
        api: {
            platform: 'linux',
            invoke: async (ch, arg) => {
                calls.push([ch, arg])
                return answer(ch, arg)
            },
            on: () => () => undefined,
        },
    }
}

describe('cleanBoardSource', () => {
    it('keeps only known fields, never a token', () => {
        expect(
            cleanBoardSource({
                id: 'acme',
                kind: 'github',
                repo: 'acme/kb',
                token: 'github_pat_SECRET',
                auth: 'token:acme',
            }),
        ).toEqual({
            id: 'acme',
            kind: 'github',
            repo: 'acme/kb',
            auth: 'token:acme',
        })
    })

    it('rejects bad ids and kinds, and an auth naming another id', () => {
        expect(cleanBoardSource({ id: '../x', kind: 'git' })).toBeNull()
        expect(cleanBoardSource({ id: 'x', kind: 'ftp' })).toBeNull()
        expect(
            cleanBoardSource({ id: 'x', kind: 'git', auth: 'token:y' }),
        ).toEqual({ id: 'x', kind: 'git' })
    })
})

describe('newSourceId', () => {
    it('derives a free id from the name', () => {
        expect(newSourceId('acme/Keyboards', [])).toBe('keyboards')
        expect(newSourceId('https://x.org/a/boards.git', ['boards'])).toBe(
            'boards-2',
        )
        expect(newSourceId('/home/me/my boards', [])).toBe('my-boards')
    })
})

describe('createBoardSource', () => {
    const SHA = 'a'.repeat(40)
    const b64 = (t: string): string => btoa(t)
    /** A fake GitHub API behind main: refs, contents and the save-back calls. */
    function fakeGithub(): ReturnType<typeof fakeApi> {
        return fakeApi((ch, arg) => {
            const { url, method } = arg as { url: string; method?: string }
            if (url.includes('/commits/')) return { status: 200, text: SHA }
            if (url.includes('/git/ref/heads/'))
                return { status: 404, text: '' }
            if (url.endsWith('/git/refs')) return { status: 201, text: '{}' }
            if (method === 'PUT')
                return {
                    status: 201,
                    text: JSON.stringify({ commit: { sha: 'c'.repeat(40) } }),
                }
            if (url.includes('?ref=remappr%2F'))
                return { status: 404, text: '' }
            if (ch === IpcChannels.BOARD_SOURCE_GITHUB_FETCH)
                return {
                    status: 200,
                    text: JSON.stringify({
                        type: 'file',
                        sha: 'b'.repeat(40),
                        content: b64('{"schema":1}'),
                    }),
                }
            return { status: 500, text: '' }
        })
    }

    it('reads a GitHub file through main and refuses ".." paths', async () => {
        const { api, calls } = fakeGithub()
        const src = createBoardSource(
            { id: 'acme', kind: 'github', repo: 'acme/kb', ref: 'v1' },
            api,
        )
        expect(await src.read('devices/x/device.json')).toBe('{"schema":1}')
        expect(calls[0]).toEqual([
            IpcChannels.BOARD_SOURCE_GITHUB_FETCH,
            {
                sourceId: 'acme',
                url: 'https://api.github.com/repos/acme/kb/contents/devices/x/device.json?ref=v1',
                accept: 'application/vnd.github+json',
            },
        ])
        await expect(src.read('../../user')).rejects.toThrow(/unsafe path/)
        // The token stays in main: no Authorization header leaves the renderer.
        expect(JSON.stringify(calls)).not.toMatch(/Bearer/)
    })

    it('saves to the PR branch through github-write and links the compare', async () => {
        const { api, calls } = fakeGithub()
        const src = createBoardSource(
            { id: 'acme', kind: 'github', repo: 'acme/kb', ref: 'main' },
            api,
        )
        const r = await src.write!(
            'devices/acme/pad/device.json',
            '{}\n',
            'Update pad',
        )
        expect(r.branch).toBe('remappr/acme-pad')
        expect(r.compareUrl).toBe(
            'https://github.com/acme/kb/compare/main...remappr/acme-pad?expand=1',
        )
        const writes = calls.filter(
            (c) => c[0] === IpcChannels.BOARD_SOURCE_GITHUB_WRITE,
        )
        expect(writes.map((c) => (c[1] as { method: string }).method)).toEqual([
            'POST',
            'PUT',
        ])
        const put = JSON.parse((writes[1][1] as { body: string }).body)
        expect(put.branch).toBe('remappr/acme-pad')
        expect(atob(put.content)).toBe('{}\n')
        // No ref: compare against the default branch.
        const noRef = createBoardSource(
            { id: 'b', kind: 'github', repo: 'acme/kb' },
            fakeGithub().api,
        )
        expect(
            (await noRef.write!('devices/acme/pad/device.json', '{}', 'm'))
                .compareUrl,
        ).toBe('https://github.com/acme/kb/compare/remappr/acme-pad?expand=1')
    })

    it('lists from index.json, classes the source, reports a missing repo', async () => {
        const official = createBoardSource(
            { id: 'r', kind: 'github', repo: 'Remappr/boards', ref: 'v0.1.0' },
            fakeGithub().api,
        )
        expect(await official.list()).toEqual({ schema: 1 })
        expect(official.commitSha).toBe(SHA)
        expect(official.sourceClass).toBe('official')
        expect(
            createBoardSource(
                { id: 'a', kind: 'github', repo: 'acme/kb' },
                fakeGithub().api,
            ).sourceClass,
        ).toBe('private')
        const missing = fakeApi(() => ({ status: 404, text: '' }))
        await expect(
            createBoardSource(
                { id: 'a', kind: 'github', repo: 'a/b' },
                missing.api,
            ).list(),
        ).rejects.toThrow(/token/)
    })

    it('routes folder and git sources to their channels', async () => {
        const { api, calls } = fakeApi(() => 'x')
        const folder = createBoardSource(
            { id: 'f', kind: 'folder', path: '/boards' },
            api,
        )
        await folder.read('index.json')
        await folder.write?.('a.json', '1', 'msg')
        await createBoardSource({ id: 'g', kind: 'git' }, api).read('i.json')
        await expect(folder.read('/etc/passwd')).rejects.toThrow(/unsafe/)
        expect(calls.map((c) => c[0])).toEqual([
            IpcChannels.BOARD_SOURCE_FOLDER_READ,
            IpcChannels.BOARD_SOURCE_FOLDER_WRITE,
            IpcChannels.BOARD_SOURCE_GIT_READ,
        ])
        expect(calls[1][1]).toEqual({
            root: '/boards',
            path: 'a.json',
            text: '1',
        })
    })

    it('refresh records the commit a git sync read', async () => {
        const { api } = fakeApi(() => ({ commitSha: 'abc123' }))
        const r = await refreshBoardSource(
            { id: 'g', kind: 'git', url: 'https://x/y.git' },
            api,
        )
        expect(r.lastCommitSha).toBe('abc123')
        expect(r.lastRefreshedAt).toMatch(/^\d{4}-/)
    })
})
