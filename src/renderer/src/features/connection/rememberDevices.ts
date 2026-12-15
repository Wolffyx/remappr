// Pattern check: no GoF pattern (-) — rejected — pure re-key helpers plus one function applying them to the per-device stores.
//
// Per-device state moves to the device's identity uid (usb-ids plan §12, Q19):
// the first listing that shows a device with a uid moves what was stored
// under its links' older keys (USB serial or transport id) to the uid. Each
// step leaves a store untouched when there is nothing left to move, so a
// second listing changes nothing.
import useDeviceMemoryStore from '@/stores/deviceMemoryStore'
import useDevicePreviewStore from '@/stores/devicePreviewStore'
import useProfileBackupStore, {
    isPortableKey,
} from '@/stores/profileBackupStore'
import useUserSettingsStore from '@/stores/userSettingsStore'
import { legacyDeviceKey } from './deviceKey'
import type { DeviceWithTransport } from './types'

/** `record` with the entries under `from` moved to `to`; an entry already
 *  under `to` wins (it was written under the uid, so it is the newer).
 *  The same object when no key of `from` is present or `keep` refuses all. */
export function rekeyRecord<T>(
    record: Record<string, T>,
    from: readonly string[],
    to: string,
    keep: (key: string, value: T) => boolean = () => true,
): Record<string, T> {
    const moving = from.filter(
        (k) => k !== to && k in record && keep(k, record[k]),
    )
    if (!moving.length) return record
    const out = { ...record }
    for (const k of moving) {
        if (!(to in out)) out[to] = out[k]
        delete out[k]
    }
    return out
}

/** A roster key (features/sidebar/useDeviceRoster) re-keyed: the device's
 *  own `dev:<key>` and its dongle nodes' `node:<key>:<node>`. */
function rekeyRosterKey(
    key: string,
    from: readonly string[],
    to: string,
): string {
    for (const k of from) {
        if (key === `dev:${k}`) return `dev:${to}`
        if (key.startsWith(`node:${k}:`))
            return `node:${to}:${key.slice(`node:${k}:`.length)}`
    }
    return key
}

/** `keys` (pins, recents) re-keyed, duplicates dropped keeping the first.
 *  The same array when nothing changed. */
export function rekeyRosterKeys(
    keys: readonly string[],
    from: readonly string[],
    to: string,
): string[] {
    const mapped = keys.map((k) => rekeyRosterKey(k, from, to))
    if (mapped.every((k, i) => k === keys[i])) return keys as string[]
    return [...new Set(mapped)]
}

/** `keys` with each one `moves` names replaced, duplicates dropped keeping
 *  the first. The same array when nothing moved. */
export function moveKeys(
    keys: readonly string[],
    moves: ReadonlyMap<string, string>,
): string[] {
    if (!keys.some((k) => moves.has(k))) return keys as string[]
    return [...new Set(keys.map((k) => moves.get(k) ?? k))]
}

/** Pins and recents of dongle nodes move from their per-dongle roster key to
 *  the device's own (`dev:<uid>`) once the node told its uid (Q21), so the
 *  device keeps them whichever link it is reached over. */
export function rememberNodeUids(moves: ReadonlyMap<string, string>): void {
    if (!moves.size) return
    useUserSettingsStore.setState((s) => {
        const pinnedDevices = moveKeys(s.pinnedDevices, moves)
        const recentDevices = moveKeys(s.recentDevices, moves)
        return pinnedDevices === s.pinnedDevices &&
            recentDevices === s.recentDevices
            ? s
            : { pinnedDevices, recentDevices }
    })
}

/** The keys a listed device's links stored state under before the uid. */
function legacyKeys(d: DeviceWithTransport, uid: string): string[] {
    return [d, ...(d.others ?? [])]
        .map((l) => legacyDeviceKey(l.device))
        .filter((k) => k !== uid)
}

/** Move each uid-identified device's older entries to its uid, and record
 *  its config version and links. Devices without a uid are left alone. */
export function rememberListedDevices(devices: DeviceWithTransport[]): void {
    for (const d of devices) {
        const uid = d.device.uid
        if (!uid) continue
        const from = legacyKeys(d, uid)
        if (from.length) {
            useDevicePreviewStore.setState((s) => ({
                snapshots: rekeyRecord(s.snapshots, from, uid),
            }))
            // A backup under the hardware serial stays: backupKey finds it
            // there whatever the device's list key is.
            useProfileBackupStore.setState((s) => ({
                backups: rekeyRecord(
                    s.backups,
                    from,
                    uid,
                    (k, b) => !isPortableKey(k, b),
                ),
            }))
            useUserSettingsStore.setState((s) => ({
                autoConnectDeviceId:
                    s.autoConnectDeviceId &&
                    from.includes(s.autoConnectDeviceId)
                        ? uid
                        : s.autoConnectDeviceId,
                pinnedDevices: rekeyRosterKeys(s.pinnedDevices, from, uid),
                recentDevices: rekeyRosterKeys(s.recentDevices, from, uid),
            }))
            useDeviceMemoryStore.setState((s) => ({
                devices: rekeyRecord(s.devices, from, uid),
            }))
        }
        useDeviceMemoryStore.getState().recordSeen(uid, {
            configVersion: d.device.configVersion,
            links: [d, ...(d.others ?? [])].map(
                (l) => l.transport.communication,
            ),
        })
    }
}
