// Count first-party lines in the working tree, relative to its imported code.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, lstat, mkdtemp, open, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'

const extensions = {
  'C': 'c h', 'C++': 'cc cpp cxx hh hpp hxx inl', 'C#': 'cs', 'Clojure': 'clj cljs cljc',
  'CSS': 'css scss sass less', 'Dart': 'dart', 'Elixir': 'ex exs', 'Erlang': 'erl hrl',
  'F#': 'fs fsi fsx', 'Go': 'go', 'Haskell': 'hs lhs', 'HTML': 'html htm', 'Java': 'java',
  'JavaScript': 'js mjs cjs jsx', 'Julia': 'jl', 'Kotlin': 'kt kts', 'Lua': 'lua',
  'Objective-C': 'm mm', 'Perl': 'pl pm', 'PHP': 'php', 'PowerShell': 'ps1 psm1',
  'Python': 'py pyi pyx pxd', 'R': 'r', 'Ruby': 'rb', 'Rust': 'rs', 'Scala': 'scala sc',
  'Shell': 'sh bash zsh fish', 'SQL': 'sql', 'Svelte': 'svelte', 'Swift': 'swift',
  'TypeScript': 'ts tsx mts cts', 'Vue': 'vue', 'Zig': 'zig', 'GDScript': 'gd',
  'Shader': 'glsl hlsl frag vert wgsl', 'CMake': 'cmake', 'Assembly': 's asm',
}
const byExtension = new Map(Object.entries(extensions).flatMap(([name, list]) =>
  list.split(' ').map(ext => [ext, name])))
const byName = new Map(Object.entries({
  Dockerfile: 'Dockerfile', Containerfile: 'Dockerfile', Makefile: 'Make', GNUmakefile: 'Make',
  'CMakeLists.txt': 'CMake', Rakefile: 'Ruby', Gemfile: 'Ruby', Jenkinsfile: 'Groovy',
}))
const skippedDirs = new Set([
  '.git', 'node_modules', 'vendor', 'vendors', 'third_party', 'third-party', 'thirdparty',
  'external', 'extern', 'Pods', '.venv', 'venv', '.tox', '__pycache__', '.gradle', '.dart_tool',
  '.yarn', '.next', '.nuxt', 'dist', 'build', 'target', 'coverage', 'generated',
])
const noSource = /(?:\.min\.(?:js|css)|\.generated\.\w+|\.g\.cs|\.pb\.(?:go|cc|h)|_pb2\.py|\.designer\.cs)$/i
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const emptyBlob = /^0+$/

// A partial clone may have a promisor remote. Counting must stay on this machine.
export const gitEnvironment = { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }

// Read only Git metadata and source. Run no diff drivers or external diff helpers.
export function git(root, args, { input, codes = [0], env, signal } = {}) {
  return new Promise((accept, reject) => {
    const child = execFile('git', ['--no-pager', '-C', root, ...args], {
      encoding: 'buffer', maxBuffer: 96 * 1024 * 1024, timeout: 45_000, signal,
      env: { ...gitEnvironment, ...env },
    }, (err, stdout) => {
      if (err && !codes.includes(err.code)) reject(new Error('Git не смог прочитать состояние проекта'))
      else accept(stdout)
    })
    child.stdin.on('error', () => {}) // Git may finish before reading optional input.
    child.stdin.end(input)
  })
}

export const nul = buffer => {
  const fields = buffer.toString('utf8').split('\0')
  fields.pop()
  return fields
}
const sha = async (root, rev) =>
  (await git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', rev + '^{commit}'],
             { codes: [0, 1, 128] })).toString().trim()

async function firstLogEntry(path) {
  let file
  try {
    file = await open(path, 'r')
    const buffer = Buffer.alloc(8192)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    return buffer.toString('utf8', 0, bytesRead).split('\n', 1)[0]
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
    return ''
  } finally {
    await file?.close()
  }
}

// A fast-forward pull records both ends in the local reflog. A push does not
// move HEAD; advancing to the tracking ref instead would erase local credit.
async function cloneHistory(root, original) {
  const journal = (await git(root, ['reflog', 'show', '--all', '--format=%gD%x09%H%x09%gs'])).toString()
  const newerPull = new Map(), pulls = new Map(), authored = new Set()
  for (const record of journal.split('\n')) {
    const [selector, id, message] = record.split('\t')
    if (!message || !oid.test(id)) continue
    const ref = selector.slice(0, selector.lastIndexOf('@{'))
    if (ref !== 'HEAD' && !ref.startsWith('refs/heads/')) continue
    if (/^commit(?: \([^)]+\))?:/.test(message)) authored.add(id)
    // Git visits each reflog newest first. This entry is the preceding tip.
    if (newerPull.has(ref)) pulls.set(id + ':' + newerPull.get(ref), [id, newerPull.get(ref)])
    if (/^pull\b.*: fast-forward$/i.test(message)) newerPull.set(ref, id)
    else newerPull.delete(ref)
  }

  let commit = original
  const incoming = new Set()
  for (const [old, tip] of [...pulls.values()].reverse()) {
    const reachable = (await git(root, ['merge-base', tip, 'HEAD'], { codes: [0, 1, 128] })).toString().trim()
    if (reachable !== tip) continue
    const revisions = (await git(root, ['rev-list', old + '..' + tip], { codes: [0, 128] }))
      .toString().trim().split('\n').filter(id => oid.test(id))
    if (!revisions.length) continue
    const imported = revisions.filter(id => !authored.has(id))
    if (old === commit && revisions.length === imported.length) {
      commit = tip
    } else {
      for (const id of imported) incoming.add(id)
    }
  }
  return { commit, incoming, basis: 'После клонирования' }
}

// Reflog expiry rewrites the files but leaves their parent directories.
// A local first commit creates the branch logs before the first push.
// A normal clone sets up remote tracking first. Never use modification
// times, which also change during routine Git maintenance.
async function startedHere(root, common) {
  async function created(path) {
    try { return (await lstat(path, { bigint: true })).birthtimeNs }
    catch (error) { if (error.code === 'ENOENT') return 0n; throw error }
  }
  const logs = join(common, 'logs', 'refs')
  const [local, remote] = await Promise.all([created(join(logs, 'heads')), created(join(logs, 'remotes'))])
  if (!local || !remote || local >= remote) return false
  const shallow = await git(root, ['rev-parse', '--is-shallow-repository'])
  if (shallow.toString().trim() !== 'false') return false
  // A copied checkout can have new log directories in either order.
  // Reject history older than the shared Git directory (Git uses seconds).
  const born = await created(common)
  if (!born) return false
  const first = await git(root, ['rev-list', '--first-parent', '--max-parents=0', '--timestamp', 'HEAD'],
                          { codes: [0, 128] })
  return Number(first.toString().split(' ', 1)[0]) >= Number(born / 1_000_000_000n)
}

async function baseline(root) {
  const config = (await git(root, ['config', '--get', 'orcaLines.baseline'], { codes: [0, 1] })).toString().trim()
  // A relocated owner's first commit can predate this Git directory.
  if (config === ':empty') return { commit: null, basis: 'Код проекта' }
  if (config) {
    const commit = await sha(root, config)
    if (!commit) throw new Error('Не найдена исходная версия из orcaLines.baseline')
    return { commit, basis: 'От выбранной исходной версии' }
  }
  const common = (await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).toString().trimEnd()
  const entry = await firstLogEntry(join(common, 'logs', 'HEAD'))
  const match = /^0+ ([0-9a-f]+) [^\t]*\t(.*)$/.exec(entry)
  if (match?.[2].startsWith('clone:') && oid.test(match[1])) {
    const commit = await sha(root, match[1])
    if (commit && (await git(root, ['merge-base', commit, 'HEAD'], { codes: [0, 1] })).toString().trim() === commit)
      return cloneHistory(root, commit)
  }
  const remote = (await git(root, ['remote'])).length > 0
  if (!remote || match?.[2].startsWith('commit (initial):') ||
      (!match?.[2].startsWith('clone:') && await startedHere(root, common)))
    return { commit: null, basis: 'Код проекта' }
  for (const ref of ['@{upstream}', 'refs/remotes/origin/HEAD']) {
    const tip = await sha(root, ref)
    if (tip) {
      const commit = (await git(root, ['merge-base', 'HEAD', tip], { codes: [0, 1] })).toString().trim()
      if (commit) return { commit, basis: 'От общей версии с upstream' }
    }
  }
  throw new Error('Укажи исходный коммит проекта в git config orcaLines.baseline')
}

export function eligible(name) {
  const leaf = basename(name)
  if (!leaf || name.endsWith('/') || noSource.test(leaf) || name.split('/').some(s => skippedDirs.has(s))) return false
  return byName.has(leaf) || byExtension.has(extname(leaf).slice(1).toLowerCase()) || !leaf.includes('.')
}

export function language(name, bytes) {
  const leaf = basename(name)
  const known = byName.get(leaf) ?? byExtension.get(extname(leaf).slice(1).toLowerCase())
  if (known) return known
  const shebang = bytes.subarray(0, 200).toString().split('\n', 1)[0]
  if (!shebang.startsWith('#!')) return null
  const tool = shebang.match(/(?:^|[ /])((?:python|ruby|perl|node|bash|dash|zsh|fish|sh)(?:[\d.]+)?)(?=\s|$)/)?.[1]?.replace(/[\d.]+$/, '')
  return ({ python: 'Python', ruby: 'Ruby', perl: 'Perl', node: 'JavaScript', bash: 'Shell', dash: 'Shell', zsh: 'Shell', fish: 'Shell', sh: 'Shell' })[tool]
}

async function readSource(path, name) {
  const handle = await open(path, 'r')
  try {
    // Extensionless executables and model shards may be large binary files.
    const prefix = Buffer.allocUnsafe(4096)
    const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0)
    const probe = prefix.subarray(0, bytesRead)
    const lang = language(name, probe)
    if (!lang || probe.includes(0) || probe.toString('ascii', 0, 43).startsWith('version https://git-lfs.github.com/spec/v1')) return null
    const bytes = await handle.readFile()
    return bytes.includes(0) ? null : { lang, bytes }
  } finally {
    await handle.close()
  }
}

export async function sourceFiles(root, paths) {
  const names = [...new Set((paths ?? nul(await git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']))).filter(eligible))]
  if (!names.length) return []
  const attrs = nul(await git(root,
    ['check-attr', '--stdin', '-z', 'linguist-vendored', 'linguist-generated', 'orca-imported-at'],
    { input: names.join('\0') + '\0' }))
  const excluded = new Set(), imports = new Map()
  for (let n = 0; n < attrs.length; n += 3) {
    const [file, key, value] = attrs.slice(n, n + 3)
    if (key === 'orca-imported-at') {
      if (oid.test(value)) imports.set(file, value)
    } else if (!['unspecified', 'unset', 'false'].includes(value)) excluded.add(file)
  }
  return names.filter(name => !excluded.has(name)).map(name => ({ name, importedAt: imports.get(name) }))
}

export async function comparison(root, commit, env, revision) {
  const flags = ['diff', '--raw', '-z', '--no-abbrev', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all',
                 '--find-renames', '--find-copies-harder', '-l1000', commit, ...(revision ? [revision] : []), '--']
  const [raw, tree] = await Promise.all([git(root, flags, { env }), git(root, ['ls-tree', '-r', '-z', commit])])
  const fields = nul(raw)
  const changes = new Map(), moves = new Map(), blobs = new Set(), originals = new Map()
  for (const record of nul(tree)) {
    const tab = record.indexOf('\t')
    const [mode, type, hash] = record.slice(0, tab).split(' ')
    if (type === 'blob' && mode !== '120000') {
      blobs.add(hash)
      originals.set(record.slice(tab + 1), hash)
    }
  }
  for (let n = 0; n < fields.length;) {
    const [, , before, , status] = fields[n++].split(' ')
    const from = fields[n++]
    const name = /^[CR]/.test(status) ? fields[n++] : from
    if (name !== from) moves.set(name, from)
    changes.set(name, emptyBlob.test(before) ? null : before)
  }
  return { changes, moves, blobs, originals }
}

// Give Git's native rename/copy detection the same candidate paths before and
// after staging. Stage metadata lives in a disposable index. No project files,
// hooks, objects, or entries in the artist's index are written.
async function compareTrees(root, commits, files, hashFormat) {
  const trees = new Map()
  if (!commits.size) return trees
  async function load(env) {
    for (const id of commits) trees.set(id, await comparison(root, id, env))
    return trees
  }
  const eligiblePaths = new Set(files.map(file => file.name))
  const untracked = nul(await git(root, ['ls-files', '--others', '--exclude-standard', '-z']))
    .filter(name => eligiblePaths.has(name))
  if (!untracked.length) return load()

  const dir = await mkdtemp(join(tmpdir(), 'orca-lines-index-'))
  try {
    const env = { GIT_INDEX_FILE: join(dir, 'index') }
    const index = (await git(root, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])).toString().trimEnd()
    try {
      await copyFile(index, env.GIT_INDEX_FILE)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    const empty = createHash(hashFormat).update('blob 0\0').digest('hex')
    const entries = untracked.map(name => '100644 ' + empty + '\t' + name + '\0').join('')
    await git(root, ['-c', 'core.hooksPath=' + dir, '-c', 'core.splitIndex=false', '-c', 'core.fsmonitor=false',
      'update-index', '--no-split-index', '--info-only', '-z', '--index-info'], { input: entries, env })
    return await load(env)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// With local commits followed by a pull, the upstream tip already contains some
// local lines. Omit only lines that Git attributes to the incoming commits.
async function incomingLines(root, name, text, bytes, incoming, headFiles) {
  if (!headFiles) return undefined
  const path = headFiles.moves.get(name) ?? name
  if (!headFiles.originals.has(path)) return undefined
  const blame = await git(root, ['blame', '--incremental', '--root', '-w', '--contents', '-', '--', path], { input: bytes })
  return excludedLines(blame, text, incoming)
}

export function excludedLines(blame, text, incoming) {
  const excluded = new Uint8Array(text.split('\n').length)
  for (const match of blame.toString().matchAll(/^([0-9a-f]+) \d+ (\d+) (\d+)$/gm)) {
    if (incoming.has(match[1])) {
      const start = Number(match[2]) - 1
      excluded.fill(1, start, start + Number(match[3]))
    }
  }
  return excluded
}

export function nonblank(text, excluded) {
  return text.split('\n').reduce((sum, line, i) =>
    sum + Number(!excluded?.[i] && Boolean(line.trim())), 0)
}

async function addedLines(root, name, previous, excluded) {
  const before = await git(root, ['cat-file', 'blob', previous])
  const patch = await git(root, ['diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color',
    '--ignore-all-space', '--unified=0', '--', '-', './' + name], { input: before, codes: [0, 1] })
  return countPatch(patch, excluded)
}

export function countPatch(patch, excluded) {
  let row = -1, count = 0
  for (const line of patch.toString('utf8').split('\n')) {
    const header = /^@@ -[\d,]+ \+(\d+)(?:,\d+)? @@/.exec(line)
    if (header) row = Number(header[1]) - 1
    else if (row >= 0 && line[0] === '+') {
      if (!excluded?.[row] && line.slice(1).trim()) count++
      row++
    } else if (row >= 0 && line[0] === ' ') row++
  }
  return count
}

export async function sourceGroups(root, base, files, revision) {
  const groups = new Map(), imported = new Map()
  const missingImport = new Set()
  for (const file of files) {
    let commit = base.commit
    if (file.importedAt) {
      if (!imported.has(file.importedAt)) {
        const id = await sha(root, file.importedAt)
        // A later adoption marker also applies to the history of that path.
        // Its original contents never become an addition on an earlier date.
        if (id && revision && (await git(root, ['merge-base', id, revision], { codes: [0, 1] })).toString().trim() !== id) {
          imported.set(file.importedAt, false)
          continue
        }
        const ancestor = id && commit && (await git(root, ['merge-base', id, commit], { codes: [0, 1] })).toString().trim()
        imported.set(file.importedAt, id ? (ancestor === id ? commit : id) : undefined)
      }
      commit = imported.get(file.importedAt)
      if (commit === false) continue
      if (commit === undefined) {
        if (!base.commit) continue
        // A shallow checkout can still have the adopted file in its clone snapshot.
        commit = base.commit
        missingImport.add(file.name)
      }
    }
    if (!groups.has(commit)) groups.set(commit, [])
    groups.get(commit).push(file.name)
  }
  return {groups, missingImport}
}

export async function countProject(worktreePath) {
  let root
  try {
    root = await realpath((await git(worktreePath, ['rev-parse', '--show-toplevel'])).toString().trimEnd())
  } catch {
    throw new Error('Счётчик доступен в локальном Git-проекте')
  }
  const [base, files, format, revision] = await Promise.all([
    baseline(root), sourceFiles(root), git(root, ['rev-parse', '--show-object-format']), sha(root, 'HEAD'),
  ])
  const {groups, missingImport} = await sourceGroups(root, base, files)
  const totals = new Map(), paths = []
  const commits = new Set([...groups.keys()].filter(Boolean))
  const head = base.incoming?.size ? revision : null
  if (head) commits.add(head)
  const hashFormat = format.toString().trim()
  const trees = await compareTrees(root, commits, files, hashFormat)
  for (const [commit, names] of groups) {
    const baseFiles = trees.get(commit)
    const nestedDirs = new Map()
    async function outsideNestedRepo(dir) {
      if (dir === root) return true
      if (!nestedDirs.has(dir)) nestedDirs.set(dir, (async () => {
        if (!await outsideNestedRepo(dirname(dir))) return false
        try { await lstat(join(dir, '.git')); return false }
        catch (e) { if (e.code === 'ENOENT') return true; throw e }
      })())
      return nestedDirs.get(dir)
    }

    // Limit concurrent file reads and Git processes, including on a large worktree.
    let index = 0
    async function next() {
      while (index < names.length) {
        const name = names[index++]
        if (missingImport.has(name) && !baseFiles?.originals.has(name) && !baseFiles?.moves.has(name)) continue
        if (baseFiles?.originals.has(name) && !baseFiles.changes.has(name)) continue
        const path = resolve(root, name)
        let source
        try {
          if (!(await lstat(path)).isFile() || await realpath(path) !== path || !await outsideNestedRepo(dirname(path))) continue
          source = await readSource(path, name)
        } catch (e) {
          if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(e.code)) continue
          throw e
        }
        if (!source) continue
        const { lang, bytes } = source
        // Even an untracked copy of an imported file is inherited code.
        if (baseFiles) {
          const hash = createHash(hashFormat).update('blob ' + bytes.length + '\0').update(bytes).digest('hex')
          if (baseFiles.blobs.has(hash)) continue
        }
        const before = baseFiles?.changes.get(name) ?? baseFiles?.originals.get(name)
        const text = bytes.toString('utf8')
        const excluded = await incomingLines(root, name, text, bytes, base.incoming, trees.get(head))
        const lines = before ? await addedLines(root, name, before, excluded) : nonblank(text, excluded)
        if (lines) {
          paths.push([name, lines])
          totals.set(lang, (totals.get(lang) ?? 0) + lines)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, names.length) }, next))
  }
  const languages = [...totals].map(([name, lines]) => ({ name, lines })).sort((a, b) => b.lines - a.lines || a.name.localeCompare(b.name))
  if (revision !== await sha(root, 'HEAD')) throw new Error('Ветка изменилась во время подсчёта. Обнови статистику.')
  const lines = languages.reduce((sum, entry) => sum + entry.lines, 0)
  return { lines, files: paths.length, languages, basis: base.basis, paths, root, base, head: revision, observedAt: Date.now() }
}
