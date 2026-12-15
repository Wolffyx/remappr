// pattern-check: skip — pure display helpers over the behaviorEditing snapshot; no state.
import {
    can,
    collectionStatus,
    COLLECTION_LABEL,
    type BehaviorCollectionInfo,
    type BehaviorDiagnostic,
    type BehaviorLimit,
} from './api'

const UNIT: Record<BehaviorLimit['unit'], string> = {
    count: '',
    bytes: ' B',
    depth: '',
}

/** "4/32 records · 12/128 positions"; usage only the compiler can count
 *  shows as "?/max". */
export function formatLimits(limits: readonly BehaviorLimit[]): string {
    return limits
        .map((l) => `${l.used ?? '?'}/${l.max}${UNIT[l.unit]} ${l.label}`)
        .join(' · ')
}

/** The capacity line for a collection: its reported limits, else its
 *  primary capacity, else "limits unknown" (older firmware). */
export function capacityText(info: BehaviorCollectionInfo, n: number): string {
    if (info.limits?.length) return formatLimits(info.limits)
    if (info.capacity !== null) return `${n}/${info.capacity}`
    return `${n} · limits unknown`
}

/** 'full' when a reported limit is used up, 'near' at 90 % or more. */
export function limitPressure(
    limits: readonly BehaviorLimit[] | undefined,
): 'ok' | 'near' | 'full' {
    let out: 'ok' | 'near' | 'full' = 'ok'
    for (const l of limits ?? []) {
        if (l.used === null) continue
        if (l.used >= l.max) return 'full'
        if (l.used >= l.max * 0.9) out = 'near'
    }
    return out
}

/** Why New is off, or null when it is on. A full primary capacity blocks
 *  New; edits, deletes and reuse stay allowed. */
export function createBlocked(
    info: BehaviorCollectionInfo,
    n: number,
): string | null {
    const status = collectionStatus(info)
    if (status === 'unsupported')
        return info.reason ?? 'Not built into this device.'
    if (!can(info, 'create'))
        return info.reason ?? 'This device does not allow new entries here.'
    // A multi-layer combo can occupy several records. One collection row
    // therefore does not imply one free slot in the compiled table.
    const primary = info.limits?.find((l) => l.resource === 0)
    const used = primary?.used ?? n
    const max = primary?.max ?? info.capacity
    if (max !== null && used >= max) {
        const one = COLLECTION_LABEL[info.collection].one
        return `No room for another ${one}: ${used} of ${max} used.`
    }
    return null
}

/** Sections to show: every supported collection (empty ones too, so New is
 *  reachable) and any unsupported one that still holds entries to inspect. */
export function visibleCollections(
    infos: readonly BehaviorCollectionInfo[],
    count: (info: BehaviorCollectionInfo) => number,
): BehaviorCollectionInfo[] {
    return infos.filter((i) => i.supported || count(i) > 0)
}

/** "Used 3 times", "Not used — still saved". Rule lists report 0 uses and
 *  are not "used" by anything, so they get no text. */
export function usesText(uses: number, definition: boolean): string {
    if (!definition) return ''
    if (uses === 0) return 'Not used — still saved'
    return uses === 1 ? 'Used once' : `Used ${uses} times`
}

/** "Needs 3 more position slots, 2 available" for a capacity diagnostic. */
export function diagnosticText(d: BehaviorDiagnostic): string {
    if (d.required === undefined || d.available === undefined) return d.message
    return `${d.message} (needs ${d.required}, ${d.available} available)`
}
