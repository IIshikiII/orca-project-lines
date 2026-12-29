import {createHash} from 'node:crypto'
import {isAbsolute} from 'node:path'
import {cacheDirectory} from './cache.mjs'
import {countProject} from './stats.mjs'
import {historyCache, periods, projectHistory} from './history.mjs'

const cacheAge = 25_000
const cache = new Map()
const pending = new Map()
const pageSize = 48

function indexPaths(paths) {
  const folders = new Map([['', new Map()]])
  for (const [path, lines] of paths) {
    let parent = ''
    const parts = path.split('/')
    for (const [i, name] of parts.entries()) {
      const directory = i < parts.length - 1
      const children = folders.get(parent)
      let node = children.get(name)
      if (!node) {
        node = {name, directory, lines: 0, files: 0}
        children.set(name, node)
      }
      node.lines += lines
      node.files++
      parent = parent ? parent + '/' + name : name
      if (directory && !folders.has(parent)) folders.set(parent, new Map())
    }
  }
  return new Map([...folders].map(([path, children]) => [path, [...children.values()].sort(
    (a, b) => b.lines - a.lines || a.name.localeCompare(b.name, 'ru')
  )]))
}

function page(index, path, offset = 0) {
  const children = index.get(path) ?? []
  const end = offset + pageSize
  return {path, offset, children: children.slice(offset, end), next: end < children.length ? end : null}
}

async function readWorkspace(orca, input, signal) {
  const [focused, {workspaces}] = await Promise.all([
    orca.host.call('workspace.readContext', {}, {signal}),
    orca.host.call('workspace.list', {}, {signal})
  ])
  if (!focused?.workspaceId || focused.workspaceId !== input?.workspaceId) return {state: 'changed'}
  const item = workspaces.find(row => row.id === focused.workspaceId)
  if (!item) return {state: 'unavailable', message: 'Orca ещё не определила рабочую папку.'}
  if ((item.hostId && item.hostId !== 'local') || !isAbsolute(item.path) || /^[\\/]{2}/.test(item.path))
    return {state: 'unavailable', message: 'Подсчёт доступен для локальных рабочих папок.'}
  return {item, key: JSON.stringify([focused.workspaceId, item.path, item.branch])}
}

async function count(key, item, refresh) {
  const old = cache.get(key)
  if (!refresh && old && Date.now() - old.time < cacheAge) return old
  if (pending.has(key)) return pending.get(key)
  const job = countProject(item.path).then(data => {
    data.paths.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    const id = createHash('sha256').update(JSON.stringify([key, data.head, data.base.commit, data.basis,
      [...(data.base.incoming ?? [])].sort(), data.paths])).digest('hex')
    const same = old?.id === id
    const entry = {id, data, time: data.observedAt, index: same ? old.index : indexPaths(data.paths),
                   history: old?.history ?? historyCache(cacheDirectory(), item.branch)}
    cache.delete(key)
    cache.set(key, entry)
    if (cache.size > 6) cache.delete(cache.keys().next().value)
    return entry
  }).finally(() => pending.delete(key))
  pending.set(key, job)
  return job
}

export default function activate(orca) {
  for (const method of ['summary', 'history', 'directory']) {
    orca.panels.handle('project.' + method, async (input, {signal}) => {
      try {
        const {item, key, ...state} = await readWorkspace(orca, input, signal)
        if (!item) return state
        if (method === 'summary') {
          const entry = await count(key, item, input.refresh === true)
          const {lines, files, languages, basis} = entry.data
          return {state: 'ready', snapshot: entry.id, name: item.project || item.name, branch: item.branch,
                  lines, files, languages, basis, observedAt: entry.time, directory: page(entry.index, '')}
        }
        const entry = cache.get(key)
        if (!entry || entry.id !== input.snapshot) return {state: 'changed'}
        if (method === 'directory') {
          if (typeof input.path !== 'string' || !entry.index.has(input.path)
              || !Number.isSafeInteger(input.offset) || input.offset < 0) return {state: 'missing'}
          return {state: 'ready', snapshot: entry.id, directory: page(entry.index, input.path, input.offset)}
        }
        if (!periods.has(input.range)) return {state: 'unavailable', message: 'Неизвестный период.'}
        const history = await projectHistory(entry.data, input.range, entry.history, signal)
        return {state: 'ready', snapshot: entry.id, ...history}
      } catch (error) {
        // Native filesystem errors can include the absolute path in their message.
        const message = error?.code === 'EACCES' ? 'Недостаточно прав для чтения проекта.'
          : error instanceof Error && !error.code ? error.message : 'Не удалось прочитать проект.'
        return {state: 'unavailable', message}
      }
    })
  }
}
