// pattern-check: skip — unit test with window.api faked, no production logic
import { describe, expect, it, vi } from 'vitest'
import { IpcEvents } from '../../../shared/ipc-types'

const listeners = new Map<string, () => void>()
vi.stubGlobal('window', {
    api: {
        invoke: vi.fn(),
        on: (event: string, cb: () => void) => {
            listeners.set(event, cb)
            return () => listeners.delete(event)
        },
    },
})
vi.mock('../transport/adapter/discovery', () => ({
    bleDiscovery: () => null,
    hidDiscovery: () => ({ usagePage: 0xff00 }),
    hidDiscoveryAll: () => [{ usagePage: 0xff00 }],
    hidFilters: () => [],
    // A report [1] is a dongle listing one node; anything else is not.
    identifyReport: (r: Uint8Array) =>
        r[0] === 1
            ? { uid: 'dd', nodes: [{ uid: 'aa', online: true, secured: true }] }
            : undefined,
}))

const { list_devices } = await import('./hid')
const { subscribeAllChanges } = await import('../transport/adapter/registry')

describe('Electron HID transport (L4.6)', () => {
    it('re-lists when the main process reports a HID hotplug', () => {
        const cb = vi.fn()
        const off = subscribeAllChanges('electron', cb)
        listeners.get(IpcEvents.HID_DEVICES_CHANGED)?.()
        expect(cb).toHaveBeenCalledTimes(1)
        off()
        expect(listeners.has(IpcEvents.HID_DEVICES_CHANGED)).toBe(false)
    })
})

describe('a dongle listing its nodes (usb-ids plan §12.6)', () => {
    it('asks the main process to keep its identity live', async () => {
        const invoke = window.api.invoke as ReturnType<typeof vi.fn>
        invoke.mockReset().mockResolvedValue([
            { id: '/dev/hidraw8', label: 'Dongle', identityReport: [1] },
            { id: '/dev/hidraw3', label: 'Kbd', identityReport: [0] },
        ])
        const list = await list_devices({ filters: [] })
        expect(list[0].nodes).toHaveLength(1)
        // First sight: listed again so the poll watches it.
        expect(invoke.mock.calls.map((c) => c[1].live)).toEqual([
            [],
            ['/dev/hidraw8'],
        ])
        await list_devices({ filters: [] })
        expect(invoke).toHaveBeenCalledTimes(3)
        expect(invoke.mock.calls[2][1].live).toEqual(['/dev/hidraw8'])
    })
})
