// Count first-party lines in the working tree, relative to its imported code.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, open, realpath } from 'node:fs/promises'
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

// Read only Git metadata and source. Run no diff drivers or external diff helpers.
function git(root, args, { input, codes = [0] } = {}) {
  return new Promise((accept, reject) => {
    const child = execFile('git', ['--no-pager', '-C', root, ...args], {
      encoding: 'buffer', maxBuffer: 96 * 1024 * 1024, timeout: 45_000,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    }, (err, stdout) => {
      if (err && !codes.includes(err.code)) reject(new Error('Git не смог прочитать состояние проекта'))
      else accept(stdout)
    })
    child.stdin.on('error', () => {}) // Git may finish before reading optional input.
    child.stdin.end(input)
  })
}

const nul = buffer => {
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

async function baseline(root) {
  const config = (await git(root, ['config', '--get', 'orcaLines.baseline'], { codes: [0, 1] })).toString().trim()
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
      return { commit, basis: 'После клонирования' }
  }
  const remote = (await git(root, ['remote'])).length > 0
  if (!remote || match?.[2].startsWith('commit (initial):'))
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

function eligible(name) {
  const leaf = basename(name)
  if (!leaf || name.endsWith('/') || noSource.test(leaf) || name.split('/').some(s => skippedDirs.has(s))) return false
  return byName.has(leaf) || byExtension.has(extname(leaf).slice(1).toLowerCase()) || !leaf.includes('.')
}

function language(name, bytes) {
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

async function sourceFiles(root) {
  const names = [...new Set(nul(await git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])).filter(eligible))]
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

async function comparison(root, commit) {
  const flags = ['diff', '--raw', '-z', '--no-abbrev', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all',
                 '--find-renames', '--find-copies-harder', '-l1000', commit, '--']
  const [raw, tree] = await Promise.all([git(root, flags), git(root, ['ls-tree', '-r', '-z', commit])])
  const fields = nul(raw)
  const changes = new Map(), blobs = new Set(), originals = new Map()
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
    changes.set(name, emptyBlob.test(before) ? null : before)
  }
  return { changes, blobs, originals }
}

function nonblank(text) {
  return text.split('\n').reduce((sum, line) => sum + Number(Boolean(line.trim())), 0)
}

async function addedLines(root, name, previous) {
  const before = await git(root, ['cat-file', 'blob', previous])
  const patch = await git(root, ['diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color',
    '--ignore-all-space', '--unified=0', '--', '-', './' + name], { input: before, codes: [0, 1] })
  let hunk = false, count = 0
  for (const line of patch.toString('utf8').split('\n')) {
    if (line.startsWith('@@ ')) hunk = true
    else if (hunk && line[0] === '+' && line.slice(1).trim()) count++
  }
  return count
}

export async function countProject(worktreePath) {
  let root
  try {
    root = await realpath((await git(worktreePath, ['rev-parse', '--show-toplevel'])).toString().trimEnd())
  } catch {
    throw new Error('Счётчик доступен в локальном Git-проекте')
  }
  const [base, files, format] = await Promise.all([
    baseline(root), sourceFiles(root), git(root, ['rev-parse', '--show-object-format']),
  ])
  const groups = new Map(), totals = new Map(), imported = new Map()
  let counted = 0
  for (const file of files) {
    let commit = base.commit
    if (file.importedAt) {
      if (!imported.has(file.importedAt)) {
        const id = await sha(root, file.importedAt)
        const ancestor = id && commit && (await git(root, ['merge-base', id, commit], { codes: [0, 1] })).toString().trim()
        imported.set(file.importedAt, id ? (ancestor === id ? commit : id) : undefined)
      }
      commit = imported.get(file.importedAt)
      if (commit === undefined) continue // A shallow clone may omit the original import.
    }
    if (!groups.has(commit)) groups.set(commit, [])
    groups.get(commit).push(file.name)
  }

  for (const [commit, names] of groups) {
    const baseFiles = commit ? await comparison(root, commit) : null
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
          const hash = createHash(format.toString().trim()).update('blob ' + bytes.length + '\0').update(bytes).digest('hex')
          if (baseFiles.blobs.has(hash)) continue
        }
        const before = baseFiles?.changes.get(name) ?? baseFiles?.originals.get(name)
        const lines = before ? await addedLines(root, name, before) : nonblank(bytes.toString('utf8'))
        if (lines) {
          counted++
          totals.set(lang, (totals.get(lang) ?? 0) + lines)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, names.length) }, next))
  }
  const languages = [...totals].map(([name, lines]) => ({ name, lines })).sort((a, b) => b.lines - a.lines || a.name.localeCompare(b.name))
  return { lines: languages.reduce((sum, entry) => sum + entry.lines, 0), files: counted, languages, basis: base.basis }
}
