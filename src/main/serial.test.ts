// pattern-check: skip — unit test with serialport faked, no production logic
import { describe, expect, it, type Mock, vi } from 'vitest'

vi.mock('serialport', () => ({ SerialPort: { list: vi.fn() } }))

import { SerialPort } from 'serialport'
import { isDebugProbe, listSerialDevices } from './serial'

describe('debug probe filter', () => {
    it('matches J-Link, ST-Link and pid-only probes, not keyboards', () => {
        expect(isDebugProbe({ vendorId: '1366', productId: '1061' })).toBe(true)
        expect(isDebugProbe({ vendorId: '0483', productId: '374E' })).toBe(true)
        expect(isDebugProbe({ vendorId: '1d50', productId: '6018' })).toBe(true)
        // STM32 keyboard on ST's vid, and ZMK's own vid:pid
        expect(isDebugProbe({ vendorId: '0483', productId: '5740' })).toBe(
            false,
        )
        expect(isDebugProbe({ vendorId: '1d50', productId: '615e' })).toBe(
            false,
        )
        expect(isDebugProbe({})).toBe(false)
    })

    it('leaves probe ports out of the device list', async () => {
        ;(SerialPort.list as Mock).mockResolvedValue([
            { path: '/dev/ttyACM0', vendorId: '1366', productId: '1060' },
            { path: '/dev/ttyACM2', vendorId: '0483', productId: '374e' },
            { path: '/dev/ttyACM6', vendorId: '1d50', productId: '615e' },
        ])
        const ids = (await listSerialDevices()).map((d) => d.id)
        expect(ids).toEqual(['/dev/ttyACM6'])
    })
})
