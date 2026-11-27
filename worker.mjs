import {isAbsolute} from 'node:path'
import {countProject} from './stats.mjs'

const cacheAge = 25_000
const cache = new Map()
const pending = new Map()

async function count(path, branch, refresh) {
  const key = JSON.stringify([path, branch])
  const cached = cache.get(key)
  if (!refresh && cached && Date.now() - cached.time < cacheAge) return cached.result
  if (pending.has(key)) return pending.get(key)

  const job = countProject(path).then(result => {
    cache.delete(key)
    cache.set(key, {result, time: Date.now()})
    if (cache.size > 16) cache.delete(cache.keys().next().value)
    return result
  }).finally(() => pending.delete(key))
  pending.set(key, job)
  return job
}

export default function activate(orca) {
  orca.panels.handle('project.summary', async (input, {signal}) => {
    const [focused, {workspaces}] = await Promise.all([
      orca.host.call('workspace.readContext', {}, {signal}),
      orca.host.call('workspace.list', {}, {signal})
    ])
    if (!focused?.workspaceId || focused.workspaceId !== input?.workspaceId) return {state: 'changed'}
    const item = workspaces.find(row => row.id === focused.workspaceId)
    if (!item) return {state: 'unavailable', message: 'Orca ещё не определила рабочую папку.'}
    if ((item.hostId && item.hostId !== 'local') || !isAbsolute(item.path) || /^[\\/]{2}/.test(item.path)) {
      return {state: 'unavailable', message: 'Подсчёт доступен для локальных рабочих папок.'}
    }
    try {
      const result = await count(item.path, item.branch, input.refresh === true)
      return {state: 'ready', ...result, name: item.project || item.name, branch: item.branch}
    } catch (error) {
      return {state: 'unavailable', message: error instanceof Error ? error.message : 'Не удалось прочитать проект.'}
    }
  })
}
