import { beforeEach, describe, expect, it } from 'vitest'
import type { TransportFactory } from '@/transport/types'
import useDeviceMemoryStore from '@/stores/deviceMemoryStore'
import useDevicePreviewStore, {
    type DevicePreviewSnapshot,
} from '@/stores/devicePreviewStore'
import useProfileBackupStore, {
    type ProfileBackup,
} from '@/stores/profileBackupStore'
import useUserSettingsStore from '@/stores/userSettingsStore'
import {
    rememberNodeUids,
    rekeyRecord,
    rekeyRosterKeys,
    rememberListedDevices,
} from './rememberDevices'
import type { DeviceWithTransport } from './types'

const snap = (name: string): DevicePreviewSnapshot => ({
    name,
    communication: 'hid',
    keyCount: 0,
    layerCount: 0,
    keys: [],
    savedAt: 1,
})
const backup = (serialNumber?: string): ProfileBackup =>
    ({ deviceName: 'K', serialNumber }) as ProfileBackup
const link = (
    communication: TransportFactory['communication'],
    device: DeviceWithTransport['device'],
): DeviceWithTransport => ({
    device,
    transport: { label: communication, communication } as TransportFactory,
    status: 'available',
})

describe('rekeyRecord', () => {
    it('moves old entries to the new key, keeping one already there', () => {
        expect(rekeyRecord({ a: 1, b: 2 }, ['a'], 'u')).toEqual({ b: 2, u: 1 })
        expect(rekeyRecord({ a: 1, u: 9 }, ['a'], 'u')).toEqual({ u: 9 })
    })

    it('returns the same object when there is nothing to move', () => {
        const rec = { u: 1 }
        expect(rekeyRecord(rec, ['a'], 'u')).toBe(rec)
        expect(rekeyRecord({ a: 1 }, ['a'], 'u', () => false)).toEqual({
            a: 1,
        })
    })
})

describe('rememberNodeUids (Q21)', () => {
    it("moves a node's pins and recents to the device key, once", () => {
        useUserSettingsStore.setState({
            pinnedDevices: ['node:dg:dev:0a', 'dev:x'],
            recentDevices: ['dev:aa', 'node:dg:dev:0a'],
        })
        const moves = new Map([['node:dg:dev:0a', 'dev:aa']])
        rememberNodeUids(moves)
        const s = useUserSettingsStore.getState()
        expect(s.pinnedDevices).toEqual(['dev:aa', 'dev:x'])
        expect(s.recentDevices).toEqual(['dev:aa'])
        const pinned = s.pinnedDevices
        rememberNodeUids(moves)
        expect(useUserSettingsStore.getState().pinnedDevices).toBe(pinned)
    })
})

describe('rekeyRosterKeys', () => {
    it('re-keys device and dongle-node keys, dropping duplicates', () => {
        expect(
            rekeyRosterKeys(
                ['dev:a', 'node:a:3', 'dev:u', 'dev:other'],
                ['a'],
                'u',
            ),
        ).toEqual(['dev:u', 'node:u:3', 'dev:other'])
        const same = ['dev:x']
        expect(rekeyRosterKeys(same, ['a'], 'u')).toBe(same)
    })
})

describe('rememberListedDevices (usb-ids plan §12, Q19)', () => {
    beforeEach(() => {
        useDevicePreviewStore.setState({
            snapshots: { 'hid:1209:1:S1': snap('usb'), 'ble-1': snap('ble') },
        })
        useProfileBackupStore.setState({
            backups: { 'hid:1209:1:S1': backup(), SER: backup('SER') },
        })
        useUserSettingsStore.setState({
            autoConnectDeviceId: 'ble-1',
            pinnedDevices: ['dev:hid:1209:1:S1'],
            recentDevices: ['dev:ble-1', 'dev:hid:1209:1:S1', 'dev:plain'],
        })
        useDeviceMemoryStore.setState({ devices: {} })
    })

    const listed = (): DeviceWithTransport[] => [
        {
            ...link('hid', {
                id: '/dev/hidraw3',
                key: 'hid:1209:1:S1',
                label: 'Kbd',
                uid: 'ab',
                configVersion: 7,
            }),
            others: [link('ble', { id: 'ble-1', label: 'Kbd', uid: 'ab' })],
        },
        link('hid', { id: '/dev/hidraw4', key: 'plain', label: 'Plain' }),
    ]

    it('moves every link’s old entries to the uid and records links', () => {
        rememberListedDevices(listed())
        expect(useDevicePreviewStore.getState().snapshots).toEqual({
            ab: snap('usb'),
        })
        // The serial-keyed backup stays where backupKey looks for it.
        expect(Object.keys(useProfileBackupStore.getState().backups)).toEqual([
            'SER',
            'ab',
        ])
        const s = useUserSettingsStore.getState()
        expect(s.autoConnectDeviceId).toBe('ab')
        expect(s.pinnedDevices).toEqual(['dev:ab'])
        expect(s.recentDevices).toEqual(['dev:ab', 'dev:plain'])
        expect(useDeviceMemoryStore.getState().devices.ab).toMatchObject({
            configVersion: 7,
            links: ['hid', 'ble'],
        })
        // A device with no uid is not remembered here.
        expect(useDeviceMemoryStore.getState().devices.plain).toBeUndefined()
    })

    it('is idempotent and keeps a nickname set under the uid', () => {
        rememberListedDevices(listed())
        useDeviceMemoryStore.getState().setNickname('ab', ' Desk ')
        const before = {
            snapshots: useDevicePreviewStore.getState().snapshots,
            pinned: useUserSettingsStore.getState().pinnedDevices,
        }
        rememberListedDevices(listed())
        expect(useDevicePreviewStore.getState().snapshots).toBe(
            before.snapshots,
        )
        expect(useUserSettingsStore.getState().pinnedDevices).toBe(
            before.pinned,
        )
        expect(useDeviceMemoryStore.getState().devices.ab.nickname).toBe('Desk')
    })
})
