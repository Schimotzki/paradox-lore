// 高性能虚拟滚动筛选排序表格（缓存 Intl.Collator + 软导航集成 + 零卡顿渲染）
import { esc, ui } from './shared.js'

const ROW_H = 34
const OVERSCAN = 14

export function mountTable(slot, { cols, rows, lang, onNavigate, facets = null, searchPlaceholder = null, initialSortCol = 0, rowHeight = ROW_H }) {
  const t = ui(lang)
  const collator = new Intl.Collator(lang === 'zh' ? 'zh-CN' : lang, { sensitivity: 'base', numeric: true })
  let sortCol = initialSortCol
  let sortDir = 1
  let globalQ = ''
  const colQ = cols.map(() => '')
  const facetVals = (facets || []).map(() => '')
  let filtered = rows

  // 预计算每列小写值，避免筛选时重复分配字符串
  const lcCols = cols.map((_, ci) => rows.map((r) => String(r.v[ci] ?? '').toLowerCase()))

  const facetHtml = facets?.length
    ? `<div class="tfacets">${facets.map((f, fi) => {
        if (f.type === 'pills') {
          const pills = f.options.map(([val, lbl, cnt]) =>
            `<button type="button" class="fpill${val === '' ? ' on' : ''}" data-fci="${fi}" data-fv="${esc(val)}">${esc(lbl)}${cnt != null ? ` <span>${cnt}</span>` : ''}</button>`
          ).join('')
          return `<div class="fpills" role="group" aria-label="${esc(f.label)}">${pills}</div>`
        }
        const opts = f.options.map(([val, lbl, cnt]) =>
          `<option value="${esc(val)}">${esc(lbl)}${cnt != null ? ` (${cnt})` : ''}</option>`
        ).join('')
        return `<select class="fsel" data-fci="${fi}" aria-label="${esc(f.label)}">${opts}</select>`
      }).join('')}</div>`
    : ''

  slot.innerHTML = facetHtml
    + `<div class="tbar">`
    + `<input class="t-q" type="search" placeholder="${esc(searchPlaceholder || t.filterAll)}" autocomplete="off" spellcheck="false" />`
    + `<span class="t-cnt">${esc(t.rowsCount(rows.length, rows.length))}</span>`
    + `</div>`
    + `<div class="twrap"><table class="grid">`
    + `<thead>`
    + `<tr class="heads">${cols.map((c, i) => `<th data-ci="${i}" class="${c.num ? 'num' : ''}${c.thumb ? ' th-thumb' : ''}">${esc(c.label)}<span class="sa"></span></th>`).join('')}</tr>`
    + `<tr class="filters">${cols.map((c, i) => `<th>${c.thumb ? '' : `<input data-fi="${i}" type="search" autocomplete="off" spellcheck="false" aria-label="${esc(c.label)}" />`}</th>`).join('')}</tr>`
    + `</thead><tbody></tbody>`
    + `</table></div>`

  const wrap = slot.querySelector('.twrap')
  const tbody = slot.querySelector('tbody')
  const cntEl = slot.querySelector('.t-cnt')
  const heads = [...slot.querySelectorAll('tr.heads th')]

  function applyFilterAndSort() {
    const gTerms = globalQ.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const activeCols = []
    for (let i = 0; i < colQ.length; i++) {
      const q = colQ[i].trim().toLowerCase()
      if (q) activeCols.push([i, q])
    }
    const activeFacets = []
    if (facets) {
      for (let fi = 0; fi < facets.length; fi++) {
        if (facetVals[fi] !== '') activeFacets.push([facets[fi].key, facetVals[fi]])
      }
    }
    if (!gTerms.length && !activeCols.length && !activeFacets.length) {
      filtered = rows.slice()
    } else {
      filtered = []
      outer: for (let ri = 0; ri < rows.length; ri++) {
        for (let k = 0; k < activeFacets.length; k++) {
          const [fk, fv] = activeFacets[k]
          if (String(rows[ri].f?.[fk] ?? '') !== fv) continue outer
        }
        for (let k = 0; k < activeCols.length; k++) {
          const [ci, q] = activeCols[k]
          if (!lcCols[ci][ri].includes(q)) continue outer
        }
        if (gTerms.length) {
          const hay = rows[ri].hay
          for (let k = 0; k < gTerms.length; k++) {
            if (!hay.includes(gTerms[k])) continue outer
          }
        }
        filtered.push(rows[ri])
      }
    }
    const isNum = !!cols[sortCol]?.num
    if (isNum) {
      filtered.sort((a, b) => ((Number(a.v[sortCol]) || 0) - (Number(b.v[sortCol]) || 0)) * sortDir)
    } else {
      filtered.sort((a, b) => collator.compare(String(a.v[sortCol] ?? ''), String(b.v[sortCol] ?? '')) * sortDir)
    }
    cntEl.textContent = t.rowsCount(filtered.length, rows.length)
    heads.forEach((th, i) => {
      th.querySelector('.sa').textContent = i === sortCol ? (sortDir > 0 ? ' ▲' : ' ▼') : ''
    })
    wrap.scrollTop = 0
    renderSlice()
  }

  let raf = 0
  function renderSlice() {
    raf = 0
    const h = wrap.clientHeight || 560
    const top = wrap.scrollTop
    const start = Math.max(0, Math.floor(top / rowHeight) - OVERSCAN)
    const end = Math.min(filtered.length, Math.ceil((top + h) / rowHeight) + OVERSCAN)
    const padTop = start * rowHeight
    const padBot = Math.max(0, (filtered.length - end) * rowHeight)
    const out = []
    if (padTop > 0) out.push(`<tr class="pad" style="height:${padTop}px"><td colspan="${cols.length}"></td></tr>`)
    for (let i = start; i < end; i++) {
      const r = filtered[i]
      let rowHtml = `<tr data-h="${r.href}">`
      for (let ci = 0; ci < cols.length; ci++) {
        const val = r.v[ci] ?? ''
        if (cols[ci].thumb) {
          rowHtml += `<td class="td-thumb">${val ? `<a href="${r.href}" tabindex="-1"><img class="ev-thumb" src="${esc(val)}" width="64" height="26" alt="" loading="lazy" decoding="async" /></a>` : ''}</td>`
        } else if (cols[ci].primary || (ci === 0 && !cols[0].thumb)) {
          rowHtml += `<td class="nm"><a href="${r.href}">${esc(val)}</a></td>`
        } else if (cols[ci].link && r.links?.[ci]) {
          rowHtml += `<td><a href="${r.links[ci]}">${esc(val)}</a></td>`
        } else {
          rowHtml += `<td class="${cols[ci].num ? 'num' : ''}">${esc(val)}</td>`
        }
      }
      out.push(rowHtml + '</tr>')
    }
    if (padBot > 0) out.push(`<tr class="pad" style="height:${padBot}px"><td colspan="${cols.length}"></td></tr>`)
    tbody.innerHTML = out.join('')
  }

  let timer
  const debounced = () => { clearTimeout(timer); timer = setTimeout(applyFilterAndSort, 70) }
  slot.querySelector('.t-q').addEventListener('input', (e) => { globalQ = e.target.value; debounced() })
  slot.querySelectorAll('tr.filters input').forEach((inp) => {
    inp.addEventListener('input', (e) => { colQ[Number(inp.dataset.fi)] = e.target.value; debounced() })
  })
  slot.querySelectorAll('.fpill[data-fci]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const fi = Number(btn.dataset.fci)
      facetVals[fi] = btn.dataset.fv
      slot.querySelectorAll(`.fpill[data-fci="${fi}"]`).forEach((b) => b.classList.toggle('on', b === btn))
      applyFilterAndSort()
    })
  })
  slot.querySelectorAll('.fsel[data-fci]').forEach((sel) => {
    sel.addEventListener('change', () => {
      facetVals[Number(sel.dataset.fci)] = sel.value
      applyFilterAndSort()
    })
  })
  heads.forEach((th) => {
    th.addEventListener('click', () => {
      const ci = Number(th.dataset.ci)
      if (sortCol === ci) sortDir = -sortDir
      else { sortCol = ci; sortDir = cols[ci].num ? -1 : 1 }
      applyFilterAndSort()
    })
  })
  tbody.addEventListener('click', (e) => {
    if (e.target.closest('a')) return
    const tr = e.target.closest('tr[data-h]')
    if (tr) {
      if (onNavigate) onNavigate(tr.dataset.h)
      else location.href = tr.dataset.h
    }
  })
  wrap.addEventListener('scroll', () => { if (!raf) raf = requestAnimationFrame(renderSlice) }, { passive: true })
  // 挂载时表格区域可能还没排好版（高度偏小），尺寸变化后按实际高度补齐可见行
  if ('ResizeObserver' in window) {
    let lastH = 0
    const ro = new ResizeObserver(() => {
      if (!wrap.isConnected) { ro.disconnect(); return }
      if (wrap.clientHeight !== lastH) { lastH = wrap.clientHeight; if (!raf) raf = requestAnimationFrame(renderSlice) }
    })
    ro.observe(wrap)
  }
  applyFilterAndSort()
}
