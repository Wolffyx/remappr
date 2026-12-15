// pattern-check: skip — plain records and a payload validator for the diagnostics panel (usb-ids plan §12.3.7); no abstraction.
import type { HidInterfaceDiag } from '@shared/ipc-types'
import type { DeviceWithTransport } from './types'

/** uid: the identity report named a device; no-identity: no report, or one
 *  no adapter knows; unreadable: the interface could not be opened (on
 *  Linux, permissions); not-read: nothing asks for one before connecting. */
export type IdentityResult = 'uid' | 'no-identity' | 'unreadable' | 'not-read'

/** One interface a transport saw on the last scan, as the panel shows it. */
export interface InterfaceDiagnostic {
    transport: 'hid' | 'ble'
    id: string
    label: string
    vidPid?: string
    usage?: string
    identity: IdentityResult
    uid?: string
    /** What the OS said when the identity read failed. */
    error?: string
    /** The adapter whose discovery filter took it; none: not listed. */
    adapter?: string
}

const hex4 = (n: number): string =>
    n.toString(16).padStart(4, '0').toUpperCase()

/** The panel's record for a HID interface: `owners[i]` names the adapter
 *  behind discovery filter i, `identify` turns an identity report into a uid. */
export function hidRecord(
    d: HidInterfaceDiag,
    owners: readonly string[],
    identify: (report: Uint8Array) => string | undefined,
): InterfaceDiagnostic {
    const uid =
        d.identity === 'read' && d.identityReport
            ? identify(Uint8Array.from(d.identityReport))
            : undefined
    const identity: IdentityResult =
        d.identity === 'open-failed'
            ? 'unreadable'
            : d.identity === 'not-asked'
              ? 'not-read'
              : uid
                ? 'uid'
                : 'no-identity'
    const adapter = d.filter >= 0 ? owners[d.filter] : undefined
    return {
        transport: 'hid',
        id: d.path,
        label: d.product || 'HID interface',
        vidPid: `${hex4(d.vendorId)}:${hex4(d.productId)}`,
        ...(d.usagePage !== undefined
            ? { usage: `${hex4(d.usagePage)}:${hex4(d.usage ?? 0)}` }
            : {}),
        identity,
        ...(uid ? { uid } : {}),
        ...(d.error ? { error: d.error } : {}),
        ...(adapter ? { adapter } : {}),
    }
}

/** The panel's records for the BLE links a listing returned (merged entries
 *  included); BLE reads no identity before connecting. */
export function bleRecords(
    listed: readonly DeviceWithTransport[],
    adapter: string | undefined,
): InterfaceDiagnostic[] {
    return listed
        .flatMap((d) => [d, ...(d.others ?? [])])
        .filter((d) => d.transport.communication === 'ble')
        .map(
            ({ device }): InterfaceDiagnostic => ({
                transport: 'ble',
                id: device.id,
                label: device.label,
                identity: device.uid ? 'uid' : 'not-read',
                ...(device.uid ? { uid: device.uid } : {}),
                ...(adapter ? { adapter } : {}),
            }),
        )
}

const IDENTITY_STATES = new Set<HidInterfaceDiag['identity']>([
    'read',
    'not-asked',
    'open-failed',
    'read-failed',
])
const isU16 = (v: unknown): v is number =>
    Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 0xffff
const isByte = (v: unknown): boolean =>
    Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 255

function parseOne(raw: unknown): HidInterfaceDiag | null {
    if (!raw || typeof raw !== 'object') return null
    const r = raw as Record<string, unknown>
    if (typeof r.path !== 'string' || !r.path) return null
    if (!isU16(r.vendorId) || !isU16(r.productId)) return null
    if (!Number.isInteger(r.filter) || (r.filter as number) < -1) return null
    const identity = r.identity as HidInterfaceDiag['identity']
    if (!IDENTITY_STATES.has(identity)) return null
    const report = r.identityReport
    const reportOk =
        Array.isArray(report) && report.length <= 256 && report.every(isByte)
    return {
        path: r.path,
        vendorId: r.vendorId,
        productId: r.productId,
        ...(isU16(r.usagePage) ? { usagePage: r.usagePage } : {}),
        ...(isU16(r.usage) ? { usage: r.usage } : {}),
        ...(typeof r.product === 'string' ? { product: r.product } : {}),
        filter: r.filter as number,
        identity,
        ...(reportOk ? { identityReport: report as number[] } : {}),
        ...(typeof r.error === 'string' ? { error: r.error } : {}),
    }
}

/** The HID_DIAGNOSTICS reply, checked at the IPC boundary: entries that are
 *  not well-formed are dropped. */
export function parseHidDiagnostics(raw: unknown): HidInterfaceDiag[] {
    if (!Array.isArray(raw)) return []
    return raw.map(parseOne).filter((d): d is HidInterfaceDiag => d !== null)
}

/** Whether a failure reads like the OS refusing access (Linux hidraw without
 *  a udev rule: EACCES, or node-hid's "cannot open device"). */
export function looksLikePermission(message: string): boolean {
    return /EACCES|EPERM|permission|access denied|cannot open device/i.test(
        message,
    )
}

let lastError: { message: string; at: number } | null = null

/** Remember the last failed connect (it was only a toast before). */
export function noteConnectError(message: string): void {
    lastError = { message, at: Date.now() }
}

export function lastConnectError(): { message: string; at: number } | null {
    return lastError
}
