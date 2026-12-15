import { describe, expect, it } from 'vitest'

import {
    blankValue,
    collectionStatus,
    type BehaviorCollection,
    type BehaviorCollectionInfo,
    type BehaviorLimit,
    type DeletionPreview,
} from './api'
import {
    capacityText,
    createBlocked,
    diagnosticText,
    limitPressure,
    usesText,
    visibleCollections,
} from './collections'
import { deletionSummary } from './deletion'
import { FIELDS, parseKeys, parsePositions } from './fields'

const info = (
    over: Partial<BehaviorCollectionInfo> = {},
): BehaviorCollectionInfo => ({
    collection: 'combos',
    supported: true,
    operations: ['read', 'create', 'update', 'delete'],
    capacity: 32,
    ...over,
})

describe('collection status and visibility', () => {
    it('maps supported / read-only / unsupported', () => {
        expect(collectionStatus(info())).toBe('editable')
        expect(collectionStatus(info({ operations: ['read'] }))).toBe(
            'readOnly',
        )
        expect(collectionStatus(info({ supported: false }))).toBe('unsupported')
    })

    it('keeps empty supported collections and unsupported ones with entries', () => {
        const all = [
            info({ collection: 'macros' }),
            info({ collection: 'combos', supported: false }),
            info({ collection: 'leaderSequences', supported: false }),
        ]
        const counts: Record<string, number> = {
            macros: 0,
            combos: 2,
            leaderSequences: 0,
        }
        expect(
            visibleCollections(all, (i) => counts[i.collection]).map(
                (i) => i.collection,
            ),
        ).toEqual(['macros', 'combos'])
    })
})

describe('capacity', () => {
    it('formats reported limits, primary first', () => {
        expect(
            capacityText(
                info({
                    limits: [
                        {
                            resource: 0,
                            label: 'records',
                            unit: 'count',
                            used: 4,
                            max: 32,
                        },
                        {
                            resource: 1,
                            label: 'positions',
                            unit: 'count',
                            used: 12,
                            max: 128,
                        },
                        {
                            resource: 9,
                            label: 'storage',
                            unit: 'bytes',
                            used: null,
                            max: 512,
                        },
                    ],
                }),
                1,
            ),
        ).toBe('4/32 records · 12/128 positions · ?/512 B storage')
    })

    it('falls back to the primary capacity, then to unknown', () => {
        expect(capacityText(info(), 3)).toBe('3/32')
        expect(capacityText(info({ capacity: null }), 3)).toBe(
            '3 · limits unknown',
        )
    })

    it('rates pressure, skipping unknown usage', () => {
        const l = (used: number | null, max: number): BehaviorLimit => ({
            resource: 0,
            label: 'x',
            unit: 'count',
            used,
            max,
        })
        expect(limitPressure(undefined)).toBe('ok')
        expect(limitPressure([l(null, 1)])).toBe('ok')
        expect(limitPressure([l(29, 32)])).toBe('near')
        expect(limitPressure([l(29, 32), l(0, 0)])).toBe('full')
    })
})

describe('createBlocked', () => {
    it('allows New with room, on an empty collection too', () => {
        expect(createBlocked(info(), 0)).toBeNull()
        expect(createBlocked(info({ capacity: null }), 99)).toBeNull()
    })

    it('blocks a new combo when one row already fills every layer record', () => {
        const combo = info({
            collection: 'combos',
            capacity: 4,
            limits: [
                {
                    resource: 0,
                    label: 'records',
                    unit: 'count',
                    used: 4,
                    max: 4,
                },
            ],
        })
        expect(createBlocked(combo, 1)).toMatch(/4 of 4/)
        expect(combo.operations).toContain('update')
        expect(combo.operations).toContain('delete')
    })

    it('blocks a full table, a zero-capacity one, read-only and unsupported', () => {
        expect(createBlocked(info(), 32)).toMatch(/32 of 32/)
        expect(createBlocked(info({ capacity: 0 }), 0)).toMatch(/0 of 0/)
        expect(
            createBlocked(
                info({ operations: ['read'], reason: 'Behind a dongle' }),
                0,
            ),
        ).toBe('Behind a dongle')
        expect(createBlocked(info({ supported: false }), 1)).toMatch(/built/)
    })
})

describe('wording', () => {
    it('says unbound definitions are still saved; rule lists say nothing', () => {
        expect(usesText(0, true)).toMatch(/still saved/)
        expect(usesText(1, true)).toBe('Used once')
        expect(usesText(3, true)).toBe('Used 3 times')
        expect(usesText(0, false)).toBe('')
    })

    it('spells out a capacity shortfall', () => {
        expect(
            diagnosticText({
                level: 'error',
                message: 'Not enough combo positions',
                required: 3,
                available: 2,
            }),
        ).toBe('Not enough combo positions (needs 3, 2 available)')
    })
})

describe('deletionSummary', () => {
    const base: DeletionPreview = {
        revision: 1,
        target: { collection: 'macros', id: 'm1' },
        label: 'B',
        affected: [],
        removedRules: [],
        concealed: false,
        diagnostics: [],
        allowed: true,
    }

    it('unused entry: plain delete', () => {
        const s = deletionSummary(base)
        expect(s.confirm).toBe('Delete')
        expect(s.lead).toMatch(/Nothing uses it/)
    })

    it('counts cleared uses and removed rules once each', () => {
        const s = deletionSummary({
            ...base,
            affected: [
                {
                    site: 'macroCall',
                    path: [],
                    effect: 'removed',
                    description: 'A · step 2',
                },
                {
                    site: 'combo',
                    path: [],
                    effect: 'ruleRemoved',
                    description: 'combo x',
                },
                {
                    site: 'keymap',
                    path: [],
                    effect: 'cleared',
                    description: 'Base · key 4',
                },
            ],
            removedRules: [{ collection: 'combos', id: 'c1' }],
        })
        expect(s.changes.map((c) => c.effect)).toEqual([
            'Step removed',
            'Set to Block',
        ])
        expect(s.confirm).toBe('Delete and change 3 uses')
    })

    it('blocks concealed data and error diagnostics', () => {
        const s = deletionSummary({
            ...base,
            concealed: true,
            allowed: false,
            diagnostics: [{ level: 'error', message: 'stale' }],
        })
        expect(s.lead).toMatch(/cannot be deleted/)
        expect(s.blockers).toHaveLength(2)
        expect(s.blockers[0]).toMatch(/private macro/)
    })
})

describe('fields', () => {
    it('has a form and a blank value for every collection', () => {
        const all = Object.keys(FIELDS) as BehaviorCollection[]
        expect(all).toHaveLength(10)
        for (const c of all) {
            const v = blankValue(c) as unknown as Record<string, unknown>
            for (const f of FIELDS[c])
                if (f.type !== 'readonly' && f.key in v)
                    expect(v[f.key]).not.toBeNull()
        }
        // fresh copies: editing one never touches the next
        const a = blankValue('combos')
        a.keys.push(1)
        expect(blankValue('combos').keys).toEqual([])
    })

    it('parses key lists and positions', () => {
        expect(parseKeys('nope, 12345').bad).toEqual(['nope', '12345'])
        expect(parseKeys('').keys).toEqual([])
        expect(parsePositions('3, 4 12')).toEqual([3, 4, 12])
        expect(parsePositions('3, -1')).toBeNull()
    })
})
