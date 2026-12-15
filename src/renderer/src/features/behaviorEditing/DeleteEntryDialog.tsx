// Pattern check: no GoF pattern (-) — rejected — presentational confirm dialog over the adapter's deletion preview; the adapter owns planning and applying.
//
// Deleting a saved entry (plan §5.4): show every use the deletion changes and
// every rule it removes, then apply exactly that preview in one undoable
// step. If the draft changed while the dialog was open the adapter rejects the
// stale preview; the dialog then shows the fresh one to confirm again.
import { useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/ui/button'
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/ui/dialog'

import type { BehaviorEditingApi, DeletionPreview } from './api'
import { deletionSummary } from './deletion'

interface Props {
    api: BehaviorEditingApi
    preview: DeletionPreview
    /** Label of a removed rule, for the "Rules removed" list. */
    ruleLabel: (ref: DeletionPreview['removedRules'][number]) => string
    onPreview: (preview: DeletionPreview | null) => void
}

export function DeleteEntryDialog({
    api,
    preview,
    ruleLabel,
    onPreview,
}: Props): JSX.Element {
    const [stale, setStale] = useState(false)
    const s = deletionSummary(preview)
    const confirm = (): void => {
        try {
            api.applyDelete(preview)
        } catch {
            // The draft moved on: preview it again rather than apply a guess.
            setStale(true)
            onPreview(api.previewDelete(preview.target))
            return
        }
        onPreview(null)
        toast.success(`Deleted ${preview.label}`, {
            description: 'Not saved to the device yet.',
            action: { label: 'Undo', onClick: () => api.undo() },
        })
    }

    return (
        <Dialog open onOpenChange={(open) => !open && onPreview(null)}>
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>Delete {preview.label}?</DialogTitle>
                    <DialogDescription>{s.lead}</DialogDescription>
                </DialogHeader>
                {stale && (
                    <p className="text-caption text-warning" role="status">
                        Something changed since this preview opened. Check the
                        list again.
                    </p>
                )}
                {s.blockers.length > 0 && (
                    <ul className="list-disc space-y-1 pl-5 text-control text-danger">
                        {s.blockers.map((m, i) => (
                            <li key={i}>{m}</li>
                        ))}
                    </ul>
                )}
                {s.changes.length > 0 && (
                    <section aria-label="Uses that change">
                        <h3 className="mb-1 text-control font-semibold">
                            Uses that change
                        </h3>
                        <ul className="max-h-48 space-y-1 overflow-auto text-control">
                            {s.changes.map((c, i) => (
                                <li key={i} className="flex gap-2">
                                    <span className="font-medium">
                                        {c.effect}
                                    </span>
                                    <span className="text-muted-foreground">
                                        {c.description}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    </section>
                )}
                {preview.removedRules.length > 0 && (
                    <section aria-label="Rules removed">
                        <h3 className="mb-1 text-control font-semibold">
                            Rules removed
                        </h3>
                        <ul className="max-h-32 list-disc space-y-1 overflow-auto pl-5 text-control">
                            {preview.removedRules.map((r) => (
                                <li key={`${r.collection}:${r.id}`}>
                                    {ruleLabel(r)}
                                </li>
                            ))}
                        </ul>
                    </section>
                )}
                <DialogFooter>
                    <Button variant="ghost" onClick={() => onPreview(null)}>
                        Cancel
                    </Button>
                    {preview.allowed && (
                        <Button variant="destructive" onClick={confirm}>
                            {s.confirm}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
