const byId = id => document.getElementById(id)
const number = new Intl.NumberFormat('ru-RU')
const plural = new Intl.PluralRules('ru-RU')
const percent = new Intl.NumberFormat('ru-RU', {style: 'percent', maximumFractionDigits: 1})
const interval = 40_000
let activeId
let activeBranch
let generation = 0
let timer
let pending = false
let hasReading = false

function noun(n, one, few, many) {
  return {one, few, many}[plural.select(n)] || many
}

function showState(message, clear = true) {
  byId('state').textContent = message
  byId('state').hidden = !message
  if (clear) {
    hasReading = false
    for (const id of ['reading', 'mix', 'footer']) byId(id).hidden = true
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
  const strip = byId('strip')
  const legend = byId('legend')
  strip.replaceChildren()
  legend.replaceChildren()
  const list = [...languages].filter(lang => lang.lines > 0).sort((a, b) => b.lines - a.lines)
  const entries = list.slice(0, 3)
  if (list.length > 3) entries.push({
    name: 'Остальные',
    lines: list.slice(3).reduce((sum, lang) => sum + lang.lines, 0)
  })
  entries.forEach(({name, lines}, index) => {
    const segment = document.createElement('span')
    segment.className = 'tone-' + index
    segment.style.flex = String(lines)
    strip.append(segment)
    const item = document.createElement('li')
    item.className = segment.className
    item.textContent = name
    const ratio = percent.format(lines / total)
    item.title = name + ' · ' + number.format(lines) + ' ' + noun(lines, 'строка', 'строки', 'строк') + ' · ' + ratio
    item.setAttribute('aria-label', item.title)
    legend.append(item)
  })
  byId('mix').hidden = !entries.length
}

function showReading(data) {
  showIdentity(data.name, data.branch)
  byId('lines').textContent = number.format(data.lines)
  byId('unit').textContent = noun(data.lines, 'строка кода', 'строки кода', 'строк кода')
  byId('files').textContent = number.format(data.files) + ' ' + noun(data.files, 'файл', 'файла', 'файлов')
  byId('basis').textContent = data.basis
  renderMix(data.languages, data.lines)
  byId('reading').hidden = byId('footer').hidden = false
  showState('', false)
  hasReading = true
}

async function update(force = false) {
  clearTimeout(timer)
  if (!activeId || pending || document.hidden) return
  const version = generation
  pending = true
  byId('refresh').disabled = true
  try {
    const data = await window.orca.plugin.request('project.summary', {
      workspaceId: activeId, refresh: force
    }, {timeoutMs: 120_000})
    if (version !== generation) return
    if (data.state === 'ready') showReading(data)
    else if (data.state === 'changed') showState('Определяем проект…')
    else showState(data.message)
  } catch {
    if (version === generation) {
      showState(hasReading ? 'Не удалось обновить. Показан предыдущий подсчёт.' : 'Не удалось прочитать статистику проекта.', !hasReading)
    }
  } finally {
    if (version === generation) {
      pending = false
      byId('refresh').disabled = false
      if (!document.hidden) timer = setTimeout(update, interval)
    }
  }
}

window.orca.on('workspace.changed', ({context}) => {
  const next = context?.workspaceId || null
  const branch = context?.branch || ''
  if (next === activeId && branch === activeBranch) return
  activeId = next
  activeBranch = branch
  generation++
  pending = false
  clearTimeout(timer)
  showIdentity(context?.displayName, context?.branch)
  showState(next ? 'Считаем строки…' : 'Выбери рабочую папку в Orca.')
  byId('refresh').disabled = !next
  update()
})
byId('refresh').addEventListener('click', () => update(true))
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(timer)
  else update()
})
