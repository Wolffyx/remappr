// pattern-check: skip — unit test, no production logic
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Transport } from '@firmware'
import type { KeyboardService } from '@firmware/service'

const adapter = vi.hoisted(() => ({ connect: vi.fn() }))
const pickAdapter = vi.hoisted(() => vi.fn())
vi.mock('@firmware', () => ({
    pickAdapter,
    UserCancelledError: class UserCancelledError extends Error {},
}))
vi.mock('@/transport/adapter/firmwareClients', () => ({
    ensureFirmwareClientsLoaded: async () => undefined,
}))
vi.mock('sonner', () => ({
    toast: { error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))
const listDevices = vi.hoisted(() => vi.fn())
vi.mock('./listDevices', () => ({
    listDevices,
    linkRank: (d: { transport: { communication: string } }): number =>
        ({ hid: 0, ble: 1, serial: 2 })[d.transport.communication] ?? 3,
}))
vi.mock('@/lib/transports', () => ({ getTransports: () => [] }))

import { connectTransport, switchToDevice } from './connectTransport'
import type { DeviceWithTransport } from './types'
import useConnectionStore from '@/stores/connectionStore'
import useDeviceMemoryStore from '@/stores/deviceMemoryStore'
import useLeaveGuardStore, {
    dismissLeavePrompt,
} from '@/stores/leaveGuardStore'
import { unwrapSaveMode, withSaveMode } from '@/lib/saveMode'

function makeService(
    name: string,
    pending = false,
): KeyboardService & { disconnect: ReturnType<typeof vi.fn> } {
    let p = pending
    return {
        deviceInfo: { name, firmware: 'remappr', firmwareVersion: '1.0.0' },
        capabilities: { lock: 'none', saveMode: 'manual' },
        listActionTypes: async () => [],
        disconnect: vi.fn(async () => undefined),
        commit: async () => {
            p = false
        },
        discardChanges: async () => {
            p = false
        },
        hasPendingChanges: () => p,
        refreshPendingChanges: async () => p,
        onPendingChangesChanged: () => () => undefined,
        onClosed: () => () => undefined,
        getLockState: async () => 'unlocked',
    } as unknown as KeyboardService & {
        disconnect: ReturnType<typeof vi.fn>
    }
}

/* A listed device whose transport hands back a fake rpc. */
function listed(
    id: string,
    singleLink = false,
): {
    target: DeviceWithTransport
    pick: ReturnType<typeof vi.fn>
} {
    const pick = vi.fn(async () => ({ label: 'hid' }) as unknown as Transport)
    return {
        target: {
            device: { id, label: `Device ${id}` },
            transport: {
                label: 'USB',
                communication: 'hid',
                singleLink,
                pick_and_connect: { list: async () => [], connect: pick },
            } as unknown as DeviceWithTransport['transport'],
            status: 'available',
        },
        pick,
    }
}

const connectCurrent = (service: KeyboardService): void =>
    useConnectionStore
        .getState()
        .setService(withSaveMode(service, false), 'hid')

const current = (): KeyboardService | null => {
    const s = useConnectionStore.getState().service
    return s ? unwrapSaveMode(s) : null
}

beforeEach(() => {
    dismissLeavePrompt()
    useConnectionStore.getState().resetConnection()
    pickAdapter.mockReset().mockReturnValue(adapter)
    adapter.connect.mockReset()
    listDevices.mockReset().mockResolvedValue([])
})

describe('connectTransport', () => {
    it('shows the device once the handshake succeeds', async () => {
        const next = makeService('Mouse')
        adapter.connect.mockResolvedValue(next)

        expect(await connectTransport({} as Transport, 'hid')).toBe(true)
        expect(current()).toBe(next)
        expect(useConnectionStore.getState().deviceName).toBe('Mouse')
    })

    it('reports false when no adapter takes the device', async () => {
        pickAdapter.mockReturnValue(null)
        expect(await connectTransport({} as Transport, 'hid')).toBe(false)
        expect(current()).toBeNull()
    })
})

describe('a link that tells its uid only once connected (BLE)', () => {
    it('is remembered for later listings and given to the shown device', async () => {
        connectCurrent(makeService('Old'))
        const next = makeService('Kbd')
        next.deviceInfo.uid = 'aa01'
        adapter.connect.mockResolvedValue(next)
        const { target } = listed('ble-addr')
        target.transport = { ...target.transport, communication: 'ble' }

        expect(await switchToDevice(target)).toBe(true)

        expect(useDeviceMemoryStore.getState().linkUids['ble:ble-addr']).toBe(
            'aa01',
        )
        expect(useConnectionStore.getState().lastConnectedDevice).toMatchObject(
            {
                id: 'ble-addr',
                uid: 'aa01',
                key: 'aa01',
            },
        )
    })
})

describe('a cluster member listed behind its coordinator', () => {
    it('opens the coordinator, then the member through its relay', async () => {
        const member = makeService('Remappr Keyboard (member 0x01)')
        const coordinator = makeService('U5A5')
        const open = vi.fn(async () => member)
        ;(coordinator as unknown as { members: unknown }).members = {
            list: async () => [{ uid: 'mm', shortId: 1, via: 0 }],
            open,
        }
        adapter.connect.mockResolvedValue(coordinator)
        const { target, pick } = listed('/dev/hidraw4#mm')
        target.device = { ...target.device, uid: 'mm' }
        target.relay = {
            parent: { id: '/dev/hidraw4', label: 'U5A5' },
            online: true,
            secured: true,
            member: true,
        }

        expect(await switchToDevice(target)).toBe(true)

        expect(pick).toHaveBeenCalledWith(target.relay.parent)
        expect(open).toHaveBeenCalledWith('mm')
        expect(current()).toBe(member)
        const state = useConnectionStore.getState()
        expect(state.activeNodeId).toBe(0x10001)
        expect(state.parentService && unwrapSaveMode(state.parentService)).toBe(
            coordinator,
        )
    })
})

describe('a node listed behind its dongle (usb-ids plan §12.6)', () => {
    function relayTarget(): {
        target: DeviceWithTransport
        pick: ReturnType<typeof vi.fn>
    } {
        const { target, pick } = listed('/dev/hidraw8#aa')
        target.device = { ...target.device, uid: 'aa' }
        target.relay = {
            parent: { id: '/dev/hidraw8', label: 'Dongle' },
            online: true,
            secured: true,
        }
        return { target, pick }
    }

    function dongleWith(secured: boolean): {
        dongle: KeyboardService & { disconnect: ReturnType<typeof vi.fn> }
        node: KeyboardService
    } {
        const node = makeService('Remappr Keyboard 0x0005')
        const dongle = makeService('Remappr Dongle')
        ;(dongle as unknown as { nodes: unknown }).nodes = {
            list: async () => [
                { id: 3, uid: 'zz', secured: true },
                { id: 5, uid: 'aa', secured },
            ],
            open: vi.fn(async () => node),
        }
        return { dongle, node }
    }

    it('opens the dongle, then the node through it', async () => {
        const { dongle, node } = dongleWith(true)
        adapter.connect.mockResolvedValue(dongle)
        const { target, pick } = relayTarget()

        expect(await switchToDevice(target)).toBe(true)

        expect(pick).toHaveBeenCalledWith(target.relay!.parent)
        expect(current()).toBe(node)
        const state = useConnectionStore.getState()
        expect(state.activeNodeId).toBe(5)
        expect(state.parentService && unwrapSaveMode(state.parentService)).toBe(
            dongle,
        )
        expect(state.lastConnectedDevice).toMatchObject({
            id: '/dev/hidraw8#aa',
            uid: 'aa',
        })
    })

    it("moves to the device's other link when the dongle loses it", async () => {
        vi.useFakeTimers()
        try {
            const { dongle } = dongleWith(true)
            let secured = true
            ;(dongle as unknown as { nodes: { list: unknown } }).nodes.list =
                async () => [{ id: 5, uid: 'aa', secured }]
            adapter.connect.mockResolvedValueOnce(dongle)
            const { target } = relayTarget()
            expect(await switchToDevice(target)).toBe(true)

            const usb = listed('/dev/hidraw2').target
            usb.device = { ...usb.device, uid: 'aa' }
            const direct = makeService('Remappr Keyboard')
            adapter.connect.mockResolvedValueOnce(direct)
            // The relay link of the same dongle is still listed: never reused.
            listDevices.mockResolvedValue([target, usb])

            await vi.advanceTimersByTimeAsync(2_000)
            expect(current()).not.toBe(direct)
            expect(listDevices).not.toHaveBeenCalled()

            secured = false
            await vi.advanceTimersByTimeAsync(2_000)
            expect(current()).toBe(direct)
            expect(useConnectionStore.getState().activeNodeId).toBeNull()
            expect(dongle.disconnect).toHaveBeenCalled()
        } finally {
            vi.useRealTimers()
        }
    })

    it('closes the dongle first on a single-link transport (Electron)', async () => {
        vi.useFakeTimers()
        try {
            const { dongle } = dongleWith(true)
            let secured = true
            let closeDongle: (() => void) | undefined
            ;(dongle as unknown as { nodes: { list: unknown } }).nodes.list =
                async () => [{ id: 5, uid: 'aa', secured }]
            dongle.onClosed = (f: () => void) => {
                closeDongle = f
                return () => undefined
            }
            adapter.connect.mockResolvedValueOnce(dongle)
            const { target } = relayTarget()
            target.transport = { ...target.transport, singleLink: true }
            expect(await switchToDevice(target)).toBe(true)

            const { target: usb, pick } = listed('/dev/hidraw2', true)
            usb.device = { ...usb.device, uid: 'aa' }
            const direct = makeService('Remappr Keyboard')
            // Opening another device on the one link closes the dongle.
            pick.mockImplementation(async () => {
                closeDongle?.()
                return { label: 'hid' } as unknown as Transport
            })
            adapter.connect.mockResolvedValueOnce(direct)
            listDevices.mockResolvedValue([target, usb])

            secured = false
            await vi.advanceTimersByTimeAsync(2_000)
            expect(dongle.disconnect).toHaveBeenCalled()
            expect(current()).toBe(direct)
        } finally {
            vi.useRealTimers()
        }
    })

    it('keeps the node shown when it has no other link', async () => {
        vi.useFakeTimers()
        try {
            const { dongle, node } = dongleWith(true)
            let secured = true
            ;(dongle as unknown as { nodes: { list: unknown } }).nodes.list =
                async () => [{ id: 5, uid: 'aa', secured }]
            adapter.connect.mockResolvedValueOnce(dongle)
            const { target } = relayTarget()
            expect(await switchToDevice(target)).toBe(true)
            listDevices.mockResolvedValue([target])

            secured = false
            await vi.advanceTimersByTimeAsync(4_000)
            expect(current()).toBe(node)
            expect(adapter.connect).toHaveBeenCalledTimes(1)
        } finally {
            vi.useRealTimers()
        }
    })

    it('closes the dongle again when the node cannot be opened', async () => {
        const { dongle } = dongleWith(false)
        adapter.connect.mockResolvedValue(dongle)

        expect(await switchToDevice(relayTarget().target)).toBe(false)
        expect(dongle.disconnect).toHaveBeenCalled()
        expect(current()).toBeNull()
    })
})

describe('switchToDevice', () => {
    it('opens the new device, then closes the old one', async () => {
        const old = makeService('Old')
        connectCurrent(old)
        const next = makeService('Next')
        adapter.connect.mockResolvedValue(next)
        const { target, pick } = listed('next-id')

        expect(await switchToDevice(target)).toBe(true)

        expect(pick).toHaveBeenCalledTimes(1)
        expect(old.disconnect).toHaveBeenCalledTimes(1)
        expect(current()).toBe(next)
        expect(useConnectionStore.getState().lastConnectedDevice).toEqual({
            id: 'next-id',
            label: 'Device next-id',
            key: 'next-id', // no device-reported identity: the transport id
        })
    })

    // L4.12: the switch must keep the device-reported key (the USB serial),
    // or snapshots, backups and auto-connect fall back to the OS path.
    it("keeps the switched-to device's stable key", async () => {
        connectCurrent(makeService('Old'))
        adapter.connect.mockResolvedValue(makeService('Next'))
        const { target } = listed('/dev/hidraw7')
        target.device = { ...target.device, key: 'usb-serial-123' }

        expect(await switchToDevice(target)).toBe(true)

        expect(useConnectionStore.getState().lastConnectedDevice).toEqual({
            id: '/dev/hidraw7',
            label: 'Device /dev/hidraw7',
            key: 'usb-serial-123',
        })
    })

    it('keeps the current device when the new one fails to open', async () => {
        const old = makeService('Old')
        connectCurrent(old)
        adapter.connect.mockRejectedValue(new Error('timeout'))

        expect(await switchToDevice(listed('next-id').target)).toBe(false)

        expect(old.disconnect).not.toHaveBeenCalled()
        expect(current()).toBe(old)
    })

    it('opens nothing when the user stays on a device with unsaved edits', async () => {
        const old = makeService('Old', true)
        connectCurrent(old)
        const { target, pick } = listed('next-id')

        const switching = switchToDevice(target)
        await vi.waitFor(() =>
            expect(useLeaveGuardStore.getState().deviceName).toBe('Old'),
        )
        useLeaveGuardStore.getState().choose('cancel')

        expect(await switching).toBe(false)
        expect(pick).not.toHaveBeenCalled()
        expect(current()).toBe(old)
    })

    it('switches after Discard', async () => {
        const old = makeService('Old', true)
        connectCurrent(old)
        const next = makeService('Next')
        adapter.connect.mockResolvedValue(next)

        const switching = switchToDevice(listed('next-id').target)
        await vi.waitFor(() =>
            expect(useLeaveGuardStore.getState().deviceName).toBe('Old'),
        )
        useLeaveGuardStore.getState().choose('discard')

        expect(await switching).toBe(true)
        expect(current()).toBe(next)
    })

    // The current device is on HID too: a single-link HID transport would
    // close it on the open, so it closes first (L4.1).
    describe('on a single-link transport already holding the device (L4.1)', () => {
        it('closes the old device before it opens the new one', async () => {
            const old = makeService('Old')
            connectCurrent(old)
            const next = makeService('Next')
            adapter.connect.mockResolvedValue(next)
            const { target, pick } = listed('next-id', true)
            const order: string[] = []
            old.disconnect.mockImplementation(async () => {
                order.push('close old')
            })
            pick.mockImplementation(async () => {
                order.push('open new')
                return { label: 'hid' } as unknown as Transport
            })

            expect(await switchToDevice(target)).toBe(true)

            expect(order).toEqual(['close old', 'open new'])
            expect(current()).toBe(next)
            expect(useConnectionStore.getState().lastConnectedDevice).toEqual({
                id: 'next-id',
                key: 'next-id',
                label: 'Device next-id',
            })
        })

        it('lands on the start page when the new device fails to open', async () => {
            const old = makeService('Old')
            connectCurrent(old)
            adapter.connect.mockRejectedValue(new Error('timeout'))

            expect(await switchToDevice(listed('next-id', true).target)).toBe(
                false,
            )

            expect(old.disconnect).toHaveBeenCalledTimes(1)
            expect(current()).toBeNull()
        })

        it('opens nothing when the user stays on unsaved edits', async () => {
            const old = makeService('Old', true)
            connectCurrent(old)
            const { target, pick } = listed('next-id', true)

            const switching = switchToDevice(target)
            await vi.waitFor(() =>
                expect(useLeaveGuardStore.getState().deviceName).toBe('Old'),
            )
            useLeaveGuardStore.getState().choose('cancel')

            expect(await switching).toBe(false)
            expect(pick).not.toHaveBeenCalled()
            expect(old.disconnect).not.toHaveBeenCalled()
            expect(current()).toBe(old)
        })
    })
})

// usb-ids plan Q18: a dropped link fails over to the device's other link.
describe('failover when the shown link drops', () => {
    /** A service whose close the test fires (a disconnect fires it too). */
    function closable(name: string): {
        service: KeyboardService
        drop: () => void
    } {
        let cb: (() => void) | undefined
        const service = makeService(name)
        service.onClosed = (f: () => void) => {
            cb = f
            return () => undefined
        }
        service.disconnect.mockImplementation(async () => cb?.())
        return { service, drop: () => cb?.() }
    }

    /** The same device (uid aa) listed over BLE. */
    function bleLink(): DeviceWithTransport {
        const { target } = listed('ble-1')
        target.device = { ...target.device, uid: 'aa' }
        target.transport = {
            ...target.transport,
            label: 'Bluetooth',
            communication: 'ble',
        }
        return target
    }

    async function showOverUsb(uid?: string): Promise<() => void> {
        const usb = closable('Kbd')
        adapter.connect.mockResolvedValueOnce(usb.service)
        useConnectionStore
            .getState()
            .setLastConnectedDevice({ id: 'usb-1', label: 'Kbd', uid })
        await connectTransport({} as Transport, 'hid')
        return usb.drop
    }

    it('reopens the device over its other link, keeping it shown', async () => {
        const drop = await showOverUsb('aa')
        const ble = makeService('Kbd (BLE)')
        adapter.connect.mockResolvedValueOnce(ble)
        // The dropped USB link is still listed for a moment: never reused.
        const stale = {
            ...bleLink(),
            device: { id: 'usb-1', label: 'Kbd', uid: 'aa' },
        }
        stale.transport = { ...stale.transport, communication: 'hid' }
        listDevices.mockResolvedValue([{ ...stale, others: [bleLink()] }])

        drop()

        await vi.waitFor(() => expect(current()).toBe(ble))
        expect(useConnectionStore.getState().lastConnectedDevice?.id).toBe(
            'ble-1',
        )
    })

    it('closes the device when no other link shows up in time', async () => {
        vi.useFakeTimers()
        try {
            const drop = await showOverUsb('aa')
            drop()
            await vi.advanceTimersByTimeAsync(1_000)
            expect(current()).not.toBeNull()
            await vi.advanceTimersByTimeAsync(1_500)
            expect(current()).toBeNull()
            expect(listDevices.mock.calls.length).toBeGreaterThan(1)
        } finally {
            vi.useRealTimers()
        }
    })

    it('closes at once a device without an identity uid', async () => {
        const drop = await showOverUsb(undefined)
        drop()
        expect(current()).toBeNull()
        expect(listDevices).not.toHaveBeenCalled()
    })

    it('does not fail over a device the user disconnects', async () => {
        await showOverUsb('aa')
        listDevices.mockResolvedValue([bleLink()])

        expect(await useConnectionStore.getState().disconnect()).toBe(true)
        await new Promise((r) => setTimeout(r, 10))

        expect(current()).toBeNull()
        expect(listDevices).not.toHaveBeenCalled()
        expect(adapter.connect).toHaveBeenCalledTimes(1)
    })
})
