// Pattern check: Adapter (Tier 1) — extended — bridges navigator.hid (WebHID) into firmware Transport contract; mirrors src/renderer/src/transport/web-serial.ts.
import type { Transport } from '@firmware'
import type { AvailableDevice } from '@/transport/types'
import type { HidInterfaceDiag } from '@shared/ipc-types'
import { registerTransport } from '@/transport/adapter/registry'
import {
    type HidDiscovery,
    identifyReport,
} from '@/transport/adapter/discovery'

export interface HidFilter {
    vendorId?: number
    productId?: number
    usagePage?: number
    usage?: number
}

const deviceRegistry = new Map<string, HIDDevice>()

function makeId(d: HIDDevice, fallbackIndex: number): string {
    return `web-hid:${d.vendorId.toString(16)}:${d.productId.toString(16)}:${fallbackIndex}`
}

function deviceLabel(d: HIDDevice): string {
    if (d.productName && d.productName.trim() !== '') return d.productName
    return `HID ${d.vendorId.toString(16)}:${d.productId.toString(16)}`
}

function hasWebHid(): boolean {
    return typeof navigator !== 'undefined' && 'hid' in navigator
}

function deviceMatchesFilters(d: HIDDevice, filters: HidFilter[]): boolean {
    if (filters.length === 0) return true
    return filters.some((f) => {
        if (f.vendorId !== undefined && d.vendorId !== f.vendorId) return false
        if (f.productId !== undefined && d.productId !== f.productId)
            return false
        if (f.usagePage !== undefined || f.usage !== undefined) {
            const collMatch = d.collections.some((c) => {
                if (f.usagePage !== undefined && c.usagePage !== f.usagePage)
                    return false
                if (f.usage !== undefined && c.usage !== f.usage) return false
                return true
            })
            if (!collMatch) return false
        }
        return true
    })
}

const matchesDiscovery = (d: HIDDevice, f: HidDiscovery): boolean =>
    (!f.vendorIds?.length || f.vendorIds.includes(d.vendorId)) &&
    d.collections.some(
        (c) =>
            (f.usagePage === undefined || c.usagePage === f.usagePage) &&
            (f.usage === undefined || c.usage === f.usage),
    )

const errorText = (err: unknown): string =>
    err instanceof Error ? err.message : String(err)

// What the last listing saw, per granted device (settings → Diagnostics).
let lastDiagnostics: HidInterfaceDiag[] = []

export function lastWebHidDiagnostics(): HidInterfaceDiag[] {
    return lastDiagnostics
}

/** A granted device's diagnostics record, its identity Feature report read
 *  when the matching filter names one (a read; opened and closed when it was
 *  not open already). */
async function grantedDiag(
    d: HIDDevice,
    id: string,
    identity: HidDiscovery[],
): Promise<HidInterfaceDiag> {
    const filter = identity.findIndex((f) => matchesDiscovery(d, f))
    const want = identity.find(
        (f) => f.identityReport && matchesDiscovery(d, f),
    )?.identityReport
    const c = d.collections[0]
    const base: HidInterfaceDiag = {
        path: id,
        vendorId: d.vendorId,
        productId: d.productId,
        ...(c?.usagePage !== undefined ? { usagePage: c.usagePage } : {}),
        ...(c?.usage !== undefined ? { usage: c.usage } : {}),
        ...(d.productName ? { product: d.productName } : {}),
        filter,
        identity: 'not-asked',
    }
    if (!want) return base
    const wasOpen = d.opened
    try {
        if (!wasOpen) await d.open()
    } catch (err) {
        return { ...base, identity: 'open-failed', error: errorText(err) }
    }
    try {
        const view = await d.receiveFeatureReport(want.reportId)
        return {
            ...base,
            identity: 'read',
            identityReport: Array.from(
                featurePayload(view, want.reportId, want.length),
            ),
        }
    } catch (err) {
        return { ...base, identity: 'read-failed', error: errorText(err) }
    } finally {
        if (!wasOpen && d.opened) await d.close().catch(() => undefined)
    }
}

export async function listGrantedDevices(
    filters: HidFilter[],
    identity: HidDiscovery[] = [],
): Promise<AvailableDevice[]> {
    if (!hasWebHid()) return []
    const devices = await navigator.hid.getDevices()
    deviceRegistry.clear()
    const granted = devices.map((d, i) => ({ d, id: makeId(d, i) }))
    // Every granted device gets a record, matched or not: a device granted
    // but filtered out is what the diagnostics panel is for. A timer re-list
    // reads again only the devices that list nodes; the rest keep their last
    // record.
    const only = liveOnly
    liveOnly = false
    const diags = await Promise.all(
        granted.map(({ d, id }) => {
            const last = lastDiag.get(d)
            return only && last && !listsNodes(last)
                ? { ...last, path: id }
                : grantedDiag(d, id, identity)
        }),
    )
    granted.forEach(({ d }, i) => lastDiag.set(d, diags[i]))
    lastDiagnostics = diags
    const listed = granted.flatMap(({ d, id }, i): AvailableDevice[] => {
        if (!deviceMatchesFilters(d, filters)) return []
        deviceRegistry.set(id, d)
        const report = diags[i].identityReport
        const known = report
            ? identifyReport(Uint8Array.from(report))
            : undefined
        return [{ id, label: deviceLabel(d), ...known }]
    })
    liveListed = listed.some((d) => d.nodes)
    return listed
}

// A listed device's identity lists nodes (a dongle): list again on a timer, so
// a node coming or going shows (WebHID has no event for it).
let liveListed = false
const LIVE_POLL_MS = 2_000
// The next listing was asked for by that timer.
let liveOnly = false
// Each granted device's record from the listing before.
const lastDiag = new WeakMap<HIDDevice, HidInterfaceDiag>()

function listsNodes(diag: HidInterfaceDiag): boolean {
    const report = diag.identityReport
    return !!report && !!identifyReport(Uint8Array.from(report))?.nodes
}

async function openTransport(device: HIDDevice): Promise<Transport> {
    const { writable: responseWritable, readable } = new TransformStream<
        Uint8Array,
        Uint8Array
    >()
    const responseWriter = responseWritable.getWriter()

    const onInputReport = async (e: HIDInputReportEvent): Promise<void> => {
        const view = e.data
        const buf = new Uint8Array(
            view.buffer,
            view.byteOffset,
            view.byteLength,
        )
        try {
            await responseWriter.write(buf)
        } catch {
            /* stream closed */
        }
    }
    device.addEventListener('inputreport', onInputReport)

    // WebHID fires one navigator-level `disconnect` per unplugged device.
    // Ending the readable on our device's unplug is what lets the client fire
    // onClosed at once, instead of the editor sitting on a gone device until
    // an RPC times out (L4.6).
    const detach = (): void => {
        device.removeEventListener('inputreport', onInputReport)
        navigator.hid.removeEventListener('disconnect', onDisconnect)
    }
    const onDisconnect = (e: Event): void => {
        if ((e as HIDConnectionEvent).device !== device) return
        detach()
        responseWriter.close().catch(() => {})
    }
    navigator.hid.addEventListener('disconnect', onDisconnect)

    if (!device.opened) {
        await device.open().catch((err: unknown) => {
            detach()
            throw err
        })
    }

    let reportId = 0
    for (const c of device.collections) {
        const out = c.outputReports?.[0]
        if (out && typeof out.reportId === 'number') {
            reportId = out.reportId
            break
        }
    }

    const abortController = new AbortController()

    const writable = new WritableStream<Uint8Array>({
        async write(chunk) {
            const copy = new Uint8Array(chunk.byteLength)
            copy.set(chunk)
            await device.sendReport(reportId, copy)
        },
    })

    const abortCb = async (): Promise<void> => {
        detach()
        try {
            await responseWriter.close()
        } catch {
            /* already closed */
        }
        try {
            await device.close()
        } catch {
            /* already closed */
        }
    }
    abortController.signal.addEventListener('abort', abortCb, { once: true })

    return {
        label: deviceLabel(device),
        abortController,
        readable,
        writable,
        vid: device.vendorId,
        pid: device.productId,
        feature: {
            send: (reportId, payload) =>
                device.sendFeatureReport(reportId, payload.slice()),
            receive: async (reportId, length) => {
                const view = await device.receiveFeatureReport(reportId)
                return featurePayload(view, reportId, length)
            },
        },
    }
}

// pattern-check: skip — one pure byte-normalising helper beside the transport, no abstraction.
/** Chrome hands a numbered feature report back with its id in front; the
 *  Transport contract wants the payload alone. */
export function featurePayload(
    view: DataView,
    reportId: number,
    length: number,
): Uint8Array {
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
    const prefixed = bytes.length > length && bytes[0] === reportId
    return (prefixed ? bytes.subarray(1) : bytes).slice(0, length)
}

export async function connectToGrantedDevice(
    device: AvailableDevice,
): Promise<Transport> {
    const d = deviceRegistry.get(device.id)
    if (!d) {
        throw new Error(
            'Selected HID device is no longer available. Refresh the list.',
        )
    }
    return openTransport(d)
}

export async function requestAndConnect(
    filters: HidFilter[],
): Promise<Transport> {
    if (!hasWebHid()) throw new Error('WebHID not supported')
    const devices = await navigator.hid.requestDevice({ filters })
    const d = devices[0]
    if (!d) throw new Error('No HID device selected')
    const id = makeId(d, deviceRegistry.size)
    deviceRegistry.set(id, d)
    return openTransport(d)
}

// pattern-check: skip — sibling capability utility, no abstraction
export async function forgetGrantedDevice(deviceId: string): Promise<void> {
    const d = deviceRegistry.get(deviceId)
    if (!d) return
    const forget = (d as HIDDevice & { forget?: () => Promise<void> }).forget
    if (typeof forget === 'function') {
        await forget.call(d).catch(() => undefined)
    }
    deviceRegistry.delete(deviceId)
}

export function onDevicesChanged(cb: () => void): () => void {
    if (!hasWebHid()) return () => undefined
    const handler = (): void => cb()
    navigator.hid.addEventListener('connect', handler)
    navigator.hid.addEventListener('disconnect', handler)
    const timer = setInterval(() => {
        if (!liveListed) return
        liveOnly = true
        cb()
    }, LIVE_POLL_MS)
    return () => {
        clearInterval(timer)
        navigator.hid.removeEventListener('connect', handler)
        navigator.hid.removeEventListener('disconnect', handler)
    }
}

registerTransport({
    id: 'web:hid',
    envs: 'web',
    create(ctx) {
        if (!hasWebHid()) return null
        const filters = ctx.hidFilters()
        const identity = ctx.hidDiscoveryAll()
        return {
            label: 'HID',
            communication: 'hid',
            pick_and_connect: {
                list: () => listGrantedDevices(filters, identity),
                connect: connectToGrantedDevice,
            },
            request_new: () => requestAndConnect(filters),
            forgetDevice: (device) => forgetGrantedDevice(device.id),
        }
    },
    subscribeChanges(_ctx, cb) {
        return onDevicesChanged(cb)
    },
})
