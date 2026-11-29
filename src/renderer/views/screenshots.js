// Галерея скриншотов всех сборок
import { call, esc, icon, on, toast, errToast, contextMenu, t } from '../ui.js'
import { fmtDate } from '../i18n.js'
import { state, registerView, navigate } from '../core.js'

const memory = { inst: '' }
const src = s => `axo://inst/${encodeURIComponent(s.inst)}/screenshots/${encodeURIComponent(s.name)}`

registerView('screenshots', async el => {
  let all = await call('screenshots:all')
  const draw = () => {
    const insts = [...new Map(all.map(s => [s.inst, s.instName])).entries()]
    if (memory.inst && !insts.some(([id]) => id === memory.inst)) memory.inst = ''
    const list = memory.inst ? all.filter(s => s.inst === memory.inst) : all
    el.innerHTML = `
      <div class="row between wrap" style="margin-bottom:16px">
        <h1 style="margin:0">${t('Скриншоты')} <span class="dim" style="font-size:16px">${list.length}</span></h1>
        ${insts.length > 1 ? `<select class="select" id="ss-inst"><option value="">${t('Все сборки')}</option>${insts.map(([id, n]) => `<option value="${esc(id)}" ${id === memory.inst ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>` : ''}
      </div>
      ${list.length ? `<div class="shots">${list.map((s, i) => `
        <figure class="shot" data-i="${all.indexOf(s)}" style="animation-delay:${Math.min(i, 30) * 15}ms">
          <img src="${src(s)}" loading="lazy">
          <figcaption><span class="grow">${esc(s.instName)}</span><span class="dim">${fmtDate(s.mtime)}</span></figcaption>
          <div class="shot-act">
            <button class="btn sm icon" data-copy="${all.indexOf(s)}" data-tip="${t('Копировать')}">${icon('copy')}</button>
            <button class="btn sm icon" data-del="${all.indexOf(s)}" data-tip="${t('В корзину')}">${icon('trash')}</button>
          </div>
        </figure>`).join('')}</div>`
      : `<div class="empty"><div class="big">${icon('camera')}</div><h2>${t('Пока нет скриншотов')}</h2><p class="muted">${t('Нажмите F2 в игре — снимок появится здесь.')}</p></div>`}`
    const sel = el.querySelector('#ss-inst')
    if (sel) sel.onchange = () => { memory.inst = sel.value; draw() }
  }
  draw()

  const copy = async s => { try { await call('screenshots:copy', s.inst, s.name); toast(t('Скриншот скопирован'), t('Вставьте его в Discord или Telegram'), 'success', 'copy') } catch (e) { errToast(e) } }
  const del = async s => {
    try { await call('screenshots:delete', s.inst, s.name); all = all.filter(x => x !== s); draw(); toast(t('Скриншот в корзине'), '', 'success') } catch (e) { errToast(e) }
  }
  on(el, '[data-copy]', 'click', (e, b) => { e.stopPropagation(); copy(all[Number(b.dataset.copy)]) })
  on(el, '[data-del]', 'click', (e, b) => { e.stopPropagation(); del(all[Number(b.dataset.del)]) })
  on(el, '.shot', 'click', (_, f) => viewer(Number(f.dataset.i)))
  el.addEventListener('contextmenu', e => {
    const f = e.target.closest('.shot'); if (!f) return
    e.preventDefault()
    const s = all[Number(f.dataset.i)]
    contextMenu(e.clientX, e.clientY, [
      { icon: 'copy', label: t('Копировать'), action: () => copy(s) },
      { icon: 'external', label: t('Открыть'), action: () => call('screenshots:open', s.inst, s.name) },
      { icon: 'folder', label: t('Показать в папке'), action: () => call('screenshots:show', s.inst, s.name) },
      { icon: 'box', label: t('Перейти к сборке'), action: () => navigate('instance', { id: s.inst }) },
      '-',
      { icon: 'trash', label: t('В корзину'), danger: true, action: () => del(s) },
    ])
  })

  // просмотр с листанием стрелками
  function viewer(i) {
    const list = memory.inst ? all.filter(s => s.inst === memory.inst) : all
    let pos = list.indexOf(all[i])
    const box = document.createElement('div')
    box.className = 'shot-viewer'
    const show = () => {
      const s = list[pos]
      box.innerHTML = `<img src="${src(s)}"><div class="sv-bar"><span class="grow"><b>${esc(s.instName)}</b> <span class="dim">· ${fmtDate(s.mtime)} · ${pos + 1}/${list.length}</span></span>
        <button class="btn sm" data-v="copy">${icon('copy')}${t('Копировать')}</button><button class="btn sm" data-v="folder">${icon('folder')}${t('В папке')}</button><button class="btn sm icon" data-v="x">${icon('x')}</button></div>
        ${pos > 0 ? `<button class="sv-nav l" data-v="prev">${icon('back')}</button>` : ''}${pos < list.length - 1 ? `<button class="sv-nav r" data-v="next">${icon('forward')}</button>` : ''}`
    }
    const close = () => { box.remove(); document.removeEventListener('keydown', key) }
    const key = e => {
      if (e.key === 'Escape') close()
      else if (e.key === 'ArrowLeft' && pos > 0) { pos--; show() }
      else if (e.key === 'ArrowRight' && pos < list.length - 1) { pos++; show() }
    }
    box.onclick = e => {
      const v = e.target.closest('[data-v]')?.dataset.v
      if (v === 'prev') { pos--; show() } else if (v === 'next') { pos++; show() }
      else if (v === 'copy') copy(list[pos])
      else if (v === 'folder') call('screenshots:show', list[pos].inst, list[pos].name)
      else if (v === 'x' || e.target === box) close()
    }
    document.addEventListener('keydown', key)
    document.body.append(box)
    show()
  }
})
