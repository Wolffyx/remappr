// pattern-check: skip — capability dispatch via transport methods, no abstraction
import { DeviceCard } from './DeviceCard'
import type { DeviceWithTransport } from '@/features/connection/types'
import useDevicePreviewStore from '@/stores/devicePreviewStore'
import useUserSettingsStore from '@/stores/userSettingsStore'
import type { TransportFactory } from '@/transport/types'
import useDeviceMemoryStore from '@/stores/deviceMemoryStore'
import { deviceKey } from '@/features/connection/deviceKey'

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
    return (
        <div className="space-y-3">
            {devices.map((d) => {
                const key = deviceKey(d.device)
                // A device with a uid keeps the user's name in the app, on
                // every link; one without falls back to its transport's own.
                const rename = d.device.uid
                    ? (next: string) => setNickname(key, next)
                    : d.transport.renameDevice &&
                      ((next: string) =>
                          d.transport.renameDevice!(d.device, next))
                const canRename = !!rename
                const canForget = !!d.transport.forgetDevice
                const preview =
                    snapshots[key] ??
                    Object.values(snapshots).find(
                        (s) => s.name === d.device.label,
                    )
                // Usb-ids plan Q17: pick the link of a device seen over more
                // than one (or clear a pin set earlier).
                const uid = d.device.uid
                const pin = uid ? preferredLinks[uid] : undefined
                // One choice per link kind: the pin names a kind.
                const links = [d, ...(d.others ?? [])]
                    .filter(
                        (l, i, all) =>
                            all.findIndex(
                                (o) =>
                                    o.transport.communication ===
                                    l.transport.communication,
                            ) === i,
                    )
                    .map((l) => ({
                        value: l.transport.communication,
                        label: l.transport.label,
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
                            setPreferredLink(
                                uid,
                                (next || null) as
                                    | TransportFactory['communication']
                                    | null,
                            )
                            onRefresh?.()
                        }}
                        onConnect={() => onConnect(d)}
                        disabled={
                            refreshing ||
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
            })}
        </div>
    )
}
