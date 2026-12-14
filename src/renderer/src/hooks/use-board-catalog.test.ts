// pattern-check: skip — assertions over buildBoardCatalog with in-memory sources
import { describe, expect, it } from 'vitest'
import {
    BUILTIN_SOURCE_ID,
    createMemoryBoardSource,
    getBuiltinCatalog,
} from '@firmware/config'
import { buildBoardCatalog } from './use-board-catalog'

const builtinCtl = [...getBuiltinCatalog().entries.controllers.keys()][0]

const index = (controllers: { id: string }[]): string =>
    JSON.stringify({
        schema: 1,
        controllers: controllers.map((c) => ({
            ...c,
            name: c.id,
            soc: 'nrf52840',
            path: `controllers/acme/${c.id}`,
        })),
    })

describe('buildBoardCatalog', () => {
    it('puts the built-in source last and warns when a source overrides it', async () => {
        const r = await buildBoardCatalog(
            [{ id: 'acme', kind: 'folder', path: '/x' }],
            (cfg) =>
                createMemoryBoardSource({
                    id: cfg.id,
                    kind: 'folder',
                    files: {
                        'index.json': index([
                            { id: builtinCtl },
                            { id: 'acme_pad' },
                        ]),
                    },
                }),
        )
        expect(r.catalog.sources.map((s) => s.id)).toEqual([
            'acme',
            BUILTIN_SOURCE_ID,
        ])
        expect(r.catalog.resolve('controllers', builtinCtl)?.sourceId).toBe(
            'acme',
        )
        expect(
            r.catalog.resolve(
                'controllers',
                `${BUILTIN_SOURCE_ID}:${builtinCtl}`,
            )?.sourceId,
        ).toBe(BUILTIN_SOURCE_ID)
        expect(r.warnings).toHaveLength(1)
        expect(r.warnings[0].message).toMatch(/acme/)
    })

    it('reports a source it cannot make and still has the built-in one', async () => {
        const r = await buildBoardCatalog(
            [{ id: 'gh', kind: 'github', repo: 'a/b' }],
            () => {
                throw new Error('Board sources need the desktop app')
            },
        )
        expect(r.errors).toEqual([
            { sourceId: 'gh', message: 'Board sources need the desktop app' },
        ])
        expect(r.catalog.entries.controllers.size).toBeGreaterThan(0)
    })
})
