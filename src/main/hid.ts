// Pattern check: no GoF pattern (-) — rejected — thin node-hid wrapper for IPC handlers; module-level connection state mirrors src/main/serial.ts and src/main/bluez.ts shape.
// Main-process HID transport for VIA-style 32-byte report keyboards.
// Uses node-hid; loaded lazily so packaging without the native module
// (e.g. browser-only Vite preview) doesn't blow up at import time.

import type { BrowserWindow } from 'electron'
import {
    type HidInterfaceDiag,
    type HidMousePayload,
    IpcEvents,
} from '../shared/ipc-types'
import { createLogger } from '../shared/logger'

const log = createLogger('hid')

export interface HidDeviceInfo {
    id: string
    label: string
    /** Stable across replugs: the USB serial the device reports. */
    key?: string
    /** The Feature report its filter's identityReport named, without the id. */
    identityReport?: number[]
}

export interface HidEventCallbacks {
    onData: (data: number[]) => void
    onDisconnected: () => void
}

export interface HidDiscoveryFilter {
    vendorIds?: number[]
    usagePage?: number
    usage?: number
    /** A Feature report to read (never write) from a matching interface
     *  while listing; the adapter's identify() turns it into a uid. */
    identityReport?: { reportId: number; length: number }
}

interface NodeHidDevice {
    path?: string
    vendorId: number
    productId: number
    product?: string
    manufacturer?: string
    serialNumber?: string
    usagePage?: number
    usage?: number
    interface?: number
}

interface HidLike {
    on(event: 'data', cb: (data: Buffer) => void): void

    on(event: 'error', cb: (err: Error) => void): void

    write(data: number[]): number

    /** `data[0]` is the report id. */
    sendFeatureReport(data: number[]): number

    /** Answers the report id followed by the payload. */
    getFeatureReport(reportId: number, length: number): number[]

    close(): void
}

interface NodeHidModule {
    devices: () => NodeHidDevice[]
    devicesAsync: () => Promise<NodeHidDevice[]>
    HID: new (path: string) => HidLike
}

let cachedModule: NodeHidModule | null = null
// A failed load stays failed: the hotplug poll would otherwise retry the
// import and warn every 2 s on a build without the native module.
let loadFailed = false

async function loadNodeHid(): Promise<NodeHidModule | null> {
    if (cachedModule) return cachedModule
    if (loadFailed) return null
    try {
        const mod = (await import('node-hid')) as unknown as
            | NodeHidModule
            | { default: NodeHidModule }
        cachedModule =
            'devices' in mod
                ? (mod as NodeHidModule)
                : (mod as { default: NodeHidModule }).default
        return cachedModule
    } catch (err) {
        log.warn('node-hid unavailable:', err)
        loadFailed = true
        return null
    }
}

interface ActiveHidConnection {
    device: HidLike
    path: string
    callbacks: HidEventCallbacks
}

let activeConnection: ActiveHidConnection | null = null

// Last successful enumeration's device-path set. connectHidDevice() rejects
// any path that wasn't surfaced by listHidDevices() — a compromised renderer
// can't pass an arbitrary OS path (e.g. /dev/hidraw* a non-keyboard device,
// or platform-specific raw device handles) into node-hid.
let knownDevicePaths = new Set<string>()

function matchesFilter(d: NodeHidDevice, filter: HidDiscoveryFilter): boolean {
    if (filter.vendorIds && filter.vendorIds.length > 0) {
        if (!filter.vendorIds.includes(d.vendorId)) return false
    }
    if (
        filter.usagePage !== undefined &&
        d.usagePage !== undefined &&
        d.usagePage !== filter.usagePage
    ) {
        return false
    }
    if (
        filter.usage !== undefined &&
        d.usage !== undefined &&
        d.usage !== filter.usage
    ) {
        return false
    }
    return true
}

const hex4 = (n: number): string => n.toString(16).padStart(4, '0')

/** A key that survives a replug (the path, /dev/hidrawN, does not): vid, pid
 *  and the USB serial number, when the device reports one. */
export function hidDeviceKey(d: NodeHidDevice): string | undefined {
    const sn = d.serialNumber?.trim()
    if (!sn) return undefined
    return `hid:${hex4(d.vendorId)}:${hex4(d.productId)}:${sn}`
}

function buildLabel(d: NodeHidDevice): string {
    const parts: string[] = []
    if (d.product) parts.push(d.product)
    else if (d.manufacturer) parts.push(d.manufacturer)
    parts.push(
        `${d.vendorId.toString(16).padStart(4, '0').toUpperCase()}:${d.productId.toString(16).padStart(4, '0').toUpperCase()}`,
    )
    if (d.serialNumber) parts.push(d.serialNumber)
    return parts.join(' · ')
}

type IdentityRead = Pick<
    HidInterfaceDiag,
    'identity' | 'identityReport' | 'error'
>

// Identity reports read while listing, by path: read once per interface (the
// renderer lists again on every hotplug), never re-read while it stays.
const identityByPath = new Map<string, IdentityRead>()

// Listed paths whose identity changes while they stay (a dongle listing its
// nodes), with the report to read: the hotplug poll re-reads them.
let livePaths = new Map<string, { reportId: number; length: number }>()

// What the last listing saw, for the diagnostics panel.
let lastDiagnostics: HidInterfaceDiag[] = []

/** Read Feature report `want.reportId` (`want.length` bytes) from @p path: a
 *  read only. The active connection is asked directly, any other interface is
 *  opened and closed. A failure says whether the open or the read failed. */
function readIdentityReport(
    mod: NodeHidModule,
    path: string,
    want: { reportId: number; length: number },
): IdentityRead {
    const cached = identityByPath.get(path)
    if (cached !== undefined) return cached
    const got = readIdentityUncached(mod, path, want)
    identityByPath.set(path, got)
    return got
}

function readIdentityUncached(
    mod: NodeHidModule,
    path: string,
    want: { reportId: number; length: number },
): IdentityRead {
    const own = activeConnection?.path === path ? activeConnection.device : null
    let dev: HidLike
    try {
        dev = own ?? new mod.HID(path)
    } catch (err) {
        log.debug('identity open failed:', path, err)
        return { identity: 'open-failed', error: errorText(err) }
    }
    try {
        const r = dev.getFeatureReport(
            validReportId(want.reportId),
            want.length + 1,
        )
        return {
            identity: 'read',
            identityReport: Array.from(r.slice(1, 1 + want.length)),
        }
    } catch (err) {
        log.debug('identity read failed:', path, err)
        return { identity: 'read-failed', error: errorText(err) }
    } finally {
        if (!own) closeQuietly(dev)
    }
}

const errorText = (err: unknown): string =>
    err instanceof Error ? err.message : String(err)

// Vendor-defined usage pages (0xFF00–0xFFFF) are where configuration
// interfaces live; one no filter took still shows in diagnostics.
const VENDOR_USAGE_PAGE = 0xff00

/** What the last listHidDevices() saw, per interface. */
export function lastHidDiagnostics(): HidInterfaceDiag[] {
    return lastDiagnostics
}

/** Re-read each live path's identity; true when one changed since it was
 *  listed (a node of a dongle came or went). */
function liveIdentityChanged(mod: NodeHidModule): boolean {
    let changed = false
    for (const [path, want] of livePaths) {
        const fresh = readIdentityUncached(mod, path, want)
        const seen = identityByPath.get(path)
        if (
            fresh.identity === 'read' &&
            fresh.identityReport?.join() !== seen?.identityReport?.join()
        ) {
            identityByPath.set(path, fresh)
            changed = true
        }
    }
    return changed
}

// pattern-check: skip — signature change (single filter → filter array) on an
// existing function; match-any enumeration, no GoF abstraction.
export async function listHidDevices(
    filters: HidDiscoveryFilter[],
    live: readonly string[] = [],
): Promise<HidDeviceInfo[]> {
    const mod = await loadNodeHid()
    if (!mod) return []
    try {
        const all = mod.devices()
        const devices: HidDeviceInfo[] = []
        const diags: HidInterfaceDiag[] = []
        const nextLive = new Map<string, { reportId: number; length: number }>()
        for (const d of all) {
            if (!d.path) continue
            // Match-any across every registered firmware family's filter (an
            // empty list means no firmware is registered, so surface nothing
            // rather than every HID device on the machine).
            const filter = filters.findIndex((f) => matchesFilter(d, f))
            const vendorPage = (d.usagePage ?? 0) >= VENDOR_USAGE_PAGE
            if (filter < 0 && !vendorPage) continue
            const want =
                filter < 0
                    ? undefined
                    : filters.find(
                          (f) => f.identityReport && matchesFilter(d, f),
                      )?.identityReport
            if (want && live.includes(d.path)) {
                identityByPath.delete(d.path) // read it fresh
                nextLive.set(d.path, want)
            }
            const read: IdentityRead = want
                ? readIdentityReport(mod, d.path, want)
                : { identity: 'not-asked' }
            diags.push({
                path: d.path,
                vendorId: d.vendorId,
                productId: d.productId,
                ...(d.usagePage !== undefined
                    ? { usagePage: d.usagePage }
                    : {}),
                ...(d.usage !== undefined ? { usage: d.usage } : {}),
                ...(d.product ? { product: d.product } : {}),
                filter,
                ...read,
            })
            if (filter < 0) continue
            const key = hidDeviceKey(d)
            devices.push({
                id: d.path,
                label: buildLabel(d),
                ...(key ? { key } : {}),
                ...(read.identityReport
                    ? { identityReport: read.identityReport }
                    : {}),
            })
        }
        lastDiagnostics = diags
        livePaths = nextLive
        knownDevicePaths = new Set(devices.map((d) => d.id))
        for (const p of identityByPath.keys())
            if (!knownDevicePaths.has(p)) identityByPath.delete(p)
        return devices
    } catch (err) {
        log.error('list failed:', err)
        return []
    }
}

const GENERIC_DESKTOP_PAGE = 0x01
const MOUSE_USAGE = 0x02

function mouseName(d: NodeHidDevice): string {
    return d.product || (d.manufacturer ? `${d.manufacturer} mouse` : 'Mouse')
}

// pattern-check: skip — second enumeration beside listHidDevices; filters the
// same node-hid list by usage, no GoF abstraction.
/**
 * Every HID mouse the OS lists, one per unit (a mouse exposes several
 * collections; vid:pid:serial collapses them). Enumeration only: the paths are
 * NOT added to knownDevicePaths, so none of these can be opened through
 * HID_CONNECT.
 */
export async function listHidMice(): Promise<HidMousePayload[]> {
    const mod = await loadNodeHid()
    if (!mod) return []
    try {
        const units = new Map<string, HidMousePayload>()
        for (const d of mod.devices()) {
            if (d.usagePage !== GENERIC_DESKTOP_PAGE) continue
            if (d.usage !== MOUSE_USAGE) continue
            const key = `${d.vendorId}:${d.productId}:${d.serialNumber ?? ''}`
            if (units.has(key)) continue
            units.set(key, {
                name: mouseName(d),
                vendorId: d.vendorId,
                productId: d.productId,
                ...(d.serialNumber ? { serialNumber: d.serialNumber } : {}),
            })
        }
        return [...units.values()]
    } catch (err) {
        log.error('mouse list failed:', err)
        return []
    }
}

export async function connectHidDevice(
    devicePath: string,
    callbacks: HidEventCallbacks,
): Promise<string> {
    if (activeConnection) {
        await disconnectHidDevice()
    }
    if (!knownDevicePaths.has(devicePath)) {
        throw new Error('Unknown HID device path; call listHidDevices first')
    }
    const mod = await loadNodeHid()
    if (!mod) {
        throw new Error('node-hid module unavailable')
    }
    let device: HidLike
    try {
        device = new mod.HID(devicePath)
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        // macOS 10.15+ gates some HID collections behind Input Monitoring
        // (TCC); the open just fails with a generic error, so point the user
        // at the actual remediation.
        if (process.platform === 'darwin') {
            throw new Error(
                `Failed to open HID device: ${msg}. macOS may be blocking raw HID access — allow Remappr under System Settings → Privacy & Security → Input Monitoring, then relaunch the app.`,
            )
        }
        throw new Error(`Failed to open HID device: ${msg}`)
    }
    activeConnection = { device, path: devicePath, callbacks }

    device.on('data', (data: Buffer) => {
        if (activeConnection?.device !== device) return
        callbacks.onData(Array.from(new Uint8Array(data)))
    })
    // node-hid raises 'error' on unplug or a failed read. The handle is dead
    // but still open: close it, or every unplug leaks the hidraw fd and the
    // read thread (L4.2). A replaced device was already closed by disconnect.
    device.on('error', (err: Error) => {
        log.error('device error:', err)
        if (activeConnection?.device !== device) return
        activeConnection = null
        closeQuietly(device)
        callbacks.onDisconnected()
    })
    return devicePath
}

export async function writeHid(data: Uint8Array): Promise<void> {
    if (!activeConnection) {
        throw new Error('No active HID connection')
    }
    // node-hid.write() prepends a report id of 0x00 when the buffer
    // length is exactly the report size; on Windows the report id MUST
    // be the first byte. Caller is expected to pass the 32-byte VIA
    // payload — we prepend 0x00 here to satisfy the Windows convention.
    const wire = new Array<number>(data.length + 1)
    wire[0] = 0x00
    for (let i = 0; i < data.length; i++) wire[i + 1] = data[i]
    activeConnection.device.write(wire)
}

// pattern-check: skip — two thin node-hid calls beside writeHid, no abstraction.
const MAX_FEATURE_PAYLOAD = 4096

function activeDevice(): HidLike {
    if (!activeConnection) throw new Error('No active HID connection')
    return activeConnection.device
}

function validReportId(reportId: number): number {
    if (!Number.isInteger(reportId) || reportId < 0 || reportId > 255) {
        throw new Error('Invalid HID report id')
    }
    return reportId
}

/** Send feature report `reportId` with `payload` (the id is added here). */
export async function sendHidFeature(
    reportId: number,
    payload: Uint8Array,
): Promise<void> {
    if (payload.length > MAX_FEATURE_PAYLOAD) {
        throw new Error('HID feature report too long')
    }
    activeDevice().sendFeatureReport([validReportId(reportId), ...payload])
}

// pattern-check: skip — bug fix inside the node-hid feature read: strip the id unconditionally.
/** Read `length` payload bytes of feature report `reportId`. hidapi always
 *  answers with the report id in front; it is stripped here. */
export async function getHidFeature(
    reportId: number,
    length: number,
): Promise<Uint8Array> {
    if (
        !Number.isInteger(length) ||
        length < 1 ||
        length > MAX_FEATURE_PAYLOAD
    ) {
        throw new Error('Invalid HID feature report length')
    }
    const got = activeDevice().getFeatureReport(
        validReportId(reportId),
        length + 1,
    )
    return Uint8Array.from(got.slice(1, 1 + length))
}

function closeQuietly(device: HidLike): void {
    try {
        device.close()
    } catch (err) {
        log.warn('close failed:', err)
    }
}

export async function disconnectHidDevice(): Promise<void> {
    if (!activeConnection) return
    const { device } = activeConnection
    activeConnection = null
    closeQuietly(device)
}

/** Whether a node-hid handle is open (the error and close paths reset it). */
export function hasActiveHidConnection(): boolean {
    return activeConnection !== null
}

const HID_HOTPLUG_POLL_MS = 2000

// pattern-check: skip — sibling of startSerialDevicePolling; a timer and a
// fingerprint compare, no GoF abstraction.
/**
 * node-hid has no hotplug events, so poll its device list and tell the
 * renderer when the set of HID paths changes; it re-lists with its own
 * filters. Without this a HID-only device (Remappr) neither appears nor
 * disappears under Electron until a manual Refresh (L4.6). The first pass
 * only takes the baseline. Returns a stop function.
 */
export function startHidDevicePolling(
    getWindows: () => BrowserWindow[],
    intervalMs: number = HID_HOTPLUG_POLL_MS,
): () => void {
    let last: string | null = null
    let stopped = false
    // A slow enumeration must not stack up ticks behind it.
    let inFlight = false

    const tick = async (): Promise<void> => {
        if (inFlight) return
        inFlight = true
        try {
            await poll()
        } finally {
            inFlight = false
        }
    }

    const poll = async (): Promise<void> => {
        const mod = await loadNodeHid()
        if (!mod || stopped) return
        let fp: string
        try {
            // devicesAsync enumerates off the main thread: the sync
            // devices() blocks every IPC for tens of ms on a busy bus.
            const list = await mod.devicesAsync()
            fp = [...new Set(list.map((d) => d.path ?? ''))].sort().join('\n')
        } catch (err) {
            log.warn('hotplug poll failed:', err)
            return
        }
        if (stopped) return
        const changed =
            (last !== null && fp !== last) || liveIdentityChanged(mod)
        last = fp
        if (!changed) return
        for (const w of getWindows()) {
            if (!w.isDestroyed()) {
                w.webContents.send(IpcEvents.HID_DEVICES_CHANGED)
            }
        }
    }

    const id = setInterval(() => void tick(), intervalMs)
    void tick()
    return (): void => {
        stopped = true
        clearInterval(id)
    }
}
