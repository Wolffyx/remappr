// pattern-check: skip — persistence assertions for the board-source list with an in-memory localStorage
import { beforeAll, describe, expect, it, vi } from 'vitest'

const mem = new Map<string, string>()
vi.stubGlobal('localStorage', {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
})

let store: typeof import('./userSettingsStore').default

beforeAll(async () => {
    // A v11 blob: migrates to an empty source list.
    mem.set(
        'user-settings-store',
        JSON.stringify({ state: { capStyle: 'mono' }, version: 11 }),
    )
    store = (await import('./userSettingsStore')).default
    await store.persist.rehydrate()
})

const saved = (): { boardSources: unknown[] } =>
    JSON.parse(mem.get('user-settings-store')!).state

describe('userSettingsStore board sources', () => {
    it('migrates older settings to no sources', () => {
        expect(store.getState().boardSources).toEqual([])
        expect(store.getState().capStyle).toBe('mono')
    })

    it('persists sources in order without any token', () => {
        const s = store.getState()
        s.addBoardSource({ id: 'a', kind: 'folder', path: '/x' })
        s.addBoardSource({
            id: 'b',
            kind: 'github',
            repo: 'acme/kb',
            token: 'github_pat_SECRET',
        } as never)
        s.addBoardSource({ id: 'a', kind: 'git' }) // duplicate id: ignored
        s.moveBoardSource('b', -1)
        s.updateBoardSource('b', { auth: 'token:b', lastCommitSha: 'abc' })
        expect(saved().boardSources).toEqual([
            {
                id: 'b',
                kind: 'github',
                repo: 'acme/kb',
                auth: 'token:b',
                lastCommitSha: 'abc',
            },
            { id: 'a', kind: 'folder', path: '/x' },
        ])
        expect(mem.get('user-settings-store')).not.toContain('SECRET')
        s.removeBoardSource('b')
        expect(saved().boardSources).toEqual([
            { id: 'a', kind: 'folder', path: '/x' },
        ])
    })
})
