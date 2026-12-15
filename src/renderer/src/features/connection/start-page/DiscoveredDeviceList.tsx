// pattern-check: skip — capability dispatch via transport methods, no abstraction
import { DeviceCard } from './DeviceCard'
import type { DeviceWithTransport } from '@/features/connection/types'
import useDevicePreviewStore from '@/stores/devicePreviewStore'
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
                return (
                    <DeviceCard
                        key={d.device.id}
                        name={memory[key]?.nickname ?? d.device.label}
                        status={d.status}
                        isWireless={d.transport.isWireless}
                        preview={preview}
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
