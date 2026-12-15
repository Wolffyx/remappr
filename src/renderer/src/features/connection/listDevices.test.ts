import { describe, expect, it, vi } from 'vitest'
import type { AvailableDevice, TransportFactory } from '@/transport/types'

vi.mock('@/transport/adapter/firmwareClients', () => ({
    ensureFirmwareClientsLoaded: async () => {},
}))

import { listDevices } from './listDevices'
import useUserSettingsStore from '@/stores/userSettingsStore'

const transport = (
    communication: TransportFactory['communication'],
    devices: AvailableDevice[],
): TransportFactory =>
    ({
        label: communication,
        communication,
        pick_and_connect: {
            list: async () => devices,
            connect: async () => ({}) as never,
        },
    }) as TransportFactory

describe('listDevices merges links of one device (usb-ids plan §12)', () => {
    it('lists a device seen over BLE and USB once, USB leading', async () => {
        const list = await listDevices([
            transport('ble', [{ id: 'ble-1', label: 'Kbd (BLE)', uid: 'aa' }]),
            transport('hid', [
                { id: '/dev/hidraw3', label: 'Kbd', uid: 'aa' },
                { id: '/dev/hidraw4', label: 'Other' },
            ]),
        ])
        expect(list.map((d) => d.device.id)).toEqual([
            '/dev/hidraw3',
            '/dev/hidraw4',
        ])
        expect(list[0].others?.map((d) => d.device.id)).toEqual(['ble-1'])
        expect(list[1].others).toBeUndefined()
    })

    it('keeps devices without a uid apart, as before', async () => {
        const list = await listDevices([
            transport('hid', [
                { id: 'a', label: 'A' },
                { id: 'b', label: 'B' },
            ]),
        ])
        expect(list.map((d) => d.device.id)).toEqual(['a', 'b'])
    })
})

describe('a pinned link leads (usb-ids plan Q17)', () => {
    const links = (): TransportFactory[] => [
        transport('ble', [{ id: 'ble-1', label: 'Kbd (BLE)', uid: 'aa' }]),
        transport('hid', [{ id: '/dev/hidraw3', label: 'Kbd', uid: 'aa' }]),
    ]

    it('puts the pinned link first, the rest after', async () => {
        useUserSettingsStore.getState().setPreferredLink('aa', 'ble')
        try {
            const [d] = await listDevices(links())
            expect(d.device.id).toBe('ble-1')
            expect(d.others?.map((o) => o.device.id)).toEqual(['/dev/hidraw3'])
        } finally {
            useUserSettingsStore.getState().setPreferredLink('aa', null)
        }
        expect(useUserSettingsStore.getState().preferredLinks).toEqual({})
        const [d] = await listDevices(links())
        expect(d.device.id).toBe('/dev/hidraw3')
    })
})
