// pattern-check: skip — small shared inputs of the behavior forms (moved out of EntryForm so the action editors reuse them).
import { useState } from 'react'

import { cn } from '@/lib/cn'

export const INPUT =
    'w-full rounded-md border bg-secondary px-2 py-1.5 text-control outline-none focus:border-primary disabled:opacity-60'

export function Chips({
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
export function DraftInput({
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
