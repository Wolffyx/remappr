// pattern-check: skip — unit tests of the diagnostics records and the IPC reply check
import { describe, expect, it } from 'vitest'
import type { HidInterfaceDiag } from '@shared/ipc-types'
import type { TransportFactory } from '@/transport/types'
import {
    bleRecords,
    hidRecord,
    lastConnectError,
    looksLikePermission,
    noteConnectError,
    parseHidDiagnostics,
} from './diagnostics'
import type { DeviceWithTransport } from './types'

const base: HidInterfaceDiag = {
    path: '/dev/hidraw7',
    vendorId: 0x1d50,
    productId: 0x615e,
    usagePage: 0xff52,
    usage: 0x52,
    product: 'Board',
    filter: 1,
    identity: 'read',
    identityReport: [1, 2, 3],
}
const owners = ['First', 'Second']
const identify = (r: Uint8Array): string | undefined =>
    r[0] === 1 ? 'aabbccdd' : undefined

describe('hidRecord', () => {
    it('names the uid, the adapter and the ids of an identified interface', () => {
        expect(hidRecord(base, owners, identify)).toEqual({
            transport: 'hid',
            id: '/dev/hidraw7',
            label: 'Board',
            vidPid: '1D50:615E',
            usage: 'FF52:0052',
            identity: 'uid',
            uid: 'aabbccdd',
            adapter: 'Second',
        })
    })

    it('tells a report no adapter knows from one that could not be read', () => {
        const unknown = { ...base, identityReport: [9] }
        expect(hidRecord(unknown, owners, identify).identity).toBe(
            'no-identity',
        )
        const failed: HidInterfaceDiag = {
            ...base,
            identity: 'read-failed',
            identityReport: undefined,
            error: 'no such report',
        }
        expect(hidRecord(failed, owners, identify)).toMatchObject({
            identity: 'no-identity',
            error: 'no such report',
        })
        const locked: HidInterfaceDiag = {
            ...base,
            identity: 'open-failed',
            identityReport: undefined,
            error: 'EACCES',
        }
        expect(hidRecord(locked, owners, identify).identity).toBe('unreadable')
    })

    it('leaves the adapter out when no filter took the interface', () => {
        const r = hidRecord(
            { ...base, filter: -1, identity: 'not-asked' },
            owners,
            identify,
        )
        expect(r.adapter).toBeUndefined()
        expect(r.identity).toBe('not-read')
    })
})

describe('bleRecords', () => {
    const t = (communication: 'ble' | 'hid'): TransportFactory => ({
        label: communication,
        communication,
    })
    it('lists BLE links, merged ones included, and skips the rest', () => {
        const ble: DeviceWithTransport = {
            device: { id: 'AA:BB', label: 'Board', uid: 'aabbccdd' },
            transport: t('ble'),
            status: 'available',
        }
        const usb: DeviceWithTransport = {
            device: { id: '/dev/hidraw7', label: 'Board', uid: 'aabbccdd' },
            transport: t('hid'),
            status: 'available',
            others: [ble],
        }
        const lone: DeviceWithTransport = {
            device: { id: 'CC:DD', label: 'Other' },
            transport: t('ble'),
            status: 'available',
        }
        expect(bleRecords([usb, lone], 'First')).toEqual([
            {
                transport: 'ble',
                id: 'AA:BB',
                label: 'Board',
                identity: 'uid',
                uid: 'aabbccdd',
                adapter: 'First',
            },
            {
                transport: 'ble',
                id: 'CC:DD',
                label: 'Other',
                identity: 'not-read',
                adapter: 'First',
            },
        ])
    })
})

describe('parseHidDiagnostics (IPC boundary)', () => {
    it('keeps well-formed entries', () => {
        expect(parseHidDiagnostics([base])).toEqual([base])
    })

    it('drops malformed entries and fields', () => {
        expect(parseHidDiagnostics('nope')).toEqual([])
        expect(
            parseHidDiagnostics([
                null,
                { ...base, path: 7 },
                { ...base, vendorId: 0x10000 },
                { ...base, filter: -2 },
                { ...base, filter: 0.5 },
                { ...base, identity: 'maybe' },
            ]),
        ).toEqual([])
        const [r] = parseHidDiagnostics([
            {
                ...base,
                identityReport: [1, 256],
                usagePage: 'x',
                product: 3,
                error: {},
            },
        ])
        expect(r.identityReport).toBeUndefined()
        expect(r.usagePage).toBeUndefined()
        expect(r.product).toBeUndefined()
        expect(r.error).toBeUndefined()
    })
})

describe('connect errors and permissions', () => {
    it('remembers the last connect error', () => {
        noteConnectError('first')
        noteConnectError('second')
        expect(lastConnectError()?.message).toBe('second')
    })

    it('spots an access refusal', () => {
        expect(
            looksLikePermission('cannot open device with path /dev/hidraw3'),
        ).toBe(true)
        expect(looksLikePermission('EACCES: permission denied')).toBe(true)
        expect(looksLikePermission('Connection timed out')).toBe(false)
    })
})
