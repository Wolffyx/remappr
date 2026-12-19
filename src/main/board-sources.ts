// pattern-check: skip — Electron IPC handlers over fs, git and fetch for board
// sources; procedural glue with path and URL guards, no abstraction.
//
// Board sources in the desktop app (boards plan §4.7, §7.3). The renderer
// builds `BoardSource` adapters on these channels.
//
// - folder: a local folder the user picked with the OS dialog. Only picked
//   folders are served (kept in userData/board-sources.json), and every path
//   is resolved inside that folder, symlinks included.
// - git: a shallow clone in userData/board-sources/<id>, made with the system
//   git through execFile (no shell), read with the same path guard.
// - github: GitHub API calls made here with the token stored under
//   `board-source:<id>`, so the renderer never reads a token back. Only
//   https://api.github.com URLs are honored.
import { app, dialog, ipcMain } from 'electron'
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { IpcChannels, type BoardSourceHttpResult } from '../shared/ipc-types'
import { createLogger } from '../shared/logger'
import { isAllowedArtifactUrl } from './github-artifact'
import {
    deleteStoredSecret,
    getStoredSecret,
    hasStoredSecret,
    MAIN_ONLY_PREFIX,
    setStoredSecret,
} from './secret-store'

const log = createLogger('board-sources')
const run = promisify(execFile)

/** Largest file served or written (a device JSON or flash map is a few KiB). */
const MAX_FILE_BYTES = 4 * 1024 * 1024
/** Most files a listing returns. */
const MAX_LIST = 10_000
const GIT_TIMEOUT_MS = 120_000

/** A source id: also a directory name and a secret-key suffix. */
export function validSourceId(id: unknown): string {
    if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id))
        throw new Error('Invalid board source id')
    return id
}

export function tokenKey(id: unknown): string {
    return `${MAIN_ONLY_PREFIX}${validSourceId(id)}`
}

/** A relative path inside a source: no absolute path, no `..`, no NUL, no
 *  `.git` segment. Returns the path's segments. */
function relSegments(rel: unknown): string[] {
    if (typeof rel !== 'string' || !rel || rel.includes('\0'))
        throw new Error('Invalid path')
    if (isAbsolute(rel) || /^[A-Za-z]:/.test(rel) || /^[\\/]/.test(rel))
        throw new Error('Absolute paths are not allowed')
    const parts = rel.split(/[\\/]+/).filter((p) => p && p !== '.')
    if (parts.length === 0) throw new Error('Invalid path')
    if (parts.some((p) => p === '..')) throw new Error('Path leaves the source')
    if (parts.some((p) => p === '.git'))
        throw new Error('Path names git internals')
    return parts
}

function inside(root: string, target: string): boolean {
    const r = relative(root, target)
    return r === '' || (!r.startsWith('..') && !isAbsolute(r))
}

/** `rel` resolved inside `root`, after following symlinks. A read gets the
 *  real path of an existing file. A write may name a file not made yet: the
 *  nearest existing entry on its way must resolve inside the root (a dangling
 *  symlink is refused). */
export async function resolveInside(
    root: string,
    rel: unknown,
    forWrite = false,
): Promise<string> {
    const parts = relSegments(rel)
    const realRoot = await fs.realpath(root)
    const target = join(realRoot, ...parts)
    const leaves = new Error('Path leaves the source')
    if (!forWrite) {
        let real: string
        try {
            real = await fs.realpath(target)
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ENOENT')
                throw new Error('No such file in the source')
            throw e
        }
        if (!inside(realRoot, real)) throw leaves
        return real
    }
    for (let probe = target; ; probe = dirname(probe)) {
        try {
            await fs.lstat(probe)
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
            continue
        }
        if (!inside(realRoot, await fs.realpath(probe))) throw leaves
        return target
    }
}

/** Every file under `root`, as relative `/` paths. Symlinks and `.git` are
 *  skipped, so a listing never names a file outside the source. */
export async function listFiles(root: string): Promise<string[]> {
    const realRoot = await fs.realpath(root)
    const out: string[] = []
    const walk = async (dir: string): Promise<void> => {
        const entries = await fs.readdir(dir, { withFileTypes: true })
        entries.sort((a, b) => a.name.localeCompare(b.name))
        for (const e of entries) {
            if (out.length >= MAX_LIST) return
            if (e.name === '.git' || e.isSymbolicLink()) continue
            const full = join(dir, e.name)
            if (e.isDirectory()) await walk(full)
            else if (e.isFile())
                out.push(relative(realRoot, full).split(sep).join('/'))
        }
    }
    await walk(realRoot)
    return out
}

export async function readFile(root: string, rel: unknown): Promise<string> {
    const file = await resolveInside(root, rel)
    const st = await fs.stat(file)
    if (!st.isFile()) throw new Error('Not a file')
    if (st.size > MAX_FILE_BYTES) throw new Error('File too large')
    return fs.readFile(file, 'utf8')
}

export async function writeFile(
    root: string,
    rel: unknown,
    text: unknown,
): Promise<void> {
    if (typeof text !== 'string') throw new Error('Invalid file text')
    if (Buffer.byteLength(text) > MAX_FILE_BYTES)
        throw new Error('File too large')
    const file = await resolveInside(root, rel, true)
    await fs.mkdir(dirname(file), { recursive: true })
    // Re-check now the folders exist: a symlink may sit on the way.
    await resolveInside(root, rel, true)
    await fs.writeFile(file, text, 'utf8')
}

// --- folder sources: only folders the user picked ---

function pickedFile(): string {
    return join(app.getPath('userData'), 'board-sources.json')
}

async function pickedFolders(): Promise<string[]> {
    try {
        const raw = JSON.parse(await fs.readFile(pickedFile(), 'utf8'))
        return Array.isArray(raw?.folders)
            ? raw.folders.filter((f: unknown) => typeof f === 'string')
            : []
    } catch {
        return []
    }
}

async function rememberFolder(folder: string): Promise<void> {
    const folders = await pickedFolders()
    if (folders.includes(folder)) return
    await fs.writeFile(
        pickedFile(),
        JSON.stringify({ folders: [...folders, folder] }),
    )
}

async function folderRoot(arg: unknown): Promise<string> {
    const root = (arg as { root?: unknown })?.root
    if (typeof root !== 'string' || !(await pickedFolders()).includes(root))
        throw new Error('Folder was not picked as a board source')
    return root
}

// --- git sources ---

/** A git URL main will hand to `git fetch`: https, ssh, git or scp-like
 *  `user@host:path`. Never an option (`-…`) or a local / `ext::` transport. */
export function validGitUrl(url: unknown): string {
    if (typeof url !== 'string' || url.length > 2048 || /\s/.test(url))
        throw new Error('Invalid git URL')
    if (/^(https|ssh|git):\/\/[^/-]/.test(url)) return url
    if (/^[A-Za-z0-9._-]+@[A-Za-z0-9][A-Za-z0-9.-]*:[^-\\][^\\]*$/.test(url))
        return url
    throw new Error('Unsupported git URL (use https, ssh or git)')
}

/** A branch, tag or commit name. */
export function validGitRef(ref: unknown): string {
    if (ref === undefined || ref === null || ref === '') return 'HEAD'
    if (
        typeof ref !== 'string' ||
        ref.length > 255 ||
        !/^[A-Za-z0-9._/-]+$/.test(ref) ||
        ref.startsWith('-') ||
        ref.includes('..')
    )
        throw new Error('Invalid git ref')
    return ref
}

function git(args: string[]): Promise<{ stdout: string }> {
    return run('git', ['-c', 'protocol.ext.allow=never', ...args], {
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })
}

/** Fetch `ref` of `url` (depth 1) into `dir` and check it out. Returns the
 *  commit read. Inputs must be validated already. */
export async function syncClone(
    dir: string,
    url: string,
    ref: string,
): Promise<string> {
    await fs.mkdir(dir, { recursive: true })
    await git(['-C', dir, 'init', '-q'])
    await git([
        '-C',
        dir,
        'fetch',
        '-q',
        '--depth',
        '1',
        '--no-tags',
        '--',
        url,
        ref,
    ])
    await git(['-C', dir, 'checkout', '-q', '--detach', '-f', 'FETCH_HEAD'])
    await git(['-C', dir, 'clean', '-q', '-fdx'])
    const { stdout } = await git(['-C', dir, 'rev-parse', 'HEAD'])
    return stdout.trim()
}

function cloneDir(id: unknown): string {
    return join(app.getPath('userData'), 'board-sources', validSourceId(id))
}

// --- GitHub sources ---

const WRITE_METHODS = new Set(['PUT', 'POST', 'PATCH'])

/** One GitHub API request with the source's stored token, if it has one. */
export async function githubRequest(
    arg: unknown,
    write: boolean,
    read: (key: string) => string | null = getStoredSecret,
): Promise<BoardSourceHttpResult> {
    const a = (arg ?? {}) as {
        sourceId?: unknown
        url?: unknown
        accept?: unknown
        method?: unknown
        body?: unknown
    }
    const id = validSourceId(a.sourceId)
    if (typeof a.url !== 'string' || !isAllowedArtifactUrl(a.url))
        throw new Error('Only https://api.github.com URLs are allowed')
    const method = write ? String(a.method ?? '').toUpperCase() : 'GET'
    if (write && !WRITE_METHODS.has(method))
        throw new Error('Unsupported GitHub write method')
    if (write && typeof a.body !== 'string')
        throw new Error('Invalid request body')
    const headers: Record<string, string> = {
        Accept:
            typeof a.accept === 'string' && a.accept.startsWith('application/')
                ? a.accept
                : 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
    }
    const token = read(tokenKey(id))
    if (token) headers.Authorization = `Bearer ${token}`
    if (write) headers['Content-Type'] = 'application/json'
    const res = await fetch(a.url, {
        method,
        headers,
        body: write ? (a.body as string) : undefined,
    })
    return { status: res.status, text: await res.text() }
}

/** Register the board-source:* IPC handlers. Call once at startup. */
export function registerBoardSourceHandlers(): void {
    ipcMain.handle(IpcChannels.BOARD_SOURCE_PICK_FOLDER, async () => {
        const r = await dialog.showOpenDialog({
            title: 'Choose a board source folder',
            properties: ['openDirectory'],
        })
        const folder = r.canceled ? undefined : r.filePaths[0]
        if (!folder) return null
        await rememberFolder(folder)
        return folder
    })

    ipcMain.handle(IpcChannels.BOARD_SOURCE_FOLDER_LIST, async (_e, arg) =>
        listFiles(await folderRoot(arg)),
    )
    ipcMain.handle(IpcChannels.BOARD_SOURCE_FOLDER_READ, async (_e, arg) =>
        readFile(await folderRoot(arg), (arg as { path?: unknown }).path),
    )
    ipcMain.handle(IpcChannels.BOARD_SOURCE_FOLDER_WRITE, async (_e, arg) => {
        const a = arg as { path?: unknown; text?: unknown }
        await writeFile(await folderRoot(arg), a.path, a.text)
    })

    ipcMain.handle(IpcChannels.BOARD_SOURCE_GIT_SYNC, async (_e, arg) => {
        const a = (arg ?? {}) as { id?: unknown; url?: unknown; ref?: unknown }
        const dir = cloneDir(a.id)
        try {
            const commitSha = await syncClone(
                dir,
                validGitUrl(a.url),
                validGitRef(a.ref),
            )
            return { commitSha }
        } catch (e) {
            // git's stderr may echo the URL; keep it in the log, not the UI.
            log.error('git sync failed', e)
            throw new Error('git fetch failed; check the URL, ref and access')
        }
    })
    ipcMain.handle(IpcChannels.BOARD_SOURCE_GIT_READ, async (_e, arg) => {
        const a = (arg ?? {}) as { id?: unknown; path?: unknown }
        return readFile(cloneDir(a.id), a.path)
    })

    ipcMain.handle(IpcChannels.BOARD_SOURCE_GITHUB_FETCH, (_e, arg) =>
        githubRequest(arg, false),
    )
    ipcMain.handle(IpcChannels.BOARD_SOURCE_GITHUB_WRITE, (_e, arg) =>
        githubRequest(arg, true),
    )

    ipcMain.handle(IpcChannels.BOARD_SOURCE_TOKEN_SET, (_e, arg) => {
        const a = (arg ?? {}) as { id?: unknown; token?: unknown }
        if (typeof a.token !== 'string' || !a.token.trim()) return false
        return setStoredSecret(tokenKey(a.id), a.token.trim())
    })
    ipcMain.handle(IpcChannels.BOARD_SOURCE_TOKEN_DELETE, (_e, arg) => {
        deleteStoredSecret(tokenKey((arg as { id?: unknown })?.id))
        return true
    })
    ipcMain.handle(IpcChannels.BOARD_SOURCE_TOKEN_HAS, (_e, arg) =>
        hasStoredSecret(tokenKey((arg as { id?: unknown })?.id)),
    )
}
