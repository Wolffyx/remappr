// pattern-check: skip — unit test with navigator.hid faked, no production logic
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Transport } from '@firmware'

/* A granted WebHID device: an EventTarget with open/close/sendReport. */
class FakeHidDevice extends EventTarget {
    opened = false
    closed = 0
    readonly vendorId = 0x1d50
    readonly collections = [
        { usagePage: 0xff00, usage: 1, outputReports: [{ reportId: 0 }] },
    ]

    constructor(
        readonly productId: number,
        readonly productName: string,
    ) {
        super()
    }

    async open(): Promise<void> {
        this.opened = true
    }

    async close(): Promise<void> {
        this.opened = false
        this.closed++
    }

    async sendReport(): Promise<void> {
        /* reports go nowhere in this fake */
    }
}

const keyboard = new FakeHidDevice(0x0001, 'Keyboard')
const dongle = new FakeHidDevice(0x0002, 'Dongle')
const hid = Object.assign(new EventTarget(), {
    getDevices: async () => [keyboard, dongle],
})

vi.stubGlobal('navigator', { hid })

// An identity report's first byte says whether the device lists nodes.
vi.mock('@/transport/adapter/discovery', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    identifyReport: (r: Uint8Array) =>
        r[0] === 2 ? { uid: 'dd', nodes: [] } : { uid: 'kk' },
}))

const {
    listGrantedDevices,
    connectToGrantedDevice,
    lastWebHidDiagnostics,
    onDevicesChanged,
} = await import('./web-hid')

function unplug(device: FakeHidDevice): void {
    hid.dispatchEvent(Object.assign(new Event('disconnect'), { device }))
}

/* Resolves when the readable ends; never resolves while it stays open. */
function ended(t: Transport): Promise<'ended'> {
    const reader = t.readable.getReader()
    return (async () => {
        for (;;) {
            if ((await reader.read()).done) return 'ended' as const
        }
    })()
}

const settle = (): Promise<'open'> =>
    new Promise((r) => setTimeout(() => r('open'), 10))

let open: Transport[] = []

async function connect(device: FakeHidDevice): Promise<Transport> {
    const list = await listGrantedDevices([])
    const entry = list.find((d) => d.label === device.productName)!
    const t = await connectToGrantedDevice(entry)
    open.push(t)
    return t
}

beforeEach(() => {
    keyboard.closed = 0
    dongle.closed = 0
})

afterEach(() => {
    for (const t of open) t.abortController.abort()
    open = []
})

describe('WebHID transport (L4.6)', () => {
    it('ends the transport when its device is unplugged', async () => {
        const t = await connect(keyboard)
        const done = ended(t)
        unplug(keyboard)
        expect(await Promise.race([done, settle()])).toBe('ended')
    })

    it("ignores another device's unplug", async () => {
        const t = await connect(keyboard)
        const done = ended(t)
        unplug(dongle)
        expect(await Promise.race([done, settle()])).toBe('open')
    })

    it('stops listening once the transport is closed', async () => {
        const t = await connect(keyboard)
        t.abortController.abort()
        await settle()
        const closes = keyboard.closed
        unplug(keyboard)
        await settle()
        expect(keyboard.closed).toBe(closes)
    })
})

describe('featurePayload', () => {
    it('strips the report id Chrome puts in front', async () => {
        const { featurePayload } = await import('./web-hid')
        const view = new DataView(Uint8Array.from([0x11, 1, 2, 3]).buffer)
        expect(Array.from(featurePayload(view, 0x11, 3))).toEqual([1, 2, 3])
    })

    it('keeps a payload that came without its id', async () => {
        const { featurePayload } = await import('./web-hid')
        const view = new DataView(Uint8Array.from([0x11, 1, 2]).buffer)
        expect(Array.from(featurePayload(view, 0x11, 3))).toEqual([0x11, 1, 2])
    })
})

describe('diagnostics of the last listing (usb-ids plan §12.3.7)', () => {
    it('records every granted device, matched or not, with its identity read', async () => {
        const want = { reportId: 5, length: 2 }
        const receive = vi.fn(async (): Promise<DataView> => {
            throw new Error('NotAllowedError: report not supported')
        })
        for (const d of [keyboard, dongle])
            Object.assign(d, { receiveFeatureReport: receive })
        try {
            const listed = await listGrantedDevices(
                [{ productId: 0x0001 }],
                [{ usagePage: 0xff00, identityReport: want }],
            )
            expect(listed.map((d) => d.label)).toEqual(['Keyboard'])
            const diags = lastWebHidDiagnostics()
            expect(diags.map((d) => [d.product, d.filter, d.identity])).toEqual(
                [
                    ['Keyboard', 0, 'read-failed'],
                    ['Dongle', 0, 'read-failed'],
                ],
            )
            expect(diags[0]).toMatchObject({
                vendorId: 0x1d50,
                productId: 1,
                usagePage: 0xff00,
                usage: 1,
                error: 'NotAllowedError: report not supported',
            })
            // Opened only to read, closed again.
            expect(receive).toHaveBeenCalledTimes(2)
            expect(keyboard.opened).toBe(false)
        } finally {
            for (const d of [keyboard, dongle])
                delete (d as Partial<{ receiveFeatureReport: unknown }>)
                    .receiveFeatureReport
        }
    })
})

describe('the 2 s re-list while a dongle lists nodes (usb-ids plan §12.6)', () => {
    it('reads again only the devices that list nodes', async () => {
        vi.useFakeTimers()
        const want = { reportId: 5, length: 1 }
        const reads = { kbd: 0, dongle: 0 }
        Object.assign(keyboard, {
            receiveFeatureReport: async () => {
                reads.kbd++
                return new DataView(Uint8Array.of(1).buffer)
            },
        })
        Object.assign(dongle, {
            receiveFeatureReport: async () => {
                reads.dongle++
                return new DataView(Uint8Array.of(2).buffer)
            },
        })
        const list = (): Promise<unknown> =>
            listGrantedDevices(
                [],
                [{ usagePage: 0xff00, identityReport: want }],
            )
        const off = onDevicesChanged(() => void list())
        try {
            await list()
            expect(reads).toEqual({ kbd: 1, dongle: 1 })

            await vi.advanceTimersByTimeAsync(2_000)
            expect(reads).toEqual({ kbd: 1, dongle: 2 })
            expect(lastWebHidDiagnostics().map((d) => d.identity)).toEqual([
                'read',
                'read',
            ])

            // Any other listing reads every device.
            await list()
            expect(reads).toEqual({ kbd: 2, dongle: 3 })
        } finally {
            off()
            vi.useRealTimers()
            for (const d of [keyboard, dongle])
                delete (d as Partial<{ receiveFeatureReport: unknown }>)
                    .receiveFeatureReport
        }
    })
})
