const byId = id => document.getElementById(id)
const number = new Intl.NumberFormat('ru-RU')
const plural = new Intl.PluralRules('ru-RU')
const percent = new Intl.NumberFormat('ru-RU', {style: 'percent', maximumFractionDigits: 1})
const interval = 40_000
let activeId, activeBranch, timer, snapshot, observedAt, chartLoading, chartShown
let generation = 0, pending = false, hasReading = false, range = '24h'
const plot = new HistoryPlot(byId('plot'))
const request = (method, data) => window.orca.plugin.request(method, {workspaceId: activeId, ...data}, {timeoutMs: 120_000})
const tree = new DirectoryTree(byId('tree'), (path, offset, stamp) =>
  request('project.directory', {path, offset, snapshot: stamp}))

function noun(n, one, few, many) {
  return {one, few, many}[plural.select(n)] || many
}

function showState(message, clear = true) {
  byId('state').textContent = message
  byId('state').hidden = !message
  if (clear) {
    hasReading = false
    snapshot = null
    chartShown = chartLoading = null
    tree.clear()
    plot.clear()
    for (const id of ['reading', 'mix', 'history', 'structure', 'footer', 'plot-body']) byId(id).hidden = true
  }
}

function showIdentity(name, branch) {
  byId('project').textContent = name || 'Проект'
  byId('project').title = name || ''
  byId('branch').textContent = branch || ''
  byId('branch').title = branch || ''
  byId('branch').hidden = !branch || branch === name
}

function renderMix(languages, total) {
  const strip = byId('strip'), legend = byId('legend')
  strip.replaceChildren()
  legend.replaceChildren()
  const entries = languages.slice(0, 3)
  if (languages.length > 3) entries.push({name: 'Остальные', lines: languages.slice(3).reduce((n, x) => n + x.lines, 0)})
  entries.forEach(({name, lines}, index) => {
    const segment = document.createElement('span')
    segment.className = 'tone-' + index
    segment.style.flex = String(lines)
    strip.append(segment)
    const item = document.createElement('li')
    item.className = segment.className
    item.textContent = name
    item.title = name + ' · ' + number.format(lines) + ' ' + noun(lines, 'строка', 'строки', 'строк') + ' · ' + percent.format(lines / total)
    item.setAttribute('aria-label', item.title)
    legend.append(item)
  })
  byId('mix').hidden = !entries.length
}

async function loadChart(reset, force = false) {
  if (!snapshot || document.hidden) return
  const stamp = snapshot, selected = range, bucket = new Date(observedAt)
  if (selected === '24h') bucket.setMinutes(0, 0, 0)
  else bucket.setHours(0, 0, 0, 0)
  const key = [generation, stamp, selected, bucket.getTime()].join('|')
  if (chartLoading?.key === key) return
  if (!force && !reset && chartShown?.key === key && observedAt - chartShown.time < 300_000) return
  const job = {key}
  chartLoading = job
  if (reset) {
    byId('plot-body').hidden = true
    byId('history-state').textContent = 'Читаем историю Git…'
    byId('history-state').hidden = false
  }
  try {
    const data = await request('project.history', {snapshot: stamp, range: selected})
    if (chartLoading !== job || stamp !== snapshot) return
    if (data.state !== 'ready' || data.snapshot !== stamp) throw new Error(data.message || '')
    byId('history-state').hidden = true
    byId('plot-body').hidden = false
    plot.set(data, selected)
    chartShown = {key, time: observedAt}
  } catch (error) {
    if (chartLoading !== job) return
    byId('plot-body').hidden = true
    byId('history-state').hidden = false
    byId('history-state').textContent = 'История недоступна. Нажми обновить, чтобы повторить.'
    byId('history-state').title = error.message
  } finally {
    if (chartLoading === job) chartLoading = null
  }
}

function showReading(data, force) {
  const changed = snapshot !== data.snapshot
  snapshot = data.snapshot
  observedAt = data.observedAt
  showIdentity(data.name, data.branch)
  byId('lines').textContent = number.format(data.lines)
  byId('unit').textContent = noun(data.lines, 'строка кода', 'строки кода', 'строк кода')
  byId('tree-files').textContent = number.format(data.files) + ' ' + noun(data.files, 'файл', 'файла', 'файлов')
  byId('basis').textContent = data.basis
  renderMix(data.languages, data.lines)
  for (const id of ['reading', 'history', 'structure', 'footer']) byId(id).hidden = false
  showState('', false)
  tree.set(data)
  hasReading = true
  loadChart(changed || byId('plot-body').hidden, force)
}

async function update(force = false) {
  clearTimeout(timer)
  if (!activeId || pending || document.hidden) return
  const version = generation
  pending = true
  byId('refresh').disabled = true
  try {
    const data = await request('project.summary', {refresh: force})
    if (version !== generation) return
    if (data.state === 'ready') showReading(data, force)
    else if (data.state === 'changed') showState('Определяем проект…')
    else showState(data.message)
  } catch {
    if (version === generation) showState(hasReading ? 'Не удалось обновить. Показан предыдущий подсчёт.' : 'Не удалось прочитать статистику проекта.', !hasReading)
  } finally {
    if (version === generation) {
      pending = false
      byId('refresh').disabled = false
      if (!document.hidden) timer = setTimeout(update, interval)
    }
  }
}

window.orca.on('workspace.changed', ({context}) => {
  const next = context?.workspaceId || null, branch = context?.branch || ''
  if (next === activeId && branch === activeBranch) return
  activeId = next
  activeBranch = branch
  generation++
  pending = false
  clearTimeout(timer)
  showIdentity(context?.displayName, branch)
  showState(next ? 'Считаем строки…' : 'Выбери рабочую папку в Orca.')
  byId('refresh').disabled = !next
  update()
})
byId('refresh').addEventListener('click', () => update(true))
byId('periods').addEventListener('click', event => {
  const btn = event.target.closest('button[data-range]')
  if (!btn || btn.dataset.range === range) return
  range = btn.dataset.range
  for (const option of byId('periods').querySelectorAll('button')) option.setAttribute('aria-pressed', String(option === btn))
  loadChart(true)
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(timer)
  else update()
})
