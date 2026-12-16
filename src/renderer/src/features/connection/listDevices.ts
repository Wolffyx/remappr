// Pattern check: no GoF pattern (-) — rejected — the listing loop lifted out of useConnection unchanged, so the start page and the sidebar's Switch device share it; one async function.
import type { TransportFactory } from '@/transport/types'
import { ensureFirmwareClientsLoaded } from '@/transport/adapter/firmwareClients'
import { mergeByUid } from '@firmware/linkMerge'
import useUserSettingsStore, { type LinkKind } from '@/stores/userSettingsStore'
import { DEVICE_KIND_LABEL } from '@/lib/devices/labels'
import useDeviceMemoryStore from '@/stores/deviceMemoryStore'
import { linkKey, linkKind } from './deviceKey'
import type { DeviceWithTransport } from './types'
import { rememberListedDevices } from './rememberDevices'

/** Preferred link per device (usb-ids plan Q17): the link the user pinned
 *  for the device, then USB, then BLE, then serial, then through a dongle. */
const LINK_RANK: Record<LinkKind, number> = {
    hid: 0,
    ble: 1,
    serial: 2,
    dongle: 3,
}
export function linkRank(d: DeviceWithTransport): number {
    const uid = d.device.uid
    const pin = uid && useUserSettingsStore.getState().preferredLinks[uid]
    const kind = linkKind(d)
    if (pin === kind) return -1
    return LINK_RANK[kind]
}

/** A listed dongle as its receiver entry followed by one device per node it
 *  lists (usb-ids plan §12.6); a cluster coordinator as itself followed by
 *  its members; any other link as it is. */
export function withNodeLinks(d: DeviceWithTransport): DeviceWithTransport[] {
    const nodes = d.device.nodes
    if (!nodes?.length) return [d]
    // Only bonded nodes make it a receiver; a coordinator lists members only.
    const receiver = nodes.some((n) => !n.member)
    return [
        receiver ? { ...d, receiver: true } : d,
        ...nodes.map(
            (n): DeviceWithTransport => ({
                device: {
                    id: `${d.device.id}#${n.uid}`,
                    label: n.kind ? DEVICE_KIND_LABEL[n.kind] : 'Device',
                    uid: n.uid,
                },
                transport: d.transport,
                status: 'available',
                relay: {
                    parent: d.device,
                    online: n.online,
                    secured: n.secured,
                    ...(n.member ? { member: true } : {}),
                },
            }),
        ),
    ]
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
        results.flat().flatMap(withNodeLinks),
        (d) => d.device.uid,
        linkRank,
    ).map(
        ({ primary, others }): DeviceWithTransport =>
            others.length ? { ...primary, others } : primary,
    )
    rememberListedDevices(devices)
    return devices
}
