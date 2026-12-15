// pattern-check: skip — per-collection field tables (data) plus pure key-list parsing; the form renders them.
import {
    friendlyName,
    MODIFIERS,
    resolveKeycode,
    type Modifier,
} from '@firmware/config/keycodes'

import type { BehaviorCollection } from './api'

/** One editable top-level field of an entry's canonical value. */
export type Field =
    | { key: string; label: string; type: 'text' | 'ms' | 'bool' }
    | { key: string; label: string; type: 'flavor' }
    | { key: string; label: string; type: 'layer' | 'layers' }
    | { key: string; label: string; type: 'key' | 'keys' }
    | { key: string; label: string; type: 'mods' }
    | { key: string; label: string; type: 'positions' }
    | { key: string; label: string; type: 'usage' }
    /** A CanonAction (ActionEditor). */
    | { key: string; label: string; type: 'action' }
    /** A mod-morph's [normal, while held] pair. */
    | { key: string; label: string; type: 'actionPair' }
    /** A tap dance's ordered taps. */
    | { key: string; label: string; type: 'taps' }
    /** A macro's steps (the fixed-slot editor's, when the device has one). */
    | { key: string; label: string; type: 'steps' }

export const FLAVORS = [
    'hold-preferred',
    'balanced',
    'tap-preferred',
    'tap-unless-interrupted',
] as const

export const FIELDS: Record<BehaviorCollection, readonly Field[]> = {
    macros: [
        { key: 'id', label: 'Name', type: 'text' },
        { key: 'description', label: 'Description', type: 'text' },
        { key: 'steps', label: 'Steps', type: 'steps' },
    ],
    tapDances: [
        { key: 'id', label: 'Name', type: 'text' },
        { key: 'tappingTermMs', label: 'Tapping term', type: 'ms' },
        { key: 'taps', label: 'Taps', type: 'taps' },
    ],
    holdTaps: [
        { key: 'id', label: 'Name', type: 'text' },
        { key: 'flavor', label: 'Flavor', type: 'flavor' },
        { key: 'tappingTermMs', label: 'Tapping term', type: 'ms' },
        { key: 'quickTapMs', label: 'Quick tap', type: 'ms' },
        { key: 'requirePriorIdleMs', label: 'Prior idle', type: 'ms' },
        {
            key: 'holdTriggerKeyPositions',
            label: 'Hold trigger positions',
            type: 'positions',
        },
        {
            key: 'holdTriggerOnRelease',
            label: 'Decide on release',
            type: 'bool',
        },
        { key: 'retroTap', label: 'Retro tap', type: 'bool' },
    ],
    modMorphs: [
        { key: 'id', label: 'Name', type: 'text' },
        { key: 'mods', label: 'While held', type: 'mods' },
        { key: 'keepMods', label: 'Keep', type: 'mods' },
        { key: 'bindings', label: 'Sends', type: 'actionPair' },
    ],
    combos: [
        { key: 'name', label: 'Name', type: 'text' },
        { key: 'keys', label: 'Positions', type: 'positions' },
        { key: 'timeoutMs', label: 'Timeout', type: 'ms' },
        { key: 'layers', label: 'Layers', type: 'layers' },
        { key: 'action', label: 'Sends', type: 'action' },
    ],
    keyOverrides: [
        { key: 'trigger', label: 'Trigger', type: 'key' },
        { key: 'triggerMods', label: 'With', type: 'mods' },
        { key: 'negativeMods', label: 'Not with', type: 'mods' },
        { key: 'suppressedMods', label: 'Suppress', type: 'mods' },
        { key: 'replacement', label: 'Sends', type: 'key' },
        { key: 'replacementMods', label: 'Sends with', type: 'mods' },
        { key: 'layers', label: 'Layers', type: 'layers' },
    ],
    leaderSequences: [
        { key: 'sequence', label: 'Sequence', type: 'keys' },
        { key: 'action', label: 'Sends', type: 'action' },
    ],
    conditionalLayers: [
        { key: 'ifLayers', label: 'While all of', type: 'layers' },
        { key: 'thenLayer', label: 'Turn on', type: 'layer' },
    ],
    autocorrect: [
        { key: 'typo', label: 'Typo', type: 'text' },
        { key: 'correction', label: 'Correction', type: 'text' },
    ],
    altRepeat: [
        { key: 'a', label: 'Key', type: 'usage' },
        { key: 'b', label: 'Opposite', type: 'usage' },
    ],
}

export { MODIFIERS, type Modifier }

/** "A, B, ESC" → canonical ids; `bad` lists tokens that did not resolve. */
export function parseKeys(text: string): { keys: string[]; bad: string[] } {
    const keys: string[] = []
    const bad: string[] = []
    for (const t of text.split(/[\s,]+/).filter(Boolean)) {
        const id = resolveKeycode(t)
        if (id) keys.push(id)
        else bad.push(t)
    }
    return { keys, bad }
}

export function formatKeys(keys: readonly string[] | undefined): string {
    return (keys ?? []).map(friendlyName).join(', ')
}

/** "3, 4, 12" → [3, 4, 12]; null when any token is not a whole number ≥ 0. */
export function parsePositions(text: string): number[] | null {
    const out: number[] = []
    for (const t of text.split(/[\s,]+/).filter(Boolean)) {
        if (!/^\d+$/.test(t)) return null
        out.push(Number(t))
    }
    return out
}

/** One-line text for a value the form shows but does not edit. */
export function summarize(v: unknown): string {
    if (v === undefined) return '—'
    if (Array.isArray(v)) return v.length === 0 ? 'None' : `${v.length} items`
    if (v && typeof v === 'object' && 'type' in v)
        return String((v as { type: unknown }).type)
    return String(v)
}
