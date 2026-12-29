import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {pathToFileURL} from 'node:url'
import {runInNewContext} from 'node:vm'
import {historyCache, projectHistory} from './history.mjs'
import {countProject} from './stats.mjs'

function repository(t) {
  const dir = mkdtempSync(join(tmpdir(), 'project-lines-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const root = join(dir, 'source'), remote = join(dir, 'remote.git')
  function run(cwd, args, env = {}) {
    return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
      '-c', 'core.hooksPath=/dev/null', ...args], {cwd, encoding: 'utf8',
      env: {PATH: process.env.PATH, HOME: dir, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file', ...env}}).trim()
  }
  const git = (cwd, ...args) => run(cwd, args)
  git(dir, 'init', '-qb', 'main', root)
  function write(lines, cwd = root) {
    writeFileSync(join(cwd, 'code.py'), Array.from({length: lines}, (_, i) => 'line' + i + '\n').join(''))
  }
  function commit(lines, day) {
    write(lines)
    git(root, 'add', 'code.py')
    run(root, ['commit', '-qm', 'Change size'], day ? {GIT_COMMITTER_DATE: new Date(2026, 0, day, 12).toISOString()} : {})
    return git(root, 'rev-parse', 'HEAD')
  }
  function publish() {
    git(dir, 'init', '-q', '--bare', '-b', 'main', remote)
    git(root, 'remote', 'add', 'origin', remote)
    git(root, 'push', '-qu', 'origin', 'main')
  }
  return {dir, root, remote, git, write, commit, publish}
}

test('reflog expiry, fetch and linked worktrees retain the full local project', async t => {
  const {root, dir, git, commit, write, publish} = repository(t)
  const first = commit(120)
  commit(90)
  publish()
  const config = readFileSync(join(root, '.git/config'))
  assert.equal((await countProject(root)).lines, 90)
  git(root, 'reflog', 'expire', '--expire=all', '--all')
  assert.equal((await countProject(root)).lines, 90)
  git(root, 'fetch', '-q', 'origin')
  assert.equal((await countProject(root)).lines, 90)
  git(root, 'reflog', 'expire', '--expire=all', '--all')
  const other = join(dir, 'linked')
  git(root, 'worktree', 'add', '-q', '--detach', other)
  write(93, other)
  assert.equal((await countProject(other)).lines, 93)
  const local = await countProject(root)
  assert.equal(local.lines, 90)
  assert.equal(local.base.commit, null)
  assert.deepEqual(readFileSync(join(root, '.git/config')), config)
  git(root, 'config', 'orcaLines.baseline', first)
  assert.equal((await countProject(root)).lines, 0)
})

test('a clone excludes inherited code and an incoming pull, a push preserves local credit', async t => {
  const {root, dir, remote, git, commit, publish, write} = repository(t)
  commit(10)
  publish()
  const clone = join(dir, 'clone')
  git(dir, 'clone', '-q', remote, clone)
  assert.equal((await countProject(clone)).lines, 0)
  commit(12)
  git(root, 'push', '-q')
  git(clone, 'pull', '-q', '--ff-only')
  assert.equal((await countProject(clone)).lines, 0)
  write(14, clone)
  git(clone, 'commit', '-qam', 'Two local lines')
  git(clone, 'push', '-q')
  assert.equal((await countProject(clone)).lines, 2)
})

test('ambiguous full and shallow clones retain the upstream fallback after expiry', async t => {
  const {dir, remote, git, commit, publish, write} = repository(t)
  commit(20)
  publish()
  for (const shallow of [false, true]) {
    const clone = join(dir, shallow ? 'shallow' : 'full')
    git(dir, 'clone', '-q', ...(shallow ? ['--depth=1'] : []), pathToFileURL(remote).href, clone)
    git(clone, 'reflog', 'expire', '--expire=all', '--all')
    if (shallow) git(clone, 'remote', 'set-head', 'origin', '--delete')
    write(22, clone)
    const reading = await countProject(clone)
    assert.equal(reading.lines, 2)
    assert.equal(reading.base.commit, git(clone, 'rev-parse', 'origin/main'))
  }
})

test('opening balance precedes the first loss, deletion to zero and live edits', async t => {
  const {root, commit, write} = repository(t)
  commit(120, 1)
  commit(90, 8)
  commit(0, 9)
  write(7)
  const snapshot = await countProject(root)
  snapshot.observedAt = new Date(2026, 0, 14, 13).getTime()
  const cache = historyCache()
  const week = await projectHistory(snapshot, '7d', cache)
  assert.equal(week.openingTotal, 120)
  assert.deepEqual(week.points.map(p => [p.total, p.delta]),
    [[90, -30], [0, -90], [0, 0], [0, 0], [0, 0], [0, 0], [7, 7]])
  for (const range of ['all', '30d', '7d', '24h']) {
    const {openingTotal, points} = await projectHistory(snapshot, range, cache)
    let balance = openingTotal
    for (const point of points) {
      assert.ok(point.total >= 0)
      balance += point.delta
      assert.equal(balance, point.total)
    }
    assert.equal(balance, snapshot.lines)
  }
})

test('missing earlier history does not manufacture an opening balance or first gain', async t => {
  const {dir, remote, git, commit, publish} = repository(t)
  commit(10, 1)
  commit(8, 2)
  publish()
  const clone = join(dir, 'partial')
  git(dir, 'clone', '-q', '--depth=1', pathToFileURL(remote).href, clone)
  git(clone, 'remote', 'remove', 'origin')
  git(clone, 'reflog', 'expire', '--expire=all', '--all')
  const snapshot = await countProject(clone)
  snapshot.observedAt = new Date(2026, 0, 3, 13).getTime()
  const data = await projectHistory(snapshot, 'all', historyCache())
  assert.equal(data.openingTotal, null)
  assert.deepEqual(data.points.map(p => [p.total, p.delta]), [[8, null], [8, 0]])
  const {plot, elements, children} = historyPlot()
  plot.set(data, 'all')
  plot.select(0)
  assert.equal(elements['point-delta'].textContent, 'Δ —')
  assert.equal(children.find(n => n.class === 'curve').d.split('L').length, 2)
  assert.ok(children.every(n => n.class !== 'loss' && n.class !== 'gain'))
})

// The panel is an HTML frame. Exercise the same script and SVG coordinates
// in the Node runner, including the readout selected by the artist.
function historyPlot() {
  const elements = {}, children = []
  const element = () => ({
    style: {}, classList: {toggle() {}},
    setAttribute(key, value) { this[key] = String(value) },
  })
  const document = {
    getElementById: id => elements[id] ??= element(),
    createElementNS: element,
  }
  const svg = Object.assign(element(), {
    addEventListener() {}, getBoundingClientRect: () => ({width: 260}),
    replaceChildren() { children.length = 0 }, append(node) { children.push(node) },
  })
  const code = readFileSync(new URL('chart.js', import.meta.url), 'utf8')
  const Plot = runInNewContext(code + '\nHistoryPlot', {document, ResizeObserver: class { observe() {} }})
  return {plot: new Plot(svg), elements, children}
}

test('only loss bars cross below the change axis, even after a small loss in a large project', () => {
  const {plot, children, elements} = historyPlot()
  const points = [[42601, -81], [43024, 423], [0, -43024]].map(([total, delta], i) =>
    ({total, delta, start: i * 3600000, end: (i + 1) * 3600000}))
  plot.set({points, openingTotal: 42682, timeZone: 'UTC'}, '24h')
  const zero = Number(children.find(n => n.class === 'zero').y1)
  const path = children.find(n => n.class === 'curve').d
  const ys = [...path.matchAll(/[ML][\d.]+ ([\d.]+)/g)].map(m => Number(m[1]))
  assert.deepEqual(ys, [42682, 42601, 43024, 0].map(plot.coords.totalY))
  assert.ok(ys.every(y => y < zero))
  const losses = children.filter(n => n.class === 'loss')
  assert.equal(losses.length, 2)
  assert.ok(losses.every(n => Number(n.y) === zero && Number(n.height) > 0))
  assert.ok(Number(children.find(n => n.class === 'gain').y) < zero)
  assert.ok(children.some(n => n.textContent?.startsWith('-')))
  plot.select(0)
  assert.equal(elements['point-delta'].textContent, 'Δ -81')
  assert.match(elements['point-total'].textContent, /^Σ 42\s601$/)
  plot.select(2)
  assert.equal(elements['point-total'].textContent, 'Σ 0')
})
