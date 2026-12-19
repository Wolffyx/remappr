// Pattern check: Strategy (Tier 1) — applied — pluggable discovery providers per communication kind
// Import from the narrow registry/adapter modules rather than the '@firmware'
// barrel: the barrel re-exports transport-client symbols that pull heavy deps,
// and this file only needs the adapter list + type.
import { getAdapters } from '@firmware/registry'
import {
    hidFiltersOf,
    type FirmwareAdapter,
    type ListedIdentity,
} from '@firmware/adapter'

// Single-filter discovery (the Electron HID path) uses the FIRST adapter that
// declares a filter. With lazy/parallel client loading the registration order is
// nondeterministic, so it can't rely on which client imported first — each
// adapter declares its own weight (Discovery.priority) and the winner is pinned
// by that. No firmware is named here.
function adaptersByPriority(): readonly FirmwareAdapter[] {
    return [...getAdapters()].sort(
        (a, b) => (b.discovery.priority ?? 0) - (a.discovery.priority ?? 0),
    )
}

export interface BleDiscovery {
    serviceUuid: string
    charUuid: string
}

export interface HidDiscovery {
    vendorIds?: number[]
    usagePage?: number
    usage?: number
    /** Feature report to read while listing (adapter identify()). */
    identityReport?: { reportId: number; length: number }
}

export interface HidFilter {
    vendorId?: number
    productId?: number
    usagePage?: number
    usage?: number
}

export function bleDiscovery(): BleDiscovery | null {
    for (const adapter of adaptersByPriority()) {
        const ble = adapter.discovery.ble
        if (ble) return { serviceUuid: ble.serviceUuid, charUuid: ble.charUuid }
    }
    return null
}

export function hidDiscovery(): HidDiscovery | null {
    return hidDiscoveryAll()[0] ?? null
}

// pattern-check: skip — thin aggregator over the adapter registry, sibling of
// hidDiscovery/hidFilters; no GoF abstraction (the file's Strategy already covers it).
// Every registered adapter's HID filters, highest-priority first. The Electron
// HID path enumerates against ALL of them (match-any) so non-primary firmwares
// (QMK/VIA, Keychron) still surface — distinct usage pages (Remappr 0xFF52 and
// its legacy 0xFF00, VIA 0xFF60, …) can't collapse into one filter, so they
// travel as a list. An adapter may declare several (hidFiltersOf).
export function hidDiscoveryAll(): HidDiscovery[] {
    return adaptersByPriority().flatMap((adapter) =>
        hidFiltersOf(adapter.discovery).map((hid) => ({
            vendorIds: hid.vendorIds,
            usagePage: hid.usagePage,
            usage: hid.usage,
            ...(hid.identityReport
                ? { identityReport: hid.identityReport }
                : {}),
        })),
    )
}

/** The display name of the adapter behind each hidDiscoveryAll() entry, in
 *  the same order (diagnostics: which adapter claimed an interface). */
export function hidDiscoveryOwners(): string[] {
    return adaptersByPriority().flatMap((adapter) =>
        hidFiltersOf(adapter.discovery).map(() => adapter.displayName),
    )
}

/** The display name of the adapter whose BLE service bleDiscovery() uses. */
export function bleDiscoveryOwner(): string | undefined {
    return adaptersByPriority().find((a) => a.discovery.ble)?.displayName
}

// WebHID requestDevice() takes a filters array — emit one filter per
// registered adapter so all firmware variants surface in the chooser.
export function hidFilters(): HidFilter[] {
    const out: HidFilter[] = []
    for (const hid of hidDiscoveryAll()) {
        const vids =
            hid.vendorIds && hid.vendorIds.length > 0
                ? hid.vendorIds
                : [undefined]
        for (const vendorId of vids) {
            out.push({
                vendorId,
                usagePage: hid.usagePage,
                usage: hid.usage,
            })
        }
    }
    return out
}

// pattern-check: skip — thin lookup over the adapter registry, sibling of the
// discovery helpers above; no firmware is named here.
/** Who the first adapter that recognises an identity Feature report says
 *  it is, or undefined (not a firmware this app knows by report). */
export function identifyReport(report: Uint8Array): ListedIdentity | undefined {
    for (const adapter of adaptersByPriority()) {
        const id = adapter.identify?.(report)
        if (id) return id
    }
    return undefined
}
