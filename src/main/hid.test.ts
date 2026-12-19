// pattern-check: skip — unit test with node-hid faked, no production logic
import { EventEmitter } from 'node:events'
import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    type Mock,
    vi,
} from 'vitest'
import { IpcEvents } from '../shared/ipc-types'

/* A node-hid HID handle: emits 'data' / 'error', counts close(). */
class FakeHid extends EventEmitter {
    closed = 0
    writes: number[][] = []

    constructor(readonly path: string) {
        super()
        // Like hidraw without a udev rule: the open itself fails.
        if (fake.locked.has(path))
            throw new Error(`cannot open device with path ${path}`)
        fake.opened.push(this)
    }

    write(data: number[]): number {
        this.writes.push(data)
        return data.length
    }

    sendFeatureReport(data: number[]): number {
        this.writes.push(data)
        return data.length
    }

    getFeatureReport(reportId: number, length: number): number[] {
        if (fake.report) return [reportId, ...fake.report]
        return [reportId, ...Array.from({ length: length - 1 }, (_, i) => i)]
    }

    close(): void {
        this.closed++
    }
}

const fake = vi.hoisted(() => ({
    opened: [] as FakeHid[],
    locked: new Set<string>(),
    devices: [] as Array<Record<string, unknown>>,
    syncCalls: 0,
    asyncCalls: 0,
    // Set to hold every devicesAsync() call open until released.
    gate: null as Promise<void> | null,
    // Feature report bytes to answer instead of the counting default.
    report: null as number[] | null,
}))

vi.mock('node-hid', () => ({
    devices: () => {
        fake.syncCalls++
        return fake.devices
    },
    devicesAsync: async () => {
        fake.asyncCalls++
        if (fake.gate) await fake.gate
        return fake.devices
    },
    HID: FakeHid,
}))

import {
    connectHidDevice,
    disconnectHidDevice,
    getHidFeature,
    hasActiveHidConnection,
    lastHidDiagnostics,
    listHidDevices,
    sendHidFeature,
    startHidDevicePolling,
    writeHid,
} from './hid'

const KEYBOARD = {
    path: '/dev/hidraw3',
    vendorId: 0x1d50,
    productId: 0x0001,
    product: 'Keyboard',
    usagePage: 0xff00,
}
const DONGLE = { ...KEYBOARD, path: '/dev/hidraw4', productId: 0x0002 }

const callbacks = (): {
    onData: Mock<(data: number[]) => void>
    onDisconnected: Mock<() => void>
} => ({
    onData: vi.fn<(data: number[]) => void>(),
    onDisconnected: vi.fn<() => void>(),
})

beforeEach(async () => {
    await disconnectHidDevice()
    fake.opened.length = 0
    fake.devices = [KEYBOARD, DONGLE]
    await listHidDevices([{ usagePage: 0xff00 }])
})

describe('node-hid transport', () => {
    it('closes the device when node-hid reports an error (L4.2)', async () => {
        const cb = callbacks()
        await connectHidDevice(KEYBOARD.path, cb)
        const dev = fake.opened[0]

        dev.emit('error', new Error('could not read from HID device'))

        expect(dev.closed).toBe(1)
        expect(cb.onDisconnected).toHaveBeenCalledTimes(1)
        expect(hasActiveHidConnection()).toBe(false)
    })

    it('closes a replaced device that errors only once', async () => {
        await connectHidDevice(KEYBOARD.path, callbacks())
        const old = fake.opened[0]
        const cb = callbacks()
        await connectHidDevice(DONGLE.path, cb)
        expect(old.closed).toBe(1)

        old.emit('error', new Error('late read failure'))

        expect(old.closed).toBe(1)
        expect(cb.onDisconnected).not.toHaveBeenCalled()
        expect(hasActiveHidConnection()).toBe(true)
    })

    it('stops forwarding data after an error', async () => {
        const cb = callbacks()
        await connectHidDevice(KEYBOARD.path, cb)
        const dev = fake.opened[0]
        dev.emit('error', new Error('unplugged'))
        dev.emit('data', Buffer.from([1, 2, 3]))
        expect(cb.onData).not.toHaveBeenCalled()
    })

    it('forwards input reports as byte arrays', async () => {
        const cb = callbacks()
        await connectHidDevice(KEYBOARD.path, cb)
        fake.opened[0].emit('data', Buffer.from([0xaa, 0xbb]))
        expect(cb.onData).toHaveBeenCalledWith([0xaa, 0xbb])
    })

    it('prepends report id 0 on write', async () => {
        await connectHidDevice(KEYBOARD.path, callbacks())
        await writeHid(new Uint8Array([1, 2]))
        expect(fake.opened[0].writes).toEqual([[0, 1, 2]])
    })

    it('sends a feature report with its id in front', async () => {
        await connectHidDevice(KEYBOARD.path, callbacks())
        await sendHidFeature(0x11, new Uint8Array([0xf9, 0xff]))
        expect(fake.opened[0].writes).toEqual([[0x11, 0xf9, 0xff]])
    })

    it('reads a feature report without its id', async () => {
        await connectHidDevice(KEYBOARD.path, callbacks())
        expect(Array.from(await getHidFeature(0x12, 3))).toEqual([0, 1, 2])
        await expect(getHidFeature(256, 3)).rejects.toThrow(/report id/)
    })

    it('refuses a path the last listing did not surface', async () => {
        await expect(
            connectHidDevice('/dev/hidraw9', callbacks()),
        ).rejects.toThrow(/Unknown HID device path/)
        expect(fake.opened).toHaveLength(0)
    })

    it('closes the device on disconnect', async () => {
        await connectHidDevice(KEYBOARD.path, callbacks())
        await disconnectHidDevice()
        expect(fake.opened[0].closed).toBe(1)
        expect(hasActiveHidConnection()).toBe(false)
    })
})

describe('HID hotplug polling (L4.6)', () => {
    const sent: unknown[][] = []
    const win = {
        isDestroyed: () => false,
        webContents: { send: (...a: unknown[]) => void sent.push(a) },
    }
    let stop: () => void = () => undefined

    beforeEach(() => {
        vi.useFakeTimers()
        sent.length = 0
        fake.syncCalls = 0
        fake.asyncCalls = 0
        fake.gate = null
    })
    afterEach(() => {
        stop()
        vi.useRealTimers()
    })

    it('tells the renderer when a HID device appears or goes', async () => {
        fake.devices = [KEYBOARD]
        stop = startHidDevicePolling(() => [win as never], 2000)
        await vi.advanceTimersByTimeAsync(0)
        expect(sent).toEqual([])

        fake.devices = [KEYBOARD, DONGLE]
        await vi.advanceTimersByTimeAsync(2000)
        expect(sent).toEqual([[IpcEvents.HID_DEVICES_CHANGED]])

        await vi.advanceTimersByTimeAsync(2000)
        expect(sent).toHaveLength(1)

        fake.devices = [DONGLE]
        await vi.advanceTimersByTimeAsync(2000)
        expect(sent).toHaveLength(2)
    })

    it('stops polling when stopped', async () => {
        fake.devices = [KEYBOARD]
        stop = startHidDevicePolling(() => [win as never], 2000)
        await vi.advanceTimersByTimeAsync(0)
        stop()
        fake.devices = []
        await vi.advanceTimersByTimeAsync(4000)
        expect(sent).toEqual([])
    })

    it('enumerates without blocking the main process', async () => {
        fake.devices = [KEYBOARD]
        stop = startHidDevicePolling(() => [win as never], 2000)
        await vi.advanceTimersByTimeAsync(4000)
        expect(fake.syncCalls).toBe(0)
        expect(fake.asyncCalls).toBe(3)
    })

    it('skips a tick while the last enumeration is still running', async () => {
        let release: () => void = () => undefined
        fake.gate = new Promise((r) => (release = r))
        fake.devices = [KEYBOARD]
        stop = startHidDevicePolling(() => [win as never], 2000)
        await vi.advanceTimersByTimeAsync(6000)
        expect(fake.asyncCalls).toBe(1)

        fake.gate = null
        release()
        await vi.advanceTimersByTimeAsync(2000)
        expect(fake.asyncCalls).toBe(2)
    })
})

describe('identity report while listing (usb-ids plan §12)', () => {
    const REMAPPR = { ...KEYBOARD, path: '/dev/hidraw9', usagePage: 0xff52 }
    const FILTER = {
        usagePage: 0xff52,
        identityReport: { reportId: 0, length: 4 },
    }

    it('reads the named Feature report once per interface, without its id', async () => {
        fake.devices = [REMAPPR, KEYBOARD]
        fake.opened.length = 0
        const first = await listHidDevices([FILTER, { usagePage: 0xff00 }])
        expect(
            first.find((d) => d.id === REMAPPR.path)?.identityReport,
        ).toEqual([0, 1, 2, 3])
        // A filter without identityReport is never read.
        expect(
            first.find((d) => d.id === KEYBOARD.path)?.identityReport,
        ).toBeUndefined()
        expect(fake.opened.map((h) => h.path)).toEqual([REMAPPR.path])
        expect(fake.opened[0].closed).toBe(1)
        await listHidDevices([FILTER])
        expect(fake.opened).toHaveLength(1) // cached by path
    })

    it('reads again after the interface went away and came back', async () => {
        fake.devices = [REMAPPR]
        fake.opened.length = 0
        await listHidDevices([FILTER])
        fake.devices = []
        await listHidDevices([FILTER])
        fake.devices = [REMAPPR]
        await listHidDevices([FILTER])
        expect(fake.opened.length).toBeGreaterThanOrEqual(1)
        expect(fake.opened.every((h) => h.writes.length === 0)).toBe(true) // never written
    })
})

describe('a live identity (a dongle listing its nodes, usb-ids plan §12.6)', () => {
    const DONGLE_IF = { ...KEYBOARD, path: '/dev/hidraw7', usagePage: 0xff52 }
    const FILTER = {
        usagePage: 0xff52,
        identityReport: { reportId: 0, length: 4 },
    }
    const sent: unknown[][] = []
    const win = {
        isDestroyed: () => false,
        webContents: { send: (...a: unknown[]) => void sent.push(a) },
    }
    let stop: () => void = () => undefined

    beforeEach(() => {
        vi.useFakeTimers()
        sent.length = 0
        fake.gate = null
        fake.devices = [DONGLE_IF]
        fake.report = [1, 1, 1, 1]
    })
    afterEach(() => {
        stop()
        fake.report = null
        vi.useRealTimers()
    })

    it('is read fresh on every listing that names it', async () => {
        await listHidDevices([FILTER], [DONGLE_IF.path])
        fake.report = [2, 2, 2, 2]
        const again = await listHidDevices([FILTER], [DONGLE_IF.path])
        expect(again[0].identityReport).toEqual([2, 2, 2, 2])
        fake.report = [3, 3, 3, 3]
        const cached = await listHidDevices([FILTER])
        expect(cached[0].identityReport).toEqual([2, 2, 2, 2]) // not live: cached
    })

    it('makes the poll report a change when it changes, and only then', async () => {
        await listHidDevices([FILTER], [DONGLE_IF.path])
        stop = startHidDevicePolling(() => [win as never], 2000)
        await vi.advanceTimersByTimeAsync(2000)
        expect(sent).toEqual([]) // same device set, same identity

        fake.report = [9, 9, 9, 9] // a node came or went
        await vi.advanceTimersByTimeAsync(2000)
        expect(sent).toEqual([[IpcEvents.HID_DEVICES_CHANGED]])
        await vi.advanceTimersByTimeAsync(2000)
        expect(sent).toHaveLength(1)
    })
})

describe('diagnostics of the last listing (usb-ids plan §12.3.7)', () => {
    const FILTER = {
        usagePage: 0xff52,
        identityReport: { reportId: 0, length: 4 },
    }
    const ok = { ...KEYBOARD, path: '/dev/hidraw20', usagePage: 0xff52 }
    const locked = { ...ok, path: '/dev/hidraw21' }
    const vendorOther = {
        ...KEYBOARD,
        path: '/dev/hidraw22',
        usagePage: 0xff60,
    }
    const mouse = { ...KEYBOARD, path: '/dev/hidraw23', usagePage: 0x01 }

    it('records every listed or vendor-page interface with its identity read', async () => {
        fake.devices = [ok, locked, vendorOther, mouse]
        fake.locked.add(locked.path)
        const listed = await listHidDevices([FILTER])
        fake.locked.clear()

        expect(listed.map((d) => d.id)).toEqual([ok.path, locked.path])
        const diags = lastHidDiagnostics()
        expect(diags.map((d) => [d.path, d.filter, d.identity])).toEqual([
            [ok.path, 0, 'read'],
            [locked.path, 0, 'open-failed'],
            [vendorOther.path, -1, 'not-asked'],
        ])
        expect(diags[0].identityReport).toEqual([0, 1, 2, 3])
        expect(diags[1].error).toMatch(/cannot open device/)
        expect(diags[2]).toMatchObject({
            vendorId: KEYBOARD.vendorId,
            productId: KEYBOARD.productId,
            usagePage: 0xff60,
            product: 'Keyboard',
        })
    })
})
