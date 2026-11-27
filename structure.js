class DirectoryTree {
  constructor(host, request) {
    this.host = host
    this.request = request
    this.expanded = new Set()
    this.pages = new Map()
    this.loading = new Set()
    this.errors = new Set()
    this.number = new Intl.NumberFormat('ru-RU')
    this.percent = new Intl.NumberFormat('ru-RU', {style: 'percent', maximumFractionDigits: 1})
  }

  clear() {
    this.snapshot = null
    this.expanded.clear()
    this.pages.clear()
    this.loading.clear()
    this.errors.clear()
    this.host.replaceChildren()
  }

  set(data) {
    this.total = data.lines
    if (this.snapshot === data.snapshot) return
    const largest = data.directory.children[0]
    if (!this.snapshot && largest?.directory) this.expanded.add(largest.name)
    this.snapshot = data.snapshot
    this.pages.clear()
    this.loading.clear()
    this.errors.clear()
    this.pages.set('', data.directory)
    this.render()
  }

  async load(path, offset) {
    const stamp = this.snapshot
    if (this.loading.has(path)) return
    this.loading.add(path)
    this.errors.delete(path)
    try {
      const data = await this.request(path, offset, stamp)
      if (this.snapshot !== stamp) return
      if (data.state !== 'ready' || data.snapshot !== stamp) throw new Error()
      const chunk = data.directory
      const existing = this.pages.get(path)
      this.pages.set(path, {...chunk, children: offset ? [...(existing?.children ?? []), ...chunk.children] : chunk.children})
    } catch {
      if (this.snapshot === stamp) this.errors.add(path)
    } finally {
      if (this.snapshot === stamp) {
        this.loading.delete(path)
        this.render()
      }
    }
  }

  icon(directory, open) {
    const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('viewBox', '0 0 16 16')
    svg.setAttribute('class', 'node-icon')
    svg.setAttribute('aria-hidden', 'true')
    const path = document.createElementNS(ns, 'path')
    const folded = 'M2 4.5h4l1.5 1.6H14v6.8H2z'
    const opened = 'M2 7V4h3.8l1.5 1.6h5.4V7 M2 7.4h12l-1.6 5.5H3z'
    path.setAttribute('d', directory ? (open ? opened : folded) : 'M4 2h5l3 3v9H4z M9 2v3.5h3')
    svg.append(path)
    return svg
  }

  render() {
    const tree = this
    const scroll = this.host.scrollTop
    const prior = this.host.contains(document.activeElement) ? document.activeElement.dataset.key : undefined
    let restore
    function action(label, key, run) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = label
      btn.dataset.key = key
      if (prior === key) restore = btn
      btn.addEventListener('click', run)
      return btn
    }
    function level(path, depth, parentTotal) {
      const ul = document.createElement('ul')
      ul.className = 'branches' + (depth === 0 ? ' root' : depth > 3 ? ' deep' : '')
      const page = tree.pages.get(path)
      for (const n of page?.children ?? []) {
        const key = path ? path + '/' + n.name : n.name, open = tree.expanded.has(key)
        const li = document.createElement('li')
        const row = n.directory ? action('', 'dir:' + key, () => {
          if (tree.expanded.has(key)) tree.expanded.delete(key)
          else tree.expanded.add(key)
          tree.render()
        }) : document.createElement('div')
        row.className = 'node ' + (n.directory ? 'node-button' : 'node-file')
        if (n.directory) row.setAttribute('aria-expanded', String(open))
        const label = document.createElement('span')
        label.className = 'node-name'
        label.textContent = n.name
        const weight = document.createElement('span')
        weight.className = 'weight'
        weight.setAttribute('aria-hidden', 'true')
        const fill = document.createElement('i')
        fill.style.width = (100 * n.lines / parentTotal) + '%'
        weight.append(fill)
        const count = document.createElement('span')
        count.className = 'value'
        count.textContent = tree.number.format(n.lines)
        row.title = key + ' · ' + count.textContent + ' ' + noun(n.lines, 'строка', 'строки', 'строк') + ' · ' + tree.percent.format(n.lines / parentTotal)
          + ' родительской папки · ' + tree.percent.format(n.lines / tree.total) + ' проекта'
        if (n.directory) row.title += ' · ' + tree.number.format(n.files) + ' ' + noun(n.files, 'файл', 'файла', 'файлов')
        row.append(tree.icon(n.directory, open), label, weight, count)
        li.append(row)
        if (n.directory && open) li.append(level(key, depth + 1, n.lines))
        ul.append(li)
      }
      if (!page || page.next !== null) {
        const li = document.createElement('li'), more = Boolean(page)
        if (tree.errors.has(path) || more) {
          const btn = action(tree.errors.has(path) ? 'Повторить загрузку' : 'Показать ещё', 'page:' + path,
            () => { tree.load(path, page?.next ?? 0); tree.render() })
          btn.disabled = tree.loading.has(path)
          btn.className = 'tree-more'
          li.append(btn)
        } else {
          const note = document.createElement('span')
          note.className = 'tree-note'
          note.textContent = 'Загрузка…'
          li.append(note)
          if (!tree.loading.has(path)) tree.load(path, 0)
        }
        ul.append(li)
      }
      return ul
    }
    if (this.total === 0) {
      const text = document.createElement('p')
      text.className = 'state'
      text.textContent = 'Пока нет файлов со своим кодом.'
      this.host.replaceChildren(text)
    } else this.host.replaceChildren(level('', 0, this.total))
    this.host.scrollTop = scroll
    restore?.focus({preventScroll: true})
  }
}
