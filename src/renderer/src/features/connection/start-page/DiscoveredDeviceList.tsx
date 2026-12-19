// pattern-check: skip — capability dispatch via transport methods, no abstraction
import { DeviceCard } from './DeviceCard'
import type { DeviceWithTransport } from '@/features/connection/types'
import useDevicePreviewStore from '@/stores/devicePreviewStore'
import useUserSettingsStore from '@/stores/userSettingsStore'
import useDeviceMemoryStore from '@/stores/deviceMemoryStore'
import { deviceKey, linkKind } from '@/features/connection/deviceKey'
import type { LinkKind } from '@/stores/userSettingsStore'

/** A link kind's name in the picker: its transport's own, the cluster, or
 *  the dongle. */
const linkLabel = (l: DeviceWithTransport): string =>
    l.relay ? (l.relay.member ? 'Cluster' : 'Dongle') : l.transport.label

/** How a relayed device is reached now: a node behind a dongle (usb-ids plan
 *  §12.6), or a cluster member through its coordinator. */
function relayNote(d: DeviceWithTransport): string | undefined {
    if (!d.relay) return undefined
    const via = d.relay.member ? `via ${d.relay.parent.label}` : 'via dongle'
    if (d.relay.secured) return via
    return d.relay.online ? `${via} · connecting` : `${via} · asleep`
}

interface DiscoveredDeviceListProps {
    devices: DeviceWithTransport[]
    connectingDeviceId: string | null
    refreshing?: boolean
    onConnect: (d: DeviceWithTransport) => void
    onRefresh?: () => void
}

export function DiscoveredDeviceList({
    devices,
    connectingDeviceId,
    refreshing = false,
    onConnect,
    onRefresh,
}: DiscoveredDeviceListProps): JSX.Element {
    const snapshots = useDevicePreviewStore((s) => s.snapshots)
    const preferredLinks = useUserSettingsStore((s) => s.preferredLinks)
    const setPreferredLink = useUserSettingsStore((s) => s.setPreferredLink)
    const memory = useDeviceMemoryStore((s) => s.devices)
    const setNickname = useDeviceMemoryStore((s) => s.setNickname)
    // A dongle that lists its nodes is a receiver: its nodes are the devices,
    // it stays reachable below for its own settings.
    const receivers = devices.filter((d) => d.receiver)
    const card = (d: DeviceWithTransport): JSX.Element => {
        const key = deviceKey(d.device)
        // A device with a uid keeps the user's name in the app, on
        // every link; one without falls back to its transport's own.
        const rename = d.device.uid
            ? (next: string) => setNickname(key, next)
            : d.transport.renameDevice &&
              ((next: string) => d.transport.renameDevice!(d.device, next))
        const canRename = !!rename
        // A node behind a dongle is forgotten from the dongle, not here.
        const canForget = !d.relay && !!d.transport.forgetDevice
        const preview =
            snapshots[key] ??
            Object.values(snapshots).find((s) => s.name === d.device.label)
        // Usb-ids plan Q17: pick the link of a device seen over more
        // than one (or clear a pin set earlier).
        const uid = d.device.uid
        const pin = uid ? preferredLinks[uid] : undefined
        // One choice per link kind: the pin names a kind.
        const links = [d, ...(d.others ?? [])]
            .filter(
                (l, i, all) =>
                    all.findIndex((o) => linkKind(o) === linkKind(l)) === i,
            )
            .map((l) => ({
                value: linkKind(l),
                label: linkLabel(l),
            }))
        const pickable = !!uid && (links.length > 1 || !!pin)
        return (
            <DeviceCard
                key={d.device.id}
                name={memory[key]?.nickname ?? d.device.label}
                status={d.status}
                isWireless={d.transport.isWireless}
                preview={preview}
                links={pickable ? links : undefined}
                link={links.some((l) => l.value === pin) ? pin : ''}
                onLinkChange={(next) => {
                    if (!uid) return
                    setPreferredLink(uid, (next || null) as LinkKind | null)
                    onRefresh?.()
                }}
                onConnect={() => onConnect(d)}
                note={relayNote(d)}
                disabled={
                    refreshing ||
                    (!!d.relay && !d.relay.secured) ||
                    (connectingDeviceId !== null &&
                        connectingDeviceId !== d.device.id)
                }
                canRename={canRename}
                onRename={
                    rename
                        ? (next) => {
                              rename(next)
                              onRefresh?.()
                          }
                        : undefined
                }
                onClearName={
                    memory[key]?.nickname
                        ? () => {
                              setNickname(key, '')
                              onRefresh?.()
                          }
                        : undefined
                }
                onForget={
                    canForget
                        ? async () => {
                              await d.transport.forgetDevice!(d.device)
                              onRefresh?.()
                          }
                        : undefined
                }
            />
        )
    }
    return (
        <div className="space-y-3">
            {devices.filter((d) => !d.receiver).map(card)}
            {receivers.length > 0 && (
                <>
                    <p className="pt-2 text-xs font-medium text-muted-foreground">
                        Receivers
                    </p>
                    {receivers.map(card)}
                </>
            )}
        </div>
    )
}
