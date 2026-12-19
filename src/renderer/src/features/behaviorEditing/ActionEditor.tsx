// Pattern check: no GoF pattern (-) — rejected — typed form controls over the client's CanonAction / macro-step / tap-dance values; each change hands the whole new value to the caller, which writes it through the adapter.
//
// The action fields of the behavior forms (combo and leader output, mod-morph
// pair, tap-dance taps, macro steps) and of the button map. A named macro,
// tap dance, mod-morph or hold-tap is assigned by its id, which the adapter
// keeps in step on rename and clears on delete. An action kind this form does
// not offer stays as it is until another kind is picked.
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'

import type {
    CanonAction,
    CanonMacroStep,
    CanonTapDanceStep,
    Direction,
    LayerMode,
    MouseButton,
} from '@firmware/config/types'
import { Button } from '@/ui/button'

import {
    actionKinds,
    blankAction,
    blankStep,
    DIRECTIONS,
    isRefKind,
    LAYER_MODES,
    MOUSE_BUTTONS,
    moveItem,
    refListOf,
    renumberTaps,
    STEP_KINDS,
    type ActionKind,
    type ActionRefs,
    type StepKind,
} from './actionModel'
import { Chips, DraftInput, INPUT } from './controls'
import { formatKeys, MODIFIERS, parseKeys } from './fields'

export interface ActionContext {
    layers: readonly string[]
    refs: ActionRefs
}

interface ActionProps {
    id: string
    value: CanonAction | undefined
    ctx: ActionContext
    disabled: boolean
    /** A button binding: transparent reads as the button's native behavior. */
    native?: boolean
    onChange: (next: CanonAction) => void
}

const SELECT = `${INPUT} w-auto`

/** One CanonAction: its kind, then the fields that kind has. */
export function ActionEditor({
    id,
    value,
    ctx,
    disabled,
    native = false,
    onChange,
}: ActionProps): JSX.Element {
    const kinds = actionKinds(native)
    const kind = value?.type ?? 'transparent'
    const known = kinds.some((k) => k.kind === kind)
    return (
        <div className="flex flex-wrap items-center gap-1.5">
            <select
                id={id}
                aria-label="Action"
                className={SELECT}
                value={kind}
                disabled={disabled}
                onChange={(e) =>
                    onChange(
                        blankAction(e.currentTarget.value as ActionKind, ctx),
                    )
                }
            >
                {!known && <option value={kind}>{`${kind} (kept)`}</option>}
                {kinds.map((k) => (
                    <option key={k.kind} value={k.kind}>
                        {k.label}
                    </option>
                ))}
            </select>
            {value && (
                <ActionFields
                    id={id}
                    value={value}
                    ctx={ctx}
                    disabled={disabled}
                    onChange={onChange}
                />
            )}
        </div>
    )
}

function ActionFields({
    id,
    value: a,
    ctx,
    disabled,
    onChange,
}: Omit<ActionProps, 'value' | 'native'> & {
    value: CanonAction
}): JSX.Element | null {
    if (isRefKind(a.type)) {
        const r = a as Extract<CanonAction, { ref: string }>
        const names = ctx.refs[refListOf(a.type)]
        return (
            <>
                <select
                    aria-label="Which one"
                    className={SELECT}
                    value={r.ref}
                    disabled={disabled}
                    onChange={(e) =>
                        onChange({ ...r, ref: e.currentTarget.value })
                    }
                >
                    {!r.ref && <option value="">Choose…</option>}
                    {withMissing(names, r.ref).map((n) => (
                        <option key={n} value={n}>
                            {names.includes(n) ? n : `${n} (missing)`}
                        </option>
                    ))}
                </select>
                {r.type === 'hold_tap' && (
                    <>
                        <span className="w-24">
                            <DraftInput
                                id={`${id}-hold`}
                                value={r.holdParam}
                                placeholder="Hold"
                                disabled={disabled}
                                commit={(t) => (
                                    onChange({ ...r, holdParam: t }),
                                    null
                                )}
                            />
                        </span>
                        <span className="w-24">
                            <DraftInput
                                id={`${id}-tap`}
                                value={r.tapParam}
                                placeholder="Tap"
                                disabled={disabled}
                                commit={(t) => (
                                    onChange({ ...r, tapParam: t }),
                                    null
                                )}
                            />
                        </span>
                    </>
                )}
            </>
        )
    }
    switch (a.type) {
        case 'key_press':
            return (
                <>
                    <span className="w-28">
                        <DraftInput
                            id={`${id}-key`}
                            value={a.key ? formatKeys([a.key]) : ''}
                            placeholder="e.g. A"
                            disabled={disabled}
                            commit={(t) => {
                                const { keys, bad } = parseKeys(t)
                                if (bad.length)
                                    return `Unknown key: ${bad.join(', ')}`
                                if (keys.length !== 1) return 'One key'
                                // A new key drops the spelling of the old one.
                                const next = { ...a, key: keys[0]! }
                                delete next._keySrc
                                onChange(next)
                                return null
                            }}
                        />
                    </span>
                    <Chips
                        id={`${id}-mods`}
                        options={MODIFIERS}
                        picked={a.mods ?? []}
                        disabled={disabled}
                        onChange={(mods) => {
                            const next = { ...a, mods: mods as typeof a.mods }
                            if (!mods.length) delete next.mods
                            onChange(next)
                        }}
                    />
                </>
            )
        case 'layer':
            return (
                <>
                    <select
                        aria-label="Layer mode"
                        className={SELECT}
                        value={a.mode}
                        disabled={disabled}
                        onChange={(e) =>
                            onChange({
                                ...a,
                                mode: e.currentTarget.value as LayerMode,
                            })
                        }
                    >
                        {LAYER_MODES.map((m) => (
                            <option key={m.mode} value={m.mode}>
                                {m.label}
                            </option>
                        ))}
                    </select>
                    <select
                        aria-label="Layer"
                        className={SELECT}
                        value={a.layer}
                        disabled={disabled}
                        onChange={(e) =>
                            onChange({ ...a, layer: e.currentTarget.value })
                        }
                    >
                        {!a.layer && <option value="">Choose a layer</option>}
                        {withMissing(ctx.layers, a.layer).map((l) => (
                            <option key={l} value={l}>
                                {l}
                            </option>
                        ))}
                    </select>
                </>
            )
        case 'mouse_key':
            return (
                <Pick
                    label="Button"
                    value={a.button}
                    options={MOUSE_BUTTONS}
                    disabled={disabled}
                    onPick={(b) => onChange({ ...a, button: b as MouseButton })}
                />
            )
        case 'mouse_scroll':
        case 'mouse_move':
            return (
                <Pick
                    label="Direction"
                    value={a.direction}
                    options={DIRECTIONS}
                    disabled={disabled}
                    onPick={(d) =>
                        onChange({ ...a, direction: d as Direction })
                    }
                />
            )
        default:
            return null
    }
}

function Pick({
    label,
    value,
    options,
    disabled,
    onPick,
}: {
    label: string
    value: string
    options: readonly string[]
    disabled: boolean
    onPick: (v: string) => void
}): JSX.Element {
    return (
        <select
            aria-label={label}
            className={SELECT}
            value={value}
            disabled={disabled}
            onChange={(e) => onPick(e.currentTarget.value)}
        >
            {options.map((o) => (
                <option key={o} value={o}>
                    {o}
                </option>
            ))}
        </select>
    )
}

/** `options` plus `current` when it is set but no longer listed, so a stale
 *  reference stays visible for repair. */
function withMissing(options: readonly string[], current: string): string[] {
    return current && !options.includes(current)
        ? [...options, current]
        : [...options]
}

/** Up / down / remove for one row of an ordered list. */
function RowTools({
    i,
    n,
    disabled,
    onMove,
    onRemove,
}: {
    i: number
    n: number
    disabled: boolean
    onMove: (by: -1 | 1) => void
    onRemove: () => void
}): JSX.Element {
    return (
        <span className="ml-auto flex shrink-0">
            <Button
                size="icon"
                variant="ghost"
                className="size-7"
                aria-label="Move up"
                disabled={disabled || i === 0}
                onClick={() => onMove(-1)}
            >
                <ArrowUp />
            </Button>
            <Button
                size="icon"
                variant="ghost"
                className="size-7"
                aria-label="Move down"
                disabled={disabled || i === n - 1}
                onClick={() => onMove(1)}
            >
                <ArrowDown />
            </Button>
            <Button
                size="icon"
                variant="ghost"
                className="size-7"
                aria-label="Remove"
                disabled={disabled}
                onClick={onRemove}
            >
                <X />
            </Button>
        </span>
    )
}

/** A mod-morph's pair: what it sends normally and while a listed modifier
 *  is held. */
export function ActionPairEditor({
    id,
    value,
    ctx,
    disabled,
    onChange,
}: {
    id: string
    value: [CanonAction, CanonAction] | undefined
    ctx: ActionContext
    disabled: boolean
    onChange: (next: [CanonAction, CanonAction]) => void
}): JSX.Element {
    const none: CanonAction = { type: 'none' }
    const [normal, held] = value ?? [none, none]
    return (
        <div className="flex flex-col gap-1.5">
            {(['Normally', 'With the modifier'] as const).map((label, i) => (
                <div key={label} className="flex flex-col gap-0.5">
                    <span className="text-caption text-muted-foreground">
                        {label}
                    </span>
                    <ActionEditor
                        id={`${id}-${i}`}
                        value={i === 0 ? normal : held}
                        ctx={ctx}
                        disabled={disabled}
                        onChange={(a) =>
                            onChange(i === 0 ? [a, held] : [normal, a])
                        }
                    />
                </div>
            ))}
        </div>
    )
}

/** A tap dance's taps in order: the first fires on one press, the second
 *  on two, and so on. */
export function TapsEditor({
    id,
    value,
    ctx,
    disabled,
    onChange,
}: {
    id: string
    value: CanonTapDanceStep[] | undefined
    ctx: ActionContext
    disabled: boolean
    onChange: (next: CanonTapDanceStep[]) => void
}): JSX.Element {
    const taps = value ?? []
    const set = (next: CanonTapDanceStep[]): void =>
        onChange(renumberTaps(next))
    return (
        <div id={id} className="flex flex-col gap-1.5">
            {taps.map((t, i) => (
                <div key={i} className="flex items-start gap-1.5">
                    <span className="w-14 shrink-0 pt-1.5 text-caption text-muted-foreground">
                        {i === 0 ? '1 tap' : `${i + 1} taps`}
                    </span>
                    <ActionEditor
                        id={`${id}-${i}`}
                        value={t.action}
                        ctx={ctx}
                        disabled={disabled}
                        onChange={(action) =>
                            set(
                                taps.map((x, j) =>
                                    j === i ? { ...x, action } : x,
                                ),
                            )
                        }
                    />
                    <RowTools
                        i={i}
                        n={taps.length}
                        disabled={disabled}
                        onMove={(by) => set(moveItem(taps, i, by))}
                        onRemove={() => set(taps.filter((_, j) => j !== i))}
                    />
                </div>
            ))}
            <Button
                size="sm"
                variant="outline"
                className="self-start"
                disabled={disabled}
                onClick={() =>
                    set([
                        ...taps,
                        { count: taps.length + 1, action: { type: 'none' } },
                    ])
                }
            >
                <Plus /> Add tap
            </Button>
        </div>
    )
}

/** A macro's steps, for devices without the fixed-slot macro editor. */
export function StepsEditor({
    id,
    value,
    macros,
    disabled,
    onChange,
}: {
    id: string
    value: CanonMacroStep[] | undefined
    /** Other macros this one may run. */
    macros: readonly string[]
    disabled: boolean
    onChange: (next: CanonMacroStep[]) => void
}): JSX.Element {
    const steps = value ?? []
    const put = (i: number, s: CanonMacroStep): void =>
        onChange(steps.map((x, j) => (j === i ? s : x)))
    return (
        <div id={id} className="flex flex-col gap-1.5">
            {steps.length === 0 && (
                <span className="text-caption text-muted-foreground">
                    No steps yet.
                </span>
            )}
            {steps.map((s, i) => (
                <div key={i} className="flex flex-wrap items-center gap-1.5">
                    <select
                        aria-label={`Step ${i + 1}`}
                        className={SELECT}
                        value={s.type}
                        disabled={disabled}
                        onChange={(e) =>
                            put(
                                i,
                                blankStep(
                                    e.currentTarget.value as StepKind,
                                    s,
                                    macros,
                                ),
                            )
                        }
                    >
                        {STEP_KINDS.map((k) => (
                            <option key={k.kind} value={k.kind}>
                                {k.label}
                            </option>
                        ))}
                    </select>
                    <StepFields
                        id={`${id}-${i}`}
                        step={s}
                        macros={macros}
                        disabled={disabled}
                        onChange={(n) => put(i, n)}
                    />
                    <RowTools
                        i={i}
                        n={steps.length}
                        disabled={disabled}
                        onMove={(by) => onChange(moveItem(steps, i, by))}
                        onRemove={() =>
                            onChange(steps.filter((_, j) => j !== i))
                        }
                    />
                </div>
            ))}
            <Button
                size="sm"
                variant="outline"
                className="self-start"
                disabled={disabled}
                onClick={() =>
                    onChange([...steps, blankStep('tap', steps.at(-1))])
                }
            >
                <Plus /> Add step
            </Button>
        </div>
    )
}

function StepFields({
    id,
    step: s,
    macros,
    disabled,
    onChange,
}: {
    id: string
    step: CanonMacroStep
    macros: readonly string[]
    disabled: boolean
    onChange: (next: CanonMacroStep) => void
}): JSX.Element | null {
    switch (s.type) {
        case 'tap':
        case 'press':
        case 'release':
            return (
                <span className="w-28">
                    <DraftInput
                        id={id}
                        value={s.key ? formatKeys([s.key]) : ''}
                        placeholder="e.g. A"
                        disabled={disabled}
                        commit={(t) => {
                            const { keys, bad } = parseKeys(t)
                            if (bad.length)
                                return `Unknown key: ${bad.join(', ')}`
                            if (keys.length !== 1) return 'One key'
                            onChange({ type: s.type, key: keys[0]! })
                            return null
                        }}
                    />
                </span>
            )
        case 'wait':
        case 'tap_time':
            return (
                <span className="w-24">
                    <DraftInput
                        id={id}
                        value={String(s.ms)}
                        placeholder="ms"
                        disabled={disabled}
                        commit={(t) => {
                            if (!/^\d+$/.test(t)) return 'Whole milliseconds'
                            onChange({ ...s, ms: Number(t) })
                            return null
                        }}
                    />
                </span>
            )
        case 'text':
            return (
                <span className="min-w-32 flex-1">
                    <DraftInput
                        id={id}
                        value={s.text}
                        placeholder="Text to type"
                        disabled={disabled}
                        commit={(t) => (onChange({ ...s, text: t }), null)}
                    />
                </span>
            )
        case 'call':
            return (
                <select
                    aria-label="Macro to run"
                    className={SELECT}
                    value={s.macro}
                    disabled={disabled}
                    onChange={(e) =>
                        onChange({ ...s, macro: e.currentTarget.value })
                    }
                >
                    {!s.macro && <option value="">Choose…</option>}
                    {withMissing(macros, s.macro).map((m) => (
                        <option key={m} value={m}>
                            {macros.includes(m) ? m : `${m} (missing)`}
                        </option>
                    ))}
                </select>
            )
        default:
            return null
    }
}
