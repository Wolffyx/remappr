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
    it('reads a GitHub file through main and refuses ".." paths', async () => {
        const { api, calls } = fakeApi(() => ({ status: 200, text: '{}' }))
        const src = createBoardSource(
            { id: 'acme', kind: 'github', repo: 'acme/kb', ref: 'v1' },
            api,
        )
        expect(await src.read('devices/x/device.json')).toBe('{}')
        expect(calls[0]).toEqual([
            IpcChannels.BOARD_SOURCE_GITHUB_FETCH,
            {
                sourceId: 'acme',
                url: 'https://api.github.com/repos/acme/kb/contents/devices/x/device.json?ref=v1',
                accept: 'application/vnd.github.raw+json',
            },
        ])
        await expect(src.read('../../user')).rejects.toThrow(/Invalid path/)
        expect(src.write).toBeUndefined()
    })

    it('lists from index.json, classes the source, reports a missing repo', async () => {
        const ok = fakeApi(() => ({ status: 200, text: '{"schema":1}' }))
        const official = createBoardSource(
            { id: 'r', kind: 'github', repo: 'Remappr/boards', ref: 'v0.1.0' },
            ok.api,
        )
        expect(await official.list()).toEqual({ schema: 1 })
        expect(official.sourceClass).toBe('official')
        expect(
            createBoardSource(
                { id: 'a', kind: 'github', repo: 'acme/kb' },
                ok.api,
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
