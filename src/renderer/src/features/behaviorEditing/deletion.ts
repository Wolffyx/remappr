// pattern-check: skip — pure wording over a DeletionPreview; no state.
import type { DeletionPreview, UsageLocation } from './api'

const EFFECT: Record<UsageLocation['effect'], string> = {
    cleared: 'Set to Block',
    removed: 'Step removed',
    ruleRemoved: 'Rule removed',
}

/** What the delete dialog says about a preview. */
export function deletionSummary(p: DeletionPreview): {
    lead: string
    blockers: string[]
    changes: { effect: string; description: string }[]
    confirm: string
} {
    const blockers = p.diagnostics
        .filter((d) => d.level === 'error')
        .map((d) => d.message)
    if (p.concealed)
        blockers.unshift(
            'A private macro on the device may use it, and its steps cannot be read back. Delete it after saving a complete trusted config, or keep it.',
        )
    const changes = p.affected
        .filter((a) => a.effect !== 'ruleRemoved')
        .map((a) => ({ effect: EFFECT[a.effect], description: a.description }))
    const n = changes.length + p.removedRules.length
    const lead = !p.allowed
        ? 'It cannot be deleted here.'
        : n === 0
          ? 'Nothing uses it. It is removed from the device on the next save.'
          : 'These change with it, and Undo restores them all.'
    return {
        lead,
        blockers,
        changes,
        confirm:
            n === 0
                ? 'Delete'
                : `Delete and change ${n} ${n === 1 ? 'use' : 'uses'}`,
    }
}
