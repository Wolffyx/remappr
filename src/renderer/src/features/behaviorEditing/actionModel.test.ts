import { describe, expect, it } from 'vitest'

import type { CanonAction } from '@firmware/config/types'

import {
    actionKinds,
    actionSummary,
    blankAction,
    blankStep,
    moveItem,
    renumberTaps,
} from './actionModel'
import { cellState, layerBindings, withoutDirect } from './buttons'

const ctx = {
    layers: ['Base', 'Fn'],
    refs: {
        macros: ['copy'],
        tapDances: [],
        modMorphs: ['m'],
        holdTaps: ['ht'],
    },
}

describe('actions', () => {
    it('assigns named definitions by id and leaves gaps for validate()', () => {
        expect(blankAction('macro', ctx)).toEqual({
            type: 'macro',
            ref: 'copy',
        })
        expect(blankAction('tap_dance', ctx)).toEqual({
            type: 'tap_dance',
            ref: '',
        })
        expect(blankAction('hold_tap', ctx)).toEqual({
            type: 'hold_tap',
            ref: 'ht',
            holdParam: '',
            tapParam: '',
        })
        expect(blankAction('layer', ctx)).toMatchObject({ layer: 'Fn' })
        expect(blankAction('key_press', ctx)).toEqual({
            type: 'key_press',
            key: '',
        })
    })

    it('tells native from block on a button', () => {
        const t: CanonAction = { type: 'transparent' }
        expect(actionSummary(t, true)).toBe('Native')
        expect(actionSummary(t)).toBe('Transparent')
        expect(actionSummary({ type: 'none' })).toBe('Blocked')
        expect(actionKinds(true)[0]!.label).toMatch(/Native/)
        expect(cellState(t, 0)).toBe('native')
        expect(cellState(undefined, 1)).toBe('fallsThrough')
        expect(cellState({ type: 'none' }, 0)).toBe('blocked')
        expect(cellState({ type: 'macro', ref: 'copy' }, 0)).toBe('engine')
    })

    it('summarizes a modded key', () => {
        expect(
            actionSummary({ type: 'key_press', key: 'C', mods: ['LEFT_CTRL'] }),
        ).toBe('Ctrl+C')
    })
})

describe('ordered lists', () => {
    it('keeps tap counts in order after a move or removal', () => {
        const a: CanonAction = { type: 'none' }
        const b: CanonAction = { type: 'caps_word' }
        const taps = [
            { count: 1, action: a },
            { count: 2, action: b },
        ]
        const moved = renumberTaps(moveItem(taps, 1, -1))
        expect(moved).toEqual([
            { count: 1, action: b },
            { count: 2, action: a },
        ])
        expect(moveItem(taps, 0, -1)).toEqual(taps)
    })

    it('carries a key or time into a changed step', () => {
        expect(blankStep('press', { type: 'tap', key: 'A' })).toEqual({
            type: 'press',
            key: 'A',
        })
        expect(blankStep('tap_time', { type: 'wait', ms: 30 })).toEqual({
            type: 'tap_time',
            ms: 30,
        })
        expect(blankStep('call', undefined, ['other'])).toEqual({
            type: 'call',
            macro: 'other',
        })
    })
})

describe('button map', () => {
    it('pads a missing or short layer with native bindings', () => {
        expect(layerBindings([], 0, 2)).toEqual([
            { type: 'transparent' },
            { type: 'transparent' },
        ])
        expect(
            layerBindings([{ bindings: [{ type: 'none' }] }], 0, 2)[1],
        ).toEqual({ type: 'transparent' })
    })

    it('hands a shadowed button to the engine without touching the rest', () => {
        const doc = {
            personality: 'mouse',
            mouse: { buttonActions: [null, { action: 'peerPair' }] },
        } as never
        const next = withoutDirect(doc, 1) as unknown as {
            mouse: { buttonActions: unknown[] }
        }
        expect(next.mouse.buttonActions).toEqual([null, null])
        expect(
            (doc as { mouse: { buttonActions: unknown[] } }).mouse
                .buttonActions[1],
        ).not.toBeNull()
        expect(withoutDirect(doc, 0)).toBeNull()
    })
})
