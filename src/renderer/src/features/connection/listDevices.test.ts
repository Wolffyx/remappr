import { describe, expect, it, vi } from 'vitest'
import type { AvailableDevice, TransportFactory } from '@/transport/types'

vi.mock('@/transport/adapter/firmwareClients', () => ({
    ensureFirmwareClientsLoaded: async () => {},
}))

import { listDevices } from './listDevices'
import useUserSettingsStore from '@/stores/userSettingsStore'
import useDeviceMemoryStore from '@/stores/deviceMemoryStore'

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

describe('a link whose uid was told after connecting (BLE)', () => {
    it('merges with the device by the remembered uid', async () => {
        useDeviceMemoryStore.getState().recordLinkUid('ble:ble-9', 'bb')
        const list = await listDevices([
            transport('ble', [{ id: 'ble-9', label: 'Kbd (BLE)' }]),
            transport('hid', [{ id: '/dev/hidraw5', label: 'Kbd', uid: 'bb' }]),
        ])
        expect(list).toHaveLength(1)
        expect(list[0].others?.map((d) => d.device)).toEqual([
            { id: 'ble-9', label: 'Kbd (BLE)', uid: 'bb' },
        ])
    })
})

describe('a coordinator listing its cluster members', () => {
    it('stays a device; its members follow, reached through it', async () => {
        const coordinator: AvailableDevice = {
            id: '/dev/hidraw4',
            label: 'U5A5',
            uid: 'cc',
            nodes: [{ uid: 'mm', kind: 'keyboard', online: true, secured: true, member: true }],
        }
        const list = await listDevices([transport('hid', [coordinator])])
        expect(list.map((d) => [d.device.id, !!d.receiver])).toEqual([
            ['/dev/hidraw4', false],
            ['/dev/hidraw4#mm', false],
        ])
        expect(list[1].relay).toEqual({
            parent: coordinator,
            online: true,
            secured: true,
            member: true,
        })
    })

    it('a member on its own USB too is one device; its USB leads', async () => {
        const list = await listDevices([
            transport('hid', [
                {
                    id: '/dev/hidraw4',
                    label: 'U5A5',
                    uid: 'cc',
                    nodes: [{ uid: 'mm', online: true, secured: true, member: true }],
                },
                { id: '/dev/hidraw6', label: 'U575', uid: 'mm' },
            ]),
        ])
        const m = list.find((d) => d.device.uid === 'mm')
        expect(m?.device.id).toBe('/dev/hidraw6')
        expect(m?.others?.map((o) => o.device.id)).toEqual(['/dev/hidraw4#mm'])
    })
})

describe('a dongle listing its nodes (usb-ids plan §12.6)', () => {
    const dongle = (): AvailableDevice => ({
        id: '/dev/hidraw8',
        label: 'Dongle',
        uid: 'dd',
        nodes: [
            { uid: 'aa', kind: 'keyboard', online: true, secured: true },
            { uid: 'bb', kind: 'mouse', online: false, secured: false },
        ],
    })

    it('lists each node as a device, the dongle as a receiver', async () => {
        const list = await listDevices([transport('hid', [dongle()])])
        expect(
            list.map((d) => [d.device.id, d.device.label, !!d.receiver]),
        ).toEqual([
            ['/dev/hidraw8', 'Dongle', true],
            ['/dev/hidraw8#aa', 'Keyboard', false],
            ['/dev/hidraw8#bb', 'Mouse', false],
        ])
        expect(list[1].relay).toEqual({
            parent: dongle(),
            online: true,
            secured: true,
        })
        expect(list[1].device.uid).toBe('aa')
    })

    it('merges a node with its own link, which leads; a pin can pick the dongle', async () => {
        const links = (): TransportFactory[] => [
            transport('hid', [
                dongle(),
                { id: '/dev/hidraw3', label: 'Kbd', uid: 'aa' },
            ]),
        ]
        const kbd = (await listDevices(links())).find(
            (d) => d.device.uid === 'aa',
        )
        expect(kbd?.device.id).toBe('/dev/hidraw3')
        expect(kbd?.others?.map((o) => o.device.id)).toEqual([
            '/dev/hidraw8#aa',
        ])

        useUserSettingsStore.getState().setPreferredLink('aa', 'dongle')
        try {
            const pinned = (await listDevices(links())).find(
                (d) => d.device.uid === 'aa',
            )
            expect(pinned?.device.id).toBe('/dev/hidraw8#aa')
        } finally {
            useUserSettingsStore.getState().setPreferredLink('aa', null)
        }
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
