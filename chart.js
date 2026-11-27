class HistoryPlot {
  constructor(svg) {
    this.svg = svg
    this.points = []
    this.count = new Intl.NumberFormat('ru-RU')
    this.signed = new Intl.NumberFormat('ru-RU', {signDisplay: 'exceptZero'})
    new ResizeObserver(() => this.draw()).observe(svg)
    const hit = event => {
      const rect = svg.getBoundingClientRect()
      return Math.max(0, Math.min(this.points.length - 1,
        Math.floor((event.clientX - rect.left - this.left) / this.slot)))
    }
    svg.addEventListener('pointermove', event => {
      if (this.slot && event.pointerType !== 'touch') this.select(hit(event))
    })
    svg.addEventListener('pointerdown', event => {
      if (this.slot) this.select(this.pinned = hit(event))
    })
    svg.addEventListener('pointerleave', () => this.select(this.pinned))
    svg.addEventListener('keydown', event => {
      const index = {ArrowLeft: this.index - 1, ArrowRight: this.index + 1, Home: 0, End: this.points.length - 1}[event.key]
      if (index === undefined || !this.points.length) return
      event.preventDefault()
      this.select(this.pinned = Math.max(0, Math.min(this.points.length - 1, index)))
    })
  }

  set(data, range) {
    const keep = this.range === range && this.points[this.pinned] && !this.points[this.pinned].live
      ? this.points[this.pinned].start : null
    this.points = data.points
    this.range = range
    const dateFmt = options => new Intl.DateTimeFormat('ru-RU', {timeZone: data.timeZone, ...options})
    this.hour = dateFmt({hour: '2-digit', minute: '2-digit'})
    this.day = dateFmt({day: 'numeric', month: 'short'})
    const year = dateFmt({year: 'numeric'})
    const spansYears = this.points.length && year.format(this.points[0].start) !== year.format(this.points.at(-1).end)
    this.axisDate = spansYears ? dateFmt({month: 'short', year: '2-digit'}) : this.day
    this.rangeDate = spansYears ? dateFmt({day: 'numeric', month: 'short', year: 'numeric'}) : this.day
    this.full = dateFmt({day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'})
    this.pinned = this.points.findIndex(p => p.start === keep)
    if (this.pinned < 0) this.pinned = this.points.length - 1
    this.draw()
  }

  clear() {
    this.points = []
    this.range = this.slot = null
    this.svg.replaceChildren()
  }

  draw() {
    const pts = this.points, svg = this.svg
    const width = Math.round(svg.getBoundingClientRect().width)
    if (!width || !pts.length) return
    svg.replaceChildren()
    svg.setAttribute('viewBox', '0 0 ' + width + ' 117')
    svg.setAttribute('aria-valuemin', '1')
    svg.setAttribute('aria-valuemax', String(pts.length))
    const add = (tag, attrs, text) => {
      const element = document.createElementNS('http://www.w3.org/2000/svg', tag)
      for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value)
      if (text !== undefined) element.textContent = text
      svg.append(element)
      return element
    }
    const line = (x1, y1, x2, y2, cls) => add('line', {x1, y1, x2, y2, class: cls})
    const label = (x, y, value, align) => add('text', {x, y, 'text-anchor': align}, value)
    const nice = v => {
      const base = 10 ** Math.floor(Math.log10(Math.max(1, v)))
      return ([1, 2, 5, 10].find(n => n * base >= v) ?? 10) * base
    }
    const compact = value => {
      const abs = Math.abs(value)
      const factor = abs >= 1e9 ? 1e9 : abs >= 1e6 ? 1e6 : abs >= 1000 ? 1000 : 1
      return (value / factor).toLocaleString('ru-RU', {maximumFractionDigits: 1})
        + ({1: '', 1000: 'к', 1000000: 'м', 1000000000: 'млрд'}[factor])
    }
    const signed = n => (n > 0 ? '+' : '') + compact(n)
    const deltas = pts.map(p => p.delta).filter(Number.isFinite)
    const totals = pts.map(p => p.total).filter(Number.isFinite)
    const minChange = Math.min(0, ...deltas), maxChange = Math.max(0, ...deltas)
    const dLow = minChange < 0 ? -nice(-minChange) : 0
    const dHigh = maxChange > 0 ? nice(maxChange) : dLow === 0 ? 1 : 0
    const min = totals.length ? Math.min(...totals) : 0, max = totals.length ? Math.max(...totals) : 0
    const step = nice((max - min || Math.max(2, max * .05)) / 2)
    const tLow = Math.max(0, Math.floor((min === max ? min - step : min) / step) * step)
    const tHigh = Math.max(tLow + step, Math.ceil((min === max ? max + step : max) / step) * step)
    const left = this.left = Math.max(26, 6 + 5.7 * Math.max(signed(dLow).length, signed(dHigh).length))
    const right = width - Math.max(26, 6 + 5.7 * Math.max(compact(tLow).length, compact(tHigh).length))
    const top = 7, bottom = 96
    const slot = this.slot = Math.max(1, (right - left) / pts.length)
    const x = i => left + (i + .5) * slot
    const deltaY = d => bottom - (d - dLow) / (dHigh - dLow) * (bottom - top)
    const totalY = value => bottom - (value - tLow) / (tHigh - tLow) * (bottom - top)
    const zero = deltaY(0)
    const ticks = new Set([dLow, 0, dHigh])
    if (ticks.size === 2 && (dHigh - dLow) >= 2) ticks.add(Math.round((dHigh + dLow) / 2))
    for (const value of ticks) {
      const y = deltaY(value)
      line(left, y, right, y, value === 0 ? 'zero' : 'guide')
      if (value === 0 || Math.abs(y - zero) >= 11) label(left - 4, y + 3, signed(value), 'end')
    }
    label(right + 4, top + 3, compact(tHigh), 'start')
    label(right + 4, bottom + 3, compact(tLow), 'start')
    const bar = Math.min(20, Math.max(1, slot * .61))
    for (const [i, p] of pts.entries()) {
      if (!p.delta) continue
      const height = Math.max(1, Math.abs(deltaY(p.delta) - zero))
      add('rect', {x: x(i) - bar / 2, y: p.delta > 0 ? zero - height : zero, width: bar, height,
                   class: p.delta < 0 ? 'loss' : 'gain'})
    }
    let path = '', move = true
    for (const [i, p] of pts.entries()) {
      if (p.total === null) { move = true; continue }
      path += (move ? 'M' : 'L') + x(i) + ' ' + totalY(p.total) + ' '
      move = false
    }
    add('path', {d: path, class: 'curve'})
    const tickIndices = new Set([0, pts.length - 1])
    if (right - left > 140 && pts.length >= 4) tickIndices.add(Math.floor((pts.length - 1) / 2))
    for (const i of tickIndices) {
      const p = pts[i]
      const edge = i === 0 ? 'start' : i === pts.length - 1 ? 'end' : 'middle'
      const tx = i === 0 ? left : i === pts.length - 1 ? right : x(i)
      label(tx, 112, p.live ? 'Сейчас' : (this.range === '24h' ? this.hour : this.axisDate).format(p.start), edge)
    }
    this.cross = line(0, top, 0, bottom, 'cross')
    this.marker = add('circle', {r: 2.8, class: 'marker'})
    this.coords = {x, totalY}
    this.select(this.pinned)
  }

  select(i) {
    const p = this.points[i]
    if (!p || !this.coords) return
    this.index = i
    const x = this.coords.x(i)
    this.cross.setAttribute('x1', x)
    this.cross.setAttribute('x2', x)
    this.marker.style.display = p.total === null ? 'none' : ''
    if (p.total !== null) {
      this.marker.setAttribute('cx', x)
      this.marker.setAttribute('cy', this.coords.totalY(p.total))
    }
    const periodEnd = Math.max(p.start, p.end - (p.live ? 0 : 1))
    const date = this.range === '24h' ? this.day.format(p.start) + ' · ' + this.hour.format(p.start)
      : this.rangeDate.formatRange(p.start, periodEnd)
    const delta = p.delta === null ? '—' : this.signed.format(p.delta)
    const total = p.total === null ? '—' : this.count.format(p.total)
    const stamp = document.getElementById('point-date')
    stamp.textContent = date
    stamp.dateTime = new Date(p.start).toISOString()
    stamp.title = this.full.format(p.start) + ' — ' + this.full.format(periodEnd) + (p.live ? ' · с рабочей копией' : '')
    const change = document.getElementById('point-delta')
    change.textContent = 'Δ ' + delta
    change.classList.toggle('negative', p.delta < 0)
    document.getElementById('point-total').textContent = 'Σ ' + total
    this.svg.setAttribute('aria-valuenow', String(i + 1))
    this.svg.setAttribute('aria-valuetext', date + ', изменение ' + delta + ', всего ' + total + (p.live ? ', с рабочей копией' : ''))
  }
}
