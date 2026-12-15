// Pattern check: no GoF pattern (-) — rejected — presentational list + form over the adapter's behaviorEditing facade; every edit is one adapter call.
//
// One collection of a node's draft (plan §4–§5): every saved entry, bound or
// not, with New, Duplicate, Delete (previewed), order for rule lists and
// Undo / Redo. The capacity line shows the device's limits; a full table
// still allows edits, deletes and reuse. Nothing here talks to the device:
// the dock's Save commits the whole draft.
import { useMemo, useState } from 'react'
import {
    ArrowDown,
    ArrowUp,
    Copy,
    Plus,
    Redo2,
    Trash2,
    Undo2,
} from 'lucide-react'
import { toast } from 'sonner'

import { cn } from '@/lib/cn'
import { Button } from '@/ui/button'

import {
    blankValue,
    can,
    collectionStatus,
    COLLECTION_LABEL,
    isDefinition,
    type BehaviorCollectionInfo,
    type BehaviorEditingApi,
    type DeletionPreview,
    type EntityRef,
} from './api'
import {
    capacityText,
    createBlocked,
    diagnosticText,
    limitPressure,
    usesText,
} from './collections'
import { DeleteEntryDialog } from './DeleteEntryDialog'
import { EntryForm } from './EntryForm'

interface Props {
    api: BehaviorEditingApi
    info: BehaviorCollectionInfo
    /** Opens the full step editor for a macro, when the device has one. */
    onEditSteps?: (macroIndex: number) => void
}

export function CollectionPanel({
    api,
    info,
    onEditSteps,
}: Props): JSX.Element {
    const { collection } = info
    const entries = api.list(collection)
    const revision = api.revision()
    const [picked, setPicked] = useState<string | null>(null)
    const [preview, setPreview] = useState<DeletionPreview | null>(null)
    const status = collectionStatus(info)
    const label = COLLECTION_LABEL[collection]
    const definition = isDefinition(collection)
    const blocked = createBlocked(info, entries.length)
    const pressure = limitPressure(info.limits)

    // validate() compiles the whole draft; once per draft revision.
    const diagnostics = useMemo(
        () => {
            try {
                return api.validate()
            } catch {
                return []
            }
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps -- revision is the draft's identity
        [api, revision],
    )
    const mine = diagnostics.filter(
        (d) => !d.entity || d.entity.collection === collection,
    )

    const index = picked ? entries.findIndex((e) => e.ref.id === picked) : -1
    const at = index >= 0 ? index : entries.length ? 0 : -1
    const entity = at >= 0 ? entries[at] : undefined

    const act = (what: string, run: () => void): void => {
        try {
            run()
        } catch (e) {
            toast.error(`Could not ${what}`, {
                description: e instanceof Error ? e.message : String(e),
            })
        }
    }
    const ruleLabel = (ref: EntityRef): string =>
        api.get(ref as never)?.label ??
        `${COLLECTION_LABEL[ref.collection].one} ${ref.id}`

    return (
        <div className="-m-4 grid h-[min(40vh,calc(46vh-5rem))] min-h-72 grid-cols-[17rem_minmax(0,1fr)]">
            <aside
                aria-label={label.many}
                className="flex min-h-0 flex-col border-r border-border"
            >
                <div className="flex items-center gap-1 border-b border-border px-3 py-2">
                    <span
                        className={cn(
                            'flex-1 truncate text-caption tabular-nums',
                            pressure === 'full'
                                ? 'text-danger'
                                : pressure === 'near'
                                  ? 'text-warning'
                                  : 'text-muted-foreground',
                        )}
                        title="Used / available on this device"
                    >
                        {capacityText(info, entries.length)}
                    </span>
                    <Button
                        size="icon"
                        variant="ghost"
                        className="size-7"
                        aria-label="Undo"
                        disabled={!api.canUndo()}
                        onClick={() => api.undo()}
                    >
                        <Undo2 />
                    </Button>
                    <Button
                        size="icon"
                        variant="ghost"
                        className="size-7"
                        aria-label="Redo"
                        disabled={!api.canRedo()}
                        onClick={() => api.redo()}
                    >
                        <Redo2 />
                    </Button>
                </div>
                <ul className="min-h-0 flex-1 overflow-auto py-1">
                    {entries.map((e, i) => (
                        <li key={e.ref.id}>
                            <button
                                type="button"
                                aria-current={i === at ? 'true' : undefined}
                                onClick={() => setPicked(e.ref.id)}
                                className={cn(
                                    'flex w-full flex-col items-start px-3 py-1.5 text-left',
                                    i === at
                                        ? 'bg-secondary'
                                        : 'hover:bg-secondary/60',
                                )}
                            >
                                <span className="w-full truncate text-control font-medium">
                                    {e.label || `Untitled ${label.one}`}
                                </span>
                                <span className="text-caption text-muted-foreground">
                                    {e.editable
                                        ? usesText(e.usageCount, definition)
                                        : 'View only'}
                                </span>
                            </button>
                        </li>
                    ))}
                    {entries.length === 0 && (
                        <li className="px-3 py-2 text-control text-muted-foreground">
                            No {label.many.toLowerCase()} yet.
                        </li>
                    )}
                </ul>
                <div className="border-t border-border p-2">
                    <Button
                        size="sm"
                        variant="outline"
                        className="w-full"
                        disabled={!!blocked}
                        title={blocked ?? undefined}
                        onClick={() =>
                            act(`add a ${label.one}`, () =>
                                setPicked(
                                    api.create(
                                        collection,
                                        blankValue(collection),
                                    ).id,
                                ),
                            )
                        }
                    >
                        <Plus /> New {label.one}
                    </Button>
                    {blocked && status === 'editable' && (
                        <p className="mt-1 text-caption text-muted-foreground">
                            {blocked}
                        </p>
                    )}
                </div>
            </aside>
            <section className="min-h-0 overflow-auto p-4">
                {status !== 'editable' && (
                    <p className="mb-3 text-caption text-warning" role="status">
                        {status === 'unsupported'
                            ? (info.reason ??
                              'This device was built without these. Saved ones stay listed so you can look at or delete them.')
                            : (info.reason ?? 'View only on this device.')}
                    </p>
                )}
                {mine.length > 0 && (
                    <ul className="mb-3 space-y-0.5 text-caption" role="status">
                        {mine.map((d, i) => (
                            <li
                                key={i}
                                className={
                                    d.level === 'error'
                                        ? 'text-danger'
                                        : 'text-warning'
                                }
                            >
                                {diagnosticText(d)}
                            </li>
                        ))}
                    </ul>
                )}
                {entity ? (
                    <>
                        <div className="mb-3 flex flex-wrap items-center gap-1.5">
                            {collection === 'macros' &&
                                onEditSteps &&
                                entity.editable && (
                                    <Button
                                        size="sm"
                                        onClick={() => onEditSteps(at)}
                                    >
                                        Edit steps
                                    </Button>
                                )}
                            {can(info, 'create') && (
                                <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={!!blocked}
                                    title={blocked ?? undefined}
                                    onClick={() =>
                                        act('duplicate it', () =>
                                            setPicked(
                                                api.duplicate(
                                                    entity.ref as never,
                                                ).id,
                                            ),
                                        )
                                    }
                                >
                                    <Copy /> Duplicate
                                </Button>
                            )}
                            {!definition && can(info, 'update') && (
                                <>
                                    <Button
                                        size="icon"
                                        variant="ghost"
                                        className="size-8"
                                        aria-label="Move up"
                                        disabled={at === 0}
                                        onClick={() =>
                                            act('move it', () =>
                                                api.move(entity.ref, at - 1),
                                            )
                                        }
                                    >
                                        <ArrowUp />
                                    </Button>
                                    <Button
                                        size="icon"
                                        variant="ghost"
                                        className="size-8"
                                        aria-label="Move down"
                                        disabled={at === entries.length - 1}
                                        onClick={() =>
                                            act('move it', () =>
                                                api.move(entity.ref, at + 1),
                                            )
                                        }
                                    >
                                        <ArrowDown />
                                    </Button>
                                </>
                            )}
                            {can(info, 'delete') && (
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    className="ml-auto text-danger"
                                    onClick={() =>
                                        act('preview the deletion', () =>
                                            setPreview(
                                                api.previewDelete(entity.ref),
                                            ),
                                        )
                                    }
                                >
                                    <Trash2 /> Delete
                                </Button>
                            )}
                        </div>
                        <EntryForm
                            api={api}
                            entity={entity}
                            writable={can(info, 'update')}
                            legacySteps={!!onEditSteps}
                        />
                    </>
                ) : (
                    <p className="text-control text-muted-foreground">
                        {blocked && status !== 'editable'
                            ? blocked
                            : `Add a ${label.one} with New. It is kept on the device even before you put it on a key.`}
                    </p>
                )}
            </section>
            {preview && (
                <DeleteEntryDialog
                    api={api}
                    preview={preview}
                    ruleLabel={ruleLabel}
                    onPreview={setPreview}
                />
            )}
        </div>
    )
}
