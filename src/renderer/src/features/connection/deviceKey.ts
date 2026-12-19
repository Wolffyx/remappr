// Pattern check: no GoF pattern (-) — rejected — one fallback rule as a function.
import type { AvailableDevice } from '@/transport/types'
import type { LinkKind } from '@/stores/userSettingsStore'
import type { DeviceWithTransport } from './types'

/** How `d` reaches its device: its transport, or a dongle it is bonded to. */
export const linkKind = (
    d: Pick<DeviceWithTransport, 'relay' | 'transport'>,
): LinkKind => (d.relay ? 'dongle' : d.transport.communication)

/**
 * The key per-device state is stored under (snapshots, auto-connect, profile
 * backups, recents, pins, nickname): the identity uid when its firmware told
 * one (the same over every link), else the identity the transport reads (a
 * USB serial), else the transport's own id. An OS path such as /dev/hidrawN
 * changes on a replug, a device-reported serial does not.
 */
export function deviceKey(
    device: Pick<AvailableDevice, 'id' | 'key' | 'uid'>,
): string {
    return device.uid ?? device.key ?? device.id
}

/** One link of a device, for remembering the uid its firmware told after
 *  connecting (a BLE address cannot be read before): the transport kind plus
 *  the link's own key. */
export function linkKey(
    communication: string,
    device: Pick<AvailableDevice, 'id' | 'key'>,
): string {
    return `${communication}:${legacyDeviceKey(device)}`
}

/** The key a device's state was stored under before it had a uid. */
export function legacyDeviceKey(
    device: Pick<AvailableDevice, 'id' | 'key'>,
): string {
    return device.key ?? device.id
}
