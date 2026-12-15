// Pattern check: no GoF pattern (-) — rejected — one form rendering the per-collection field tables in fields.ts; every write goes through the adapter's update().
//
// The settings of one entry. Text-like fields keep a local draft and write
// on blur / Enter, so one edit is one undo step; toggles and choices write at
// once. A rename rewrites every use (the adapter does that); a taken name is
// refused and shown under the field.
import { useState } from 'react'

import type {
    CanonAction,
    CanonMacroStep,
    CanonTapDanceStep,
} from '@firmware/config/types'

import useConnectionStore from '@/stores/connectionStore'
import useKeymapStore from '@/stores/keymapStore'

import type { BehaviorEditingApi, BehaviorEntity } from './api'
import { HexChip } from '@/features/dynamic/_shared/EntryCard'
import {
    ActionEditor,
    ActionPairEditor,
    StepsEditor,
    TapsEditor,
    type ActionContext,
} from './ActionEditor'
import { buttonsOf } from './buttons'
import { Chips, DraftInput, INPUT } from './controls'
import {
    FIELDS,
    FLAVORS,
    formatKeys,
    MODIFIERS,
    parseKeys,
    parsePositions,
    summarize,
    type Field,
} from './fields'

interface Props {
    api: BehaviorEditingApi
    entity: BehaviorEntity
    writable: boolean
    /** Macro steps are edited in the device's fixed-slot macro editor. */
    legacySteps?: boolean
}

type Value = Record<string, unknown>

export function EntryForm({
    api,
    entity,
    writable,
    legacySteps = false,
}: Props): JSX.Element {
    // Select the store's own array (a stable reference) and derive names
    // here: a selector returning a fresh array re-renders forever.
    const keymapLayers = useKeymapStore((s) => s.keymap?.layers)
    const service = useConnectionStore((s) => s.service)
    const buttons = buttonsOf(service)
    // A mouse or joystick names the layers of its own button keymap.
    const layers = buttons
        ? buttons.layers().map((l) => l.name)
        : (keymapLayers?.map((l) => l.name || `Layer ${l.id}`) ?? [])
    const ctx: ActionContext = {
        layers,
        refs: {
            macros: api.list('macros').map((e) => e.value.id),
            tapDances: api.list('tapDances').map((e) => e.value.id),
            modMorphs: api.list('modMorphs').map((e) => e.value.id),
            holdTaps: api.list('holdTaps').map((e) => e.value.id),
        },
    }
    const [error, setError] = useState<{ key: string; msg: string } | null>(
        null,
    )
    const value = entity.value as unknown as Value
    const editable = writable && entity.editable
    const put = (key: string, next: unknown): void => {
        const v: Value = { ...value }
        if (next === undefined || next === '') delete v[key]
        else v[key] = next
        try {
            api.update(entity.ref, v as never)
            setError(null)
        } catch (e) {
            setError({ key, msg: e instanceof Error ? e.message : String(e) })
        }
    }

    return (
        <div className="grid grid-cols-[9rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
            {entity.blockedReason && (
                <p className="col-span-2 text-caption text-warning">
                    {entity.blockedReason}
                </p>
            )}
            {FIELDS[entity.ref.collection].map((f) => (
                <FieldRow
                    key={`${entity.ref.id}:${f.key}`}
                    field={f}
                    value={value[f.key]}
                    layers={layers}
                    ctx={ctx}
                    self={
                        entity.ref.collection === 'macros'
                            ? entity.label
                            : undefined
                    }
                    legacySteps={legacySteps}
                    disabled={!editable}
                    error={error?.key === f.key ? error.msg : undefined}
                    onChange={(next) => put(f.key, next)}
                />
            ))}
        </div>
    )
}

interface InputProps {
    field: Field
    value: unknown
    layers: readonly string[]
    ctx: ActionContext
    /** The macro being edited, which its own steps may not run. */
    self?: string
    legacySteps: boolean
    disabled: boolean
    onChange: (next: unknown) => void
}

function FieldRow({
    error,
    ...input
}: InputProps & { error?: string }): JSX.Element {
    const { field } = input
    const id = `be-${field.key}`
    return (
        <>
            <label htmlFor={id} className="text-control text-muted-foreground">
                {field.label}
            </label>
            <div className="min-w-0">
                <FieldInput id={id} {...input} />
                {error && (
                    <p className="mt-0.5 text-caption text-danger" role="alert">
                        {error}
                    </p>
                )}
            </div>
        </>
    )
}

function FieldInput({
    id,
    field,
    value,
    layers,
    ctx,
    self,
    legacySteps,
    disabled,
    onChange,
}: InputProps & { id: string }): JSX.Element {
    switch (field.type) {
        case 'text':
            return (
                <DraftInput
                    id={id}
                    value={(value as string | undefined) ?? ''}
                    disabled={disabled}
                    commit={(t) => (onChange(t), null)}
                />
            )
        case 'ms':
            return (
                <DraftInput
                    id={id}
                    value={value === undefined ? '' : String(value)}
                    placeholder="Default"
                    disabled={disabled}
                    commit={(t) => {
                        if (t === '') return (onChange(undefined), null)
                        if (!/^\d+$/.test(t)) return 'Whole milliseconds'
                        onChange(Number(t))
                        return null
                    }}
                />
            )
        case 'positions':
            return (
                <DraftInput
                    id={id}
                    value={((value as number[] | undefined) ?? []).join(', ')}
                    placeholder="e.g. 3, 4"
                    disabled={disabled}
                    commit={(t) => {
                        const p = parsePositions(t)
                        if (!p) return 'Key positions, separated by commas'
                        onChange(p.length ? p : undefined)
                        return null
                    }}
                />
            )
        case 'key':
        case 'keys':
            return (
                <DraftInput
                    id={id}
                    value={
                        field.type === 'key'
                            ? formatKeys(value ? [value as string] : [])
                            : formatKeys(value as string[] | undefined)
                    }
                    placeholder={field.type === 'key' ? 'e.g. A' : 'e.g. G, H'}
                    disabled={disabled}
                    commit={(t) => {
                        const { keys, bad } = parseKeys(t)
                        if (bad.length) return `Unknown key: ${bad.join(', ')}`
                        if (field.type === 'key') {
                            if (keys.length > 1) return 'One key'
                            onChange(keys[0])
                        } else onChange(keys)
                        return null
                    }}
                />
            )
        case 'bool':
            return (
                <input
                    id={id}
                    type="checkbox"
                    checked={!!value}
                    disabled={disabled}
                    onChange={(e) =>
                        onChange(e.currentTarget.checked || undefined)
                    }
                />
            )
        case 'flavor':
            return (
                <select
                    id={id}
                    className={INPUT}
                    value={(value as string | undefined) ?? ''}
                    disabled={disabled}
                    onChange={(e) =>
                        onChange(e.currentTarget.value || undefined)
                    }
                >
                    <option value="">Default</option>
                    {FLAVORS.map((f) => (
                        <option key={f} value={f}>
                            {f}
                        </option>
                    ))}
                </select>
            )
        case 'layer':
            return (
                <select
                    id={id}
                    className={INPUT}
                    value={(value as string | undefined) ?? ''}
                    disabled={disabled}
                    onChange={(e) => onChange(e.currentTarget.value)}
                >
                    <option value="">Choose a layer</option>
                    {withCurrent(layers, value ? [value as string] : []).map(
                        (l) => (
                            <option key={l} value={l}>
                                {l}
                            </option>
                        ),
                    )}
                </select>
            )
        case 'layers':
            return (
                <Chips
                    id={id}
                    options={withCurrent(layers, (value as string[]) ?? [])}
                    picked={(value as string[] | undefined) ?? []}
                    disabled={disabled}
                    onChange={(next) =>
                        onChange(next.length ? next : undefined)
                    }
                />
            )
        case 'mods':
            return (
                <Chips
                    id={id}
                    options={MODIFIERS}
                    picked={(value as string[] | undefined) ?? []}
                    disabled={disabled}
                    onChange={(next) =>
                        onChange(next.length ? next : undefined)
                    }
                />
            )
        case 'usage':
            return disabled ? (
                <span className="font-mono text-control">
                    {String(value ?? 0)}
                </span>
            ) : (
                <HexChip
                    value={(value as number | undefined) ?? 0}
                    mask={0xff}
                    onChange={(v) => onChange(v)}
                />
            )
        case 'action':
            return (
                <ActionEditor
                    id={id}
                    value={value as CanonAction | undefined}
                    ctx={ctx}
                    disabled={disabled}
                    onChange={onChange}
                />
            )
        case 'actionPair':
            return (
                <ActionPairEditor
                    id={id}
                    value={value as [CanonAction, CanonAction] | undefined}
                    ctx={ctx}
                    disabled={disabled}
                    onChange={onChange}
                />
            )
        case 'taps':
            return (
                <TapsEditor
                    id={id}
                    value={value as CanonTapDanceStep[] | undefined}
                    ctx={ctx}
                    disabled={disabled}
                    onChange={onChange}
                />
            )
        case 'steps':
            // The fixed-slot editor ("Edit steps") owns them where it exists.
            return legacySteps ? (
                <span id={id} className="text-control text-muted-foreground">
                    {summarize(value)}
                </span>
            ) : (
                <StepsEditor
                    id={id}
                    value={value as CanonMacroStep[] | undefined}
                    macros={ctx.refs.macros.filter((m) => m !== self)}
                    disabled={disabled}
                    onChange={onChange}
                />
            )
    }
}

/** Layer names the device has, plus any the entry names that are gone, so a
 *  stale reference stays visible for repair instead of vanishing. */
function withCurrent(
    options: readonly string[],
    current: readonly string[],
): string[] {
    return [...options, ...current.filter((c) => !options.includes(c))]
}
