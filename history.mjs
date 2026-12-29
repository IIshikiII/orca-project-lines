// First-parent snapshots of the same attributed source measured in the worktree.
import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import {StringDecoder} from 'node:string_decoder'
import {comparison, countPatch, eligible, excludedLines, git, gitEnvironment, language, nonblank, nul, sourceFiles, sourceGroups} from './stats.mjs'

export const periods = new Set(['24h', '7d', '30d', 'all'])
const emptyPrefix = Buffer.alloc(0)

function keep(map, key, value, limit) {
  map.set(key, value)
  if (map.size > limit) map.delete(map.keys().next().value)
  return value
}

export function historyCache() {
  return {blobs: new Map(), diffs: new Map(), totals: new Map()}
}

// Consume cat-file's length-prefixed records. Count even very large source files
// without buffering a repository's assets or retaining their text in the worker.
async function blobInfo(root, hashes, cache, signal) {
  const result = new Map(), missing = []
  for (const id of hashes) {
    if (cache.has(id)) result.set(id, cache.get(id))
    else missing.push(id)
  }
  if (!missing.length) return result
  const child = spawn('git', ['-C', root, 'cat-file', '--batch'], {env: gitEnvironment, stdio: ['pipe', 'pipe', 'ignore'], signal})
  const exit = new Promise(resolve => {
    child.once('error', () => resolve(-1))
    child.once('close', resolve)
  })
  child.stdin.on('error', () => {})
  child.stdin.end(missing.join('\n') + '\n')
  let header = '', record = null, index = 0
  function addText(text) {
    let start = 0, end
    while ((end = text.indexOf('\n', start)) !== -1) {
      if (record.partial || text.slice(start, end).trim()) record.lines++
      record.partial = false
      start = end + 1
    }
    if (text.slice(start).trim()) record.partial = true
  }
  try {
    for await (const chunk of child.stdout) {
      let offset = 0
      while (offset < chunk.length) {
        if (!record) {
          const lf = chunk.indexOf(10, offset)
          if (lf === -1) { header += chunk.toString('ascii', offset); break }
          header += chunk.toString('ascii', offset, lf)
          const [id, type, size] = header.split(' ')
          if (id !== missing[index] || type !== 'blob' || !/^\d+$/.test(size)) throw new Error('Объект истории недоступен')
          record = {id, remaining: Number(size), prefix: Buffer.alloc(0), binary: false,
                    decoder: new StringDecoder('utf8'), partial: false, lines: 0}
          header = ''
          offset = lf + 1
        }
        const bytes = chunk.subarray(offset, offset + record.remaining)
        if (record.prefix.length < 256 && bytes.length)
          record.prefix = Buffer.concat([record.prefix, bytes.subarray(0, 256 - record.prefix.length)])
        if (!record.binary) {
          record.binary = bytes.includes(0)
          if (!record.binary) addText(record.decoder.write(bytes))
        }
        record.remaining -= bytes.length
        offset += bytes.length
        if (record.remaining || offset === chunk.length) break
        if (chunk[offset++] !== 10) throw new Error('Не удалось прочитать снимок Git')
        addText(record.decoder.end())
        const info = record.binary || record.prefix.toString('ascii').startsWith('version https://git-lfs.github.com/spec/v1')
          ? null : {lines: record.lines + Number(record.partial), interpreter: language('', record.prefix)}
        result.set(record.id, keep(cache, record.id, info, 32_000))
        record = null
        index++
      }
    }
    if (await exit !== 0 || index !== missing.length) throw new Error('Не удалось прочитать исторический код')
    return result
  } finally {
    if (child.exitCode === null) child.kill()
  }
}

async function countRevision(snapshot, revision, cache, signal) {
  const {root, base} = snapshot
  if (!revision || revision === base.commit) return 0
  signal?.throwIfAborted()
  const tree = new Map()
  for (const entry of nul(await git(root, ['ls-tree', '-r', '-z', revision], {signal}))) {
    const tab = entry.indexOf('\t'), name = entry.slice(tab + 1)
    const [mode, , hash] = entry.slice(0, tab).split(' ')
    if ((mode === '100644' || mode === '100755') && eligible(name)) tree.set(name, hash)
  }
  const files = await sourceFiles(root, [...tree.keys()])
  // Current import attributes apply retrospectively, including to old deleted paths.
  const signature = createHash('sha256').update(JSON.stringify([revision, base.commit, [...(base.incoming ?? [])].sort(),
    files.map(f => [f.name, f.importedAt])])).digest('hex')
  if (cache.totals.has(signature)) return cache.totals.get(signature)
  const {groups, missingImport} = await sourceGroups(root, base, files, revision)
  const candidates = []
  for (const [commit, names] of groups) {
    signal?.throwIfAborted()
    const original = commit ? await comparison(root, commit, undefined, revision) : null
    for (const name of names) {
      const hash = tree.get(name)
      if (original?.blobs.has(hash)) continue
      if (missingImport.has(name) && !original?.originals.has(name) && !original?.moves.has(name)) continue
      const before = original?.changes.get(name) ?? original?.originals.get(name)
      candidates.push({name, hash, before})
    }
  }
  const info = await blobInfo(root, new Set(candidates.map(c => c.hash)), cache.blobs, signal)
  let total = 0, index = 0
  async function next() {
    while (index < candidates.length) {
      signal?.throwIfAborted()
      const {name, hash, before} = candidates[index++]
      const meta = info.get(hash)
      if (!meta?.lines || !(language(name, emptyPrefix) || meta.interpreter)) continue
      let excluded, text
      if (base.incoming?.size) {
        const blame = await git(root, ['blame', '--incremental', '--root', '-w', revision, '--', name], {signal})
        text = (await git(root, ['cat-file', 'blob', hash], {signal})).toString('utf8')
        excluded = excludedLines(blame, text, base.incoming)
      }
      if (!before) {
        total += excluded ? nonblank(text, excluded) : meta.lines
        continue
      }
      const key = before + ':' + hash
      if (!excluded && cache.diffs.has(key)) { total += cache.diffs.get(key); continue }
      const patch = await git(root, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--ignore-all-space',
                                     '--unified=0', before, hash], {signal})
      const count = countPatch(patch, excluded)
      if (!excluded) keep(cache.diffs, key, count, 12_000)
      total += count
    }
  }
  await Promise.all(Array.from({length: Math.min(4, candidates.length)}, next))
  return keep(cache.totals, signature, total, 1024)
}

function bins(range, first, now) {
  if (range === '24h') {
    const hour = 3_600_000
    const end = new Date(now)
    end.setMinutes(0, 0, 0)
    return Array.from({length: 24}, (_, i) => end.getTime() - (23 - i) * hour)
  }
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)
  const start = new Date(range === 'all' ? first : day)
  start.setHours(0, 0, 0, 0)
  if (range !== 'all') start.setDate(start.getDate() - (range === '7d' ? 6 : 29))
  // Compare local calendar dates, including the spring and autumn clock changes.
  const ordinal = d => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000
  const step = Math.max(1, Math.ceil((ordinal(day) - ordinal(start) + 1) / 30))
  const dates = []
  for (const date = start; date <= day; date.setDate(date.getDate() + step)) dates.push(date.getTime())
  return dates
}

export async function projectHistory(snapshot, range, cache, signal) {
  const {root, head, base, observedAt: now} = snapshot
  const args = ['log', '--first-parent', '--format=%H %ct', head]
  if (base.commit) args.push('^' + base.commit)
  const log = head ? (await git(root, args, {signal})).toString().trim() : ''
  const shallow = (await git(root, ['rev-parse', '--is-shallow-repository'], {signal})).toString().trim() === 'true'
  let latest = 0
  const commits = log ? log.split('\n').reverse().map(row => {
    const [id, epoch] = row.split(' ')
    latest = Math.min(now, Math.max(latest, Number(epoch) * 1000))
    return {id, time: latest}
  }) : []
  const oldest = commits[0]?.time ?? now
  const starts = bins(range, oldest, now)
  let pos = 0, tip = null
  function before(end) {
    while (pos < commits.length && commits[pos].time < end) tip = commits[pos++].id
    return tip
  }
  const prior = before(starts[0])
  const revisions = starts.slice(1).map(before)
  const hashes = new Set([prior, ...revisions])
  const totals = new Map()
  for (const revision of hashes) {
    totals.set(revision, !revision && shallow && !base.commit ? null : await countRevision(snapshot, revision, cache, signal))
  }
  const openingTotal = totals.get(prior)
  let previous = openingTotal
  const points = starts.map((start, i) => {
    const live = i === starts.length - 1
    const total = live ? snapshot.lines : totals.get(revisions[i])
    const delta = total === null || previous === null ? null : total - previous
    previous = total
    return {start, end: live ? now : starts[i + 1], total, delta, live}
  })
  return {openingTotal, points, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone}
}
