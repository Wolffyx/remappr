// Pattern check: no GoF pattern (-) — rejected — one form rendering the per-collection field tables in fields.ts; every write goes through the adapter's update().
//
// The settings of one entry. Text-like fields keep a local draft and write
// on blur / Enter, so one edit is one undo step; toggles and choices write at
// once. A rename rewrites every use (the adapter does that); a taken name is
// refused and shown under the field.
import { useState } from 'react'

import useKeymapStore from '@/stores/keymapStore'
import { cn } from '@/lib/cn'

import type { BehaviorEditingApi, BehaviorEntity } from './api'
import { HexChip } from '@/features/dynamic/_shared/EntryCard'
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
}

type Value = Record<string, unknown>

const INPUT =
    'w-full rounded-md border bg-secondary px-2 py-1.5 text-control outline-none focus:border-primary disabled:opacity-60'

export function EntryForm({ api, entity, writable }: Props): JSX.Element {
    const layers = useKeymapStore(
        (s) => s.keymap?.layers.map((l) => l.name || `Layer ${l.id}`) ?? [],
    )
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
                    disabled={!editable}
                    error={error?.key === f.key ? error.msg : undefined}
                    onChange={(next) => put(f.key, next)}
                />
            ))}
        </div>
    )
}

function FieldRow({
    field,
    value,
    layers,
    disabled,
    error,
    onChange,
}: {
    field: Field
    value: unknown
    layers: readonly string[]
    disabled: boolean
    error?: string
    onChange: (next: unknown) => void
}): JSX.Element {
    const id = `be-${field.key}`
    return (
        <>
            <label htmlFor={id} className="text-control text-muted-foreground">
                {field.label}
            </label>
            <div className="min-w-0">
                <FieldInput
                    id={id}
                    field={field}
                    value={value}
                    layers={layers}
                    disabled={disabled}
                    onChange={onChange}
                />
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
    disabled,
    onChange,
}: {
    id: string
    field: Field
    value: unknown
    layers: readonly string[]
    disabled: boolean
    onChange: (next: unknown) => void
}): JSX.Element {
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
        case 'readonly':
            return (
                <span id={id} className="text-control text-muted-foreground">
                    {summarize(value)}
                </span>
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

function Chips({
    id,
    options,
    picked,
    disabled,
    onChange,
}: {
    id: string
    options: readonly string[]
    picked: readonly string[]
    disabled: boolean
    onChange: (next: string[]) => void
}): JSX.Element {
    return (
        <div id={id} role="group" className="flex flex-wrap gap-1">
            {options.map((o) => {
                const on = picked.includes(o)
                return (
                    <button
                        key={o}
                        type="button"
                        aria-pressed={on}
                        disabled={disabled}
                        onClick={() =>
                            onChange(
                                on
                                    ? picked.filter((p) => p !== o)
                                    : [...picked, o],
                            )
                        }
                        className={cn(
                            'rounded-md border px-2 py-0.5 text-caption',
                            on
                                ? 'border-primary bg-primary/15 text-foreground'
                                : 'text-muted-foreground',
                        )}
                    >
                        {o}
                    </button>
                )
            })}
        </div>
    )
}

/** Text input that writes on blur or Enter; `commit` returns an error to
 *  show, or null. Escape restores the saved value. */
function DraftInput({
    id,
    value,
    placeholder,
    disabled,
    commit,
}: {
    id: string
    value: string
    placeholder?: string
    disabled: boolean
    commit: (text: string) => string | null
}): JSX.Element {
    const [draft, setDraft] = useState<string | null>(null)
    const [err, setErr] = useState<string | null>(null)
    const done = (): void => {
        if (draft === null) return
        const t = draft.trim()
        if (t === value) return setDraft(null)
        const e = commit(t)
        setErr(e)
        if (!e) setDraft(null)
    }
    return (
        <>
            <input
                id={id}
                className={INPUT}
                value={draft ?? value}
                placeholder={placeholder}
                disabled={disabled}
                spellCheck={false}
                aria-invalid={!!err}
                onChange={(e) => setDraft(e.currentTarget.value)}
                onBlur={done}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') done()
                    if (e.key === 'Escape') {
                        setDraft(null)
                        setErr(null)
                    }
                }}
            />
            {err && (
                <p className="mt-0.5 text-caption text-danger" role="alert">
                    {err}
                </p>
            )}
        </>
    )
}
