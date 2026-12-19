// Pattern check: no GoF pattern (-) — rejected — presentational editor over the client's NodeButtonMapApi; every edit is one setBinding / addLayer / removeLayer call, saved by the dock's ordinary commit.
//
// The layered button map of a mouse or joystick (plan v3 §1). Button N is
// position N. On the base layer an unset button keeps its native behavior;
// above it, it falls through to the layer below; Block consumes the press.
// A button a direct action owns ignores every layer: its engine bindings are
// shown as shadowed, with a switch that hands the button to the engine.
import { useEffect, useReducer, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import type { KeyboardService } from '@firmware'
import { cn } from '@/lib/cn'
import { Button } from '@/ui/button'

import { ActionEditor, type ActionContext } from './ActionEditor'
import { actionSummary } from './actionModel'
import type { BehaviorEditingApi } from './api'
import {
    cellState,
    layerBindings,
    withoutDirect,
    type ButtonCellState,
    type NodeButtonMapApi,
} from './buttons'

const STATE_TEXT: Record<ButtonCellState, string> = {
    native: 'Native',
    fallsThrough: 'Layer below',
    blocked: 'Blocked',
    engine: 'Remapped',
}

interface Props {
    service: KeyboardService
    buttons: NodeButtonMapApi
    api: BehaviorEditingApi
}

export function ButtonMapPanel({ service, buttons, api }: Props): JSX.Element {
    const [, bump] = useReducer((n: number) => n + 1, 0)
    const draft = service.device?.draft
    useEffect(() => buttons.onChanged(bump), [buttons])
    // The shadowed set follows the device document's direct actions.
    useEffect(() => draft?.onChanged(bump), [draft])

    const [layer, setLayer] = useState(0)
    const [picked, setPicked] = useState<number | null>(null)

    const layers = buttons.layers()
    // No keymap yet: one native base layer; the first edit creates it.
    const names = layers.length ? layers.map((l) => l.name) : ['Base']
    const at = Math.min(layer, names.length - 1)
    const bindings = layerBindings(layers, at, buttons.positions)
    const shadowed = buttons.shadowed()
    const readOnly = buttons.readOnly()
    const ctx: ActionContext = {
        layers: names,
        refs: {
            macros: api.list('macros').map((e) => e.value.id),
            tapDances: api.list('tapDances').map((e) => e.value.id),
            modMorphs: api.list('modMorphs').map((e) => e.value.id),
            holdTaps: api.list('holdTaps').map((e) => e.value.id),
        },
    }
    const act = (what: string, fn: () => void): void => {
        try {
            fn()
        } catch (e) {
            toast.error(
                `Couldn't ${what}: ${e instanceof Error ? e.message : String(e)}`,
            )
        }
    }
    const toEngine = (position: number): void => {
        const doc = draft?.get()
        const next = doc && withoutDirect(doc, position)
        if (next) act('switch the button', () => draft!.set(next))
    }

    return (
        <div className="flex flex-col gap-3">
            {readOnly && (
                <p className="text-caption text-muted-foreground">
                    The button map is read-only on this connection.
                </p>
            )}
            <div
                role="tablist"
                aria-label="Button layers"
                className="flex flex-wrap items-center gap-1"
            >
                {names.map((n, i) => (
                    <button
                        key={`${i}:${n}`}
                        type="button"
                        role="tab"
                        aria-selected={i === at}
                        onClick={() => {
                            setLayer(i)
                            setPicked(null)
                        }}
                        className={cn(
                            'rounded-md border px-2 py-0.5 text-caption',
                            i === at
                                ? 'border-primary bg-primary/15 text-foreground'
                                : 'text-muted-foreground',
                        )}
                    >
                        {n}
                    </button>
                ))}
                <Button
                    size="sm"
                    variant="ghost"
                    disabled={readOnly || names.length >= buttons.maxLayers}
                    title={
                        names.length >= buttons.maxLayers
                            ? `This device holds ${buttons.maxLayers} layers`
                            : undefined
                    }
                    onClick={() =>
                        act('add a layer', () => {
                            // The first layer above an empty keymap also
                            // creates the base.
                            if (!layers.length)
                                buttons.setBinding(0, 0, bindings[0]!)
                            setLayer(buttons.addLayer())
                            setPicked(null)
                        })
                    }
                >
                    <Plus /> Layer
                </Button>
                {at > 0 && (
                    <Button
                        size="sm"
                        variant="ghost"
                        className="ml-auto text-danger"
                        disabled={readOnly}
                        onClick={() =>
                            act('remove the layer', () => {
                                buttons.removeLayer(at)
                                setLayer(at - 1)
                                setPicked(null)
                            })
                        }
                    >
                        <Trash2 /> Remove layer
                    </Button>
                )}
            </div>
            <ul className="flex flex-col divide-y rounded-md border">
                {bindings.map((b, i) => {
                    const state = cellState(b, at)
                    const isShadowed = shadowed.has(i)
                    const open = picked === i
                    return (
                        <li key={i} className="flex flex-col gap-2 px-2 py-1.5">
                            <button
                                type="button"
                                aria-expanded={open}
                                onClick={() => setPicked(open ? null : i)}
                                className="flex items-center gap-2 text-left text-control"
                            >
                                <span className="w-20 shrink-0 font-medium">
                                    Button {i + 1}
                                </span>
                                <span
                                    className={cn(
                                        'min-w-0 flex-1 truncate',
                                        isShadowed && 'line-through opacity-60',
                                    )}
                                >
                                    {actionSummary(b, at === 0)}
                                </span>
                                <span
                                    className={cn(
                                        'shrink-0 text-caption',
                                        isShadowed
                                            ? 'text-warning'
                                            : 'text-muted-foreground',
                                    )}
                                >
                                    {isShadowed
                                        ? 'Shadowed by a direct action'
                                        : STATE_TEXT[state]}
                                </span>
                            </button>
                            {open && (
                                <div className="flex flex-col gap-1.5 pb-1">
                                    {isShadowed && (
                                        <p className="flex flex-wrap items-center gap-2 text-caption text-warning">
                                            A direct action in the device
                                            settings owns this button, so every
                                            layer below is ignored.
                                            <Button
                                                size="sm"
                                                variant="outline"
                                                disabled={readOnly || !draft}
                                                onClick={() => toEngine(i)}
                                            >
                                                Use the layers instead
                                            </Button>
                                        </p>
                                    )}
                                    <ActionEditor
                                        id={`btn-${at}-${i}`}
                                        value={b}
                                        ctx={ctx}
                                        native={at === 0}
                                        disabled={readOnly}
                                        onChange={(a) =>
                                            act('change the button', () =>
                                                buttons.setBinding(at, i, a),
                                            )
                                        }
                                    />
                                </div>
                            )}
                        </li>
                    )
                })}
            </ul>
        </div>
    )
}
