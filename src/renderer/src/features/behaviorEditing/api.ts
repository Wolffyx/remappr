// pattern-check: skip — accessor for the client's optional behaviorEditing facade plus pure status mapping; no state.
//
// The behavior-editing facade (plan §2–§5) is the client's: one canonical
// draft per node, edited locally and saved by the ordinary commit(). The app
// renders what the adapter reports; it never computes table offsets or
// rewrites references itself.
import type { KeyboardService } from '@firmware'
import type {
    BehaviorCollection,
    BehaviorCollectionInfo,
    BehaviorCollectionValues,
    BehaviorEditingApi,
} from '@firmware/behaviorEditing'

export type * from '@firmware/behaviorEditing'

/** The connected service's behavior-editing facade, when its adapter has one. */
export function behaviorEditingOf(
    service: KeyboardService | null | undefined,
): BehaviorEditingApi | undefined {
    return service?.behaviorEditing
}

export const COLLECTION_LABEL: Record<
    BehaviorCollection,
    { many: string; one: string }
> = {
    macros: { many: 'Macros', one: 'macro' },
    tapDances: { many: 'Tap dances', one: 'tap dance' },
    holdTaps: { many: 'Hold-taps', one: 'hold-tap' },
    modMorphs: { many: 'Mod-morphs', one: 'mod-morph' },
    combos: { many: 'Combos', one: 'combo' },
    keyOverrides: { many: 'Key overrides', one: 'key override' },
    leaderSequences: { many: 'Leader sequences', one: 'leader sequence' },
    conditionalLayers: { many: 'Conditional layers', one: 'rule' },
    autocorrect: { many: 'Autocorrect', one: 'correction' },
    altRepeat: { many: 'Alt repeat', one: 'pair' },
}

/** Collections whose entries are named definitions bound by reference. */
export function isDefinition(c: BehaviorCollection): boolean {
    return (
        c === 'macros' ||
        c === 'tapDances' ||
        c === 'holdTaps' ||
        c === 'modMorphs'
    )
}

/** A new, empty entry. Incomplete ones are flagged by validate(), not here. */
export function blankValue<C extends BehaviorCollection>(
    c: C,
): BehaviorCollectionValues[C] {
    const none = { type: 'none' } as const
    const blanks: { [K in BehaviorCollection]: BehaviorCollectionValues[K] } = {
        macros: { id: '', steps: [] },
        tapDances: { id: '', taps: [] },
        holdTaps: { id: '', bindings: ['&kp', '&kp'] },
        modMorphs: {
            id: '',
            mods: ['LEFT_SHIFT'],
            bindings: [none, none],
        },
        combos: { name: '', keys: [], action: none },
        keyOverrides: { trigger: 'A', triggerMods: [] },
        leaderSequences: { sequence: [], action: none },
        conditionalLayers: { ifLayers: [], thenLayer: '' },
        autocorrect: { typo: '', correction: '' },
        altRepeat: { a: 0, b: 0 },
    }
    return structuredClone(blanks[c])
}

export type CollectionStatus = 'editable' | 'readOnly' | 'unsupported'

/** How the app treats a collection: an unsupported one with saved entries
 *  stays readable so they can be inspected or deleted. */
export function collectionStatus(
    info: BehaviorCollectionInfo,
): CollectionStatus {
    if (!info.supported) return 'unsupported'
    return info.operations.some((o) => o !== 'read') ? 'editable' : 'readOnly'
}

export function can(
    info: BehaviorCollectionInfo,
    op: BehaviorCollectionInfo['operations'][number],
): boolean {
    return info.operations.includes(op)
}
