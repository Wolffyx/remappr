// Pattern check: no GoF pattern (-) — rejected — the listing loop lifted out of useConnection unchanged, so the start page and the sidebar's Switch device share it; one async function.
import type { TransportFactory } from '@/transport/types'
import { ensureFirmwareClientsLoaded } from '@/transport/adapter/firmwareClients'
import { mergeByUid } from '@firmware/linkMerge'
import useUserSettingsStore from '@/stores/userSettingsStore'
import useDeviceMemoryStore from '@/stores/deviceMemoryStore'
import { linkKey } from './deviceKey'
import type { DeviceWithTransport } from './types'
import { rememberListedDevices } from './rememberDevices'

/** Preferred link per device (usb-ids plan Q17): the link the user pinned
 *  for the device, then USB, then BLE, then the rest. */
const LINK_RANK: Record<string, number> = { hid: 0, ble: 1, serial: 2 }
export function linkRank(d: DeviceWithTransport): number {
    const uid = d.device.uid
    const pin = uid && useUserSettingsStore.getState().preferredLinks[uid]
    if (pin === d.transport.communication) return -1
    return LINK_RANK[d.transport.communication] ?? 3
}

/** Every device the listable transports (the ones that can list and pick)
 *  offer now, one entry per physical device: links whose firmware gave the
 *  same identity uid merge, the preferred one leading (`others` holds the
 *  rest). A transport that fails to list is logged and left out. A device
 *  with a uid has its stored state moved to the uid and its links recorded
 *  (rememberListedDevices). */
export async function listDevices(
    transports: TransportFactory[],
): Promise<DeviceWithTransport[]> {
    // Discovery filters (hidFilters/hidDiscovery) read the adapter registry,
    // which is populated lazily — ensure clients are loaded first.
    await ensureFirmwareClientsLoaded()
    const listable = transports.filter((t): boolean => !!t.pick_and_connect)
    const { linkUids } = useDeviceMemoryStore.getState()
    const results = await Promise.all(
        listable.map(async (t): Promise<DeviceWithTransport[]> => {
            try {
                const list = await t.pick_and_connect?.list()
                return (list ?? []).map((d): DeviceWithTransport => {
                    // A link that told its uid only once connected (BLE).
                    const uid = d.uid ?? linkUids[linkKey(t.communication, d)]
                    return {
                        device: uid ? { ...d, uid } : d,
                        transport: t,
                        status: 'available',
                    }
                })
            } catch (e) {
                console.error(
                    'Failed to list devices for transport:',
                    t.label,
                    e,
                )
                return []
            }
        }),
    )
    const devices = mergeByUid(
        results.flat(),
        (d) => d.device.uid,
        linkRank,
    ).map(
        ({ primary, others }): DeviceWithTransport =>
            others.length ? { ...primary, others } : primary,
    )
    rememberListedDevices(devices)
    return devices
}
