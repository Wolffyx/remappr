// pattern-check: skip — pure tables and helpers over the client's CanonAction / CanonMacroStep types; the editors render them.
//
// The typed action vocabulary the behavior forms edit directly: the client's
// canonical CanonAction, with no KeyAction round-trip, so a macro, tap dance,
// mod-morph or hold-tap is bound by its name and survives renames (the
// adapter rewrites references). An action kind the form does not offer is
// kept as it is until the user picks another kind.
import type {
    CanonAction,
    CanonMacroStep,
    CanonTapDanceStep,
    Direction,
    LayerMode,
    MouseButton,
} from '@firmware/config/types'
import { friendlyName } from '@firmware/config/keycodes'

export type ActionKind = CanonAction['type']

/** Named definitions an action can call, by their ids. */
export interface ActionRefs {
    macros: readonly string[]
    tapDances: readonly string[]
    modMorphs: readonly string[]
    holdTaps: readonly string[]
}

const REF_LIST = {
    macro: 'macros',
    tap_dance: 'tapDances',
    mod_morph: 'modMorphs',
    hold_tap: 'holdTaps',
} as const satisfies Partial<Record<ActionKind, keyof ActionRefs>>

export type RefKind = keyof typeof REF_LIST

export const isRefKind = (k: string): k is RefKind => k in REF_LIST
export const refListOf = (k: RefKind): keyof ActionRefs => REF_LIST[k]

/** Kinds with no fields, offered by name. */
const PLAIN: Partial<Record<ActionKind, string>> = {
    caps_word: 'Caps Word',
    key_repeat: 'Repeat last key',
    alt_repeat: 'Alternate repeat',
    layer_lock: 'Layer lock',
    grave_escape: 'Grave escape',
    battery_show: 'Show battery',
    bootloader: 'Bootloader',
    reset: 'Reset',
    soft_off: 'Soft off',
    studio_unlock: 'Unlock editing',
}

export const isPlainKind = (k: string): boolean => k in PLAIN

/** The kinds the form offers, in menu order. `transparent` reads as "Native"
 *  on a button (it falls through to the button's own behavior). */
export function actionKinds(
    native: boolean,
): { kind: ActionKind; label: string }[] {
    return [
        {
            kind: 'transparent',
            label: native ? 'Native (as wired)' : 'Transparent (layer below)',
        },
        { kind: 'none', label: 'Block (does nothing)' },
        { kind: 'key_press', label: 'Key' },
        { kind: 'layer', label: 'Layer' },
        { kind: 'macro', label: 'Macro' },
        { kind: 'tap_dance', label: 'Tap dance' },
        { kind: 'mod_morph', label: 'Mod-morph' },
        { kind: 'hold_tap', label: 'Hold-tap' },
        { kind: 'mouse_key', label: 'Mouse button' },
        { kind: 'mouse_scroll', label: 'Mouse scroll' },
        { kind: 'mouse_move', label: 'Mouse move' },
        ...Object.entries(PLAIN).map(([kind, label]) => ({
            kind: kind as ActionKind,
            label: label!,
        })),
    ]
}

export const LAYER_MODES: { mode: LayerMode; label: string }[] = [
    { mode: 'momentary', label: 'While held' },
    { mode: 'toggle', label: 'Toggle' },
    { mode: 'to', label: 'Switch to' },
    { mode: 'sticky', label: 'Next key only' },
]
export const MOUSE_BUTTONS: readonly MouseButton[] = [
    'left',
    'right',
    'middle',
    'mb4',
    'mb5',
]
export const DIRECTIONS: readonly Direction[] = ['up', 'down', 'left', 'right']

/** A fresh action of `kind`; an empty key or reference is left for
 *  validate() to flag rather than guessed. */
export function blankAction(
    kind: ActionKind,
    ctx: { layers: readonly string[]; refs: ActionRefs },
): CanonAction {
    if (isRefKind(kind)) {
        const ref = ctx.refs[REF_LIST[kind]][0] ?? ''
        return kind === 'hold_tap'
            ? { type: kind, ref, holdParam: '', tapParam: '' }
            : { type: kind, ref }
    }
    switch (kind) {
        case 'key_press':
            return { type: 'key_press', key: '' }
        case 'layer':
            return {
                type: 'layer',
                mode: 'momentary',
                layer: ctx.layers[1] ?? ctx.layers[0] ?? '',
            }
        case 'mouse_key':
            return { type: 'mouse_key', button: 'left' }
        case 'mouse_scroll':
        case 'mouse_move':
            return { type: kind, direction: 'up' }
        default:
            return { type: kind } as CanonAction
    }
}

/** One-line text for an action: "Ctrl+C", "Macro copy_all", "Native". */
export function actionSummary(
    a: CanonAction | undefined,
    native = false,
): string {
    if (!a) return '—'
    switch (a.type) {
        case 'transparent':
            return native ? 'Native' : 'Transparent'
        case 'none':
            return 'Blocked'
        case 'key_press': {
            const key = a.key ? friendlyName(a.key) : '(no key)'
            return [...(a.mods ?? []).map(modShort), key].join('+')
        }
        case 'layer':
            return `${LAYER_MODES.find((m) => m.mode === a.mode)?.label ?? a.mode}: ${a.layer || '(no layer)'}`
        case 'macro':
            return `Macro ${a.ref || '(none)'}`
        case 'tap_dance':
            return `Tap dance ${a.ref || '(none)'}`
        case 'mod_morph':
            return `Mod-morph ${a.ref || '(none)'}`
        case 'hold_tap':
            return `Hold-tap ${a.ref || '(none)'}`
        case 'mouse_key':
            return `Mouse ${a.button}`
        case 'mouse_scroll':
            return `Scroll ${a.direction}`
        case 'mouse_move':
            return `Move ${a.direction}`
        default:
            return PLAIN[a.type] ?? a.type.replace(/_/g, ' ')
    }
}

const modShort = (m: string): string =>
    (m.startsWith('RIGHT_') ? 'R' : '') +
    (m.split('_')[1] ?? m).charAt(0) +
    (m.split('_')[1] ?? m).slice(1).toLowerCase()

/* ── tap-dance taps ─────────────────────────────────────────────────────── */

/** Taps in order, renumbered 1..n: tap i fires on the i-th press. */
export function renumberTaps(
    taps: readonly CanonTapDanceStep[],
): CanonTapDanceStep[] {
    return taps.map((t, i) => ({ ...t, count: i + 1 }))
}

/** `list` with item `i` moved by `by` (−1 up, +1 down); unchanged at an end. */
export function moveItem<T>(list: readonly T[], i: number, by: -1 | 1): T[] {
    const j = i + by
    if (j < 0 || j >= list.length) return [...list]
    const out = [...list]
    ;[out[i], out[j]] = [out[j]!, out[i]!]
    return out
}

/* ── macro steps ────────────────────────────────────────────────────────── */

export type StepKind = CanonMacroStep['type']

export const STEP_KINDS: { kind: StepKind; label: string }[] = [
    { kind: 'tap', label: 'Tap' },
    { kind: 'press', label: 'Press' },
    { kind: 'release', label: 'Release' },
    { kind: 'text', label: 'Type text' },
    { kind: 'wait', label: 'Wait' },
    { kind: 'tap_time', label: 'Tap time' },
    { kind: 'pause_for_release', label: 'Wait for release' },
    { kind: 'call', label: 'Run macro' },
    { kind: 'param', label: 'Pass argument' },
]

/** A fresh step of `kind`, carrying over a key or time from `from`. */
export function blankStep(
    kind: StepKind,
    from?: CanonMacroStep,
    macros: readonly string[] = [],
): CanonMacroStep {
    const key = from && 'key' in from ? from.key : ''
    const ms = from && 'ms' in from ? from.ms : 50
    switch (kind) {
        case 'tap':
        case 'press':
        case 'release':
            return { type: kind, key }
        case 'wait':
        case 'tap_time':
            return { type: kind, ms }
        case 'text':
            return { type: 'text', text: '' }
        case 'call':
            return { type: 'call', macro: macros[0] ?? '' }
        case 'param':
            return { type: 'param' }
        case 'pause_for_release':
            return { type: 'pause_for_release' }
    }
}
