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
    /** A node reached through a dongle (usb-ids plan §12.6): opening it opens
     *  `parent` over `transport`, then the node through it. */
    relay?: {
        parent: AvailableDevice
        online: boolean
        /** Its secure session is up: it can be opened now. */
        secured: boolean
        /** A cluster member, reached through its coordinator's relay (the
         *  parent itself, or a node of the parent dongle). */
        member?: boolean
    }
    /** A dongle listing its nodes: shown as a receiver, not as a device. */
    receiver?: boolean
}
