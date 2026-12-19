// pattern-check: skip — unit test with electron faked over a temp userData folder
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { IpcChannels } from '../shared/ipc-types'

const h = vi.hoisted(() => ({
    ipc: new Map<string, (...args: unknown[]) => unknown>(),
    dir: '',
}))

vi.mock('electron', () => ({
    app: { getPath: () => h.dir },
    safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (v: string) => Buffer.from(`enc:${v}`),
        decryptString: (b: Buffer) => b.toString().slice(4),
    },
    ipcMain: {
        handle: (ch: string, fn: (...args: unknown[]) => unknown) =>
            h.ipc.set(ch, fn),
    },
}))

import { getStoredSecret, registerSecretHandlers } from './secret-store'

h.dir = mkdtempSync(join(tmpdir(), 'secret-store-'))
registerSecretHandlers()
afterAll(() => rmSync(h.dir, { recursive: true, force: true }))

const call = (ch: string, arg: unknown): unknown => h.ipc.get(ch)!({}, arg)

describe('secret store', () => {
    it('never hands a board-source token back to the renderer', () => {
        const key = 'board-source:acme'
        expect(call(IpcChannels.SECRET_SET, { key, value: 'tok' })).toBe(true)
        expect(call(IpcChannels.SECRET_GET, { key })).toBeNull()
        expect(getStoredSecret(key)).toBe('tok')
    })

    it('still returns other secrets', () => {
        call(IpcChannels.SECRET_SET, { key: 'githubToken', value: 'pat' })
        expect(call(IpcChannels.SECRET_GET, { key: 'githubToken' })).toBe('pat')
    })
})
