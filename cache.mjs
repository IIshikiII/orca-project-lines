// Only derived Git data goes on disk. The panel never reads cache files.
import {createHash, randomUUID} from 'node:crypto'
import {lstat, mkdir, readFile, rename, unlink, writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {isAbsolute, join} from 'node:path'
import {git, nul} from './stats.mjs'

// Bump this when eligibility, attribution or timeline semantics change.
const format = 'project-lines-history-1'
const maxBytes = 8 * 1024 * 1024
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const digest = data => createHash('sha256').update(data).digest('hex')

export function cacheDirectory() {
  const xdg = process.env.XDG_CACHE_HOME
  const parent = xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.cache')
  return join(parent, 'orca-project-lines')
}

export function historyCache(directory, branch = '') {
  return {directory, branch, blobs: new Map(), diffs: new Map(), totals: new Map()}
}

async function optionalFile(path) {
  try {
    const file = await lstat(path)
    if (!file.isFile() || file.size > maxBytes) throw new Error('Unsupported cache input')
    return await readFile(path)
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  }
}

// Current attributes apply even to deleted historical paths. Include ignored,
// untracked and index-only attribute files as well as Git's per-user rules.
// Hash the inputs once per live reading, before opening any historical tree.
async function policyFor({root, base}, signal) {
  const run = async args => (await git(root, args, {signal})).toString().trimEnd()
  const [common, global, system, attributes, config, replacements] = await Promise.all([
    run(['rev-parse', '--path-format=absolute', '--git-common-dir']),
    run(['var', 'GIT_ATTR_GLOBAL']), run(['var', 'GIT_ATTR_SYSTEM']),
    git(root, ['ls-files', '--stage', '--cached', '--others', '-z', '--', ':(glob)**/.gitattributes'], {signal}),
    git(root, ['config', '--null', '--get-regexp', '^(core\\.(attributesfile|ignorecase|bigfilethreshold)|diff\\.|blame\\.)'], {signal, codes: [0, 1]}),
    run(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/replace/']),
  ])
  const names = new Set(nul(attributes).map(row => row.replace(/^\d{6} [0-9a-f]+ \d\t/, '')))
  const paths = [join(common, 'info', 'attributes'), join(common, 'shallow'), join(common, 'info', 'grafts'),
    global, system, ...Array.from(names, name => join(root, name))]
  const hash = createHash('sha256').update(JSON.stringify([format, root, base.commit,
    [...(base.incoming ?? [])].sort(), replacements, digest(config), digest(attributes),
    process.env.GIT_ATTR_NOSYSTEM, process.env.GIT_ATTR_SOURCE, process.env.GIT_NO_REPLACE_OBJECTS]))
  for (const path of paths) {
    signal?.throwIfAborted()
    const contents = path && await optionalFile(path)
    hash.update(JSON.stringify([path, contents ? digest(contents) : null]))
  }
  return hash.digest('hex')
}

function validPair(pair) {
  return Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' && oid.test(pair[0])
    && Number.isSafeInteger(pair[1]) && pair[1] >= 0
}

async function restore(file, policy) {
  const bytes = await optionalFile(file)
  if (!bytes || bytes.length < 66) return
  const body = bytes.subarray(65)
  if (digest(body) !== bytes.toString('ascii', 0, 64)) return
  const data = JSON.parse(body)
  if (data.policy !== policy || typeof data.head !== 'string' || !oid.test(data.head) || !Array.isArray(data.commits)
      || !Array.isArray(data.totals) || data.totals.length > 1024
      || !data.totals.every(validPair) || !data.commits.every(validPair)
      || !Number.isSafeInteger(data.observedAt)) return
  return data
}

export async function prepare(cache, snapshot, signal) {
  if (cache.snapshot === snapshot && cache.policy) return
  let policy
  try {
    policy = await policyFor(snapshot, signal)
  } catch {
    signal?.throwIfAborted()
    // With unknown Git settings or unreadable attributes, count from Git.
  }
  if (!policy || policy !== cache.policy) {
    cache.policy = policy
    cache.dirty = cache.measured = false
    cache.timeline = cache.file = null
    cache.totals.clear()
    cache.diffs.clear()
    cache.blobs.clear()
    if (policy && cache.directory) {
      const key = digest(JSON.stringify([format, snapshot.root, cache.branch]))
      cache.file = join(cache.directory, key + '.cache')
      const data = await restore(cache.file, policy).catch(() => null)
      if (data) {
        const {head, commits, timeZone, observedAt} = data
        cache.timeline = {head, commits, timeZone, observedAt}
        cache.totals = new Map(data.totals)
      }
    }
  }
  cache.snapshot = snapshot
}

export async function persist(cache, signal) {
  if (!cache.policy || !cache.timeline?.head || !cache.dirty) return
  // A large cold scan can overlap an attribute edit. Never publish totals
  // evaluated with different rules under the same key.
  if (cache.measured) {
    const latest = await policyFor(cache.snapshot, signal).catch(() => null)
    signal?.throwIfAborted()
    if (latest !== cache.policy) {
      cache.policy = null
      if (!latest) return
      throw new Error('Правила подсчёта изменились. Обнови статистику.')
    }
    cache.measured = false
  }
  if (!cache.file) return
  const temp = cache.file + '.' + randomUUID() + '.tmp'
  try {
    const {head, commits, timeZone, observedAt} = cache.timeline
    const body = JSON.stringify({policy: cache.policy, head, commits, timeZone, observedAt, totals: [...cache.totals]})
    if (body.length + 65 > maxBytes) return
    await mkdir(cache.directory, {recursive: true, mode: 0o700})
    await writeFile(temp, digest(body) + '\n' + body, {flag: 'wx', mode: 0o600, signal})
    signal?.throwIfAborted()
    await rename(temp, cache.file)
    cache.dirty = false
  } catch {
    await unlink(temp).catch(() => {})
    signal?.throwIfAborted()
    // A read-only or full cache directory must not prevent a valid reading.
  }
}
