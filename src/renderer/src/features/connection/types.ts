// pattern-check: skip — type extraction from existing files, no new logic
import type { AvailableDevice, TransportFactory } from '@/transport/types'

export type DeviceStatus = 'available' | 'connecting' | 'connected'

export interface DeviceWithTransport {
    device: AvailableDevice
    transport: TransportFactory
    status: DeviceStatus
    /** The same physical device over other transports (same identity uid),
     *  best first; this entry is the preferred link (usb-ids plan §12). */
    others?: DeviceWithTransport[]
}
