// «Поделиться сборкой» по коду и импорт из других лаунчеров
import { call, esc, icon, modal, toast, errToast, instIcon, LOADERS, on, t } from './ui.js'
import { state, navigate, refreshInstances } from './core.js'
import { confetti } from './fun.js'

/** Окно «Поделиться»: код и ссылка */
export async function shareDialog(instId) {
  const inst = state.instances.find(i => i.id === instId)
  const { el, close } = modal({
    title: t('Поделиться «{name}»', { name: inst?.name || '' }),
    body: `<div id="sh-body"><div class="spinner"></div><p class="muted" style="text-align:center">${t('Собираю список модов…')}</p></div>`,
    foot: `<button class="btn" data-x>${t('Закрыть')}</button>`,
  })
  el.querySelector('[data-x]').onclick = close
  let r
  try { r = await call('share:create', instId) } catch (e) { close(); return errToast(e) }
  el.querySelector('#sh-body').innerHTML = `
    <p class="muted" style="margin-top:0">${t('Отправьте ссылку или код другу. В Axolaunch он нажмёт «Новая сборка» → «По коду», и все моды скачаются сами.')}</p>
    <label class="field">${t('Ссылка')}<div class="row"><input class="input grow mono" readonly value="${esc(r.link)}"><button class="btn primary" data-copy="${esc(r.link)}">${icon('copy')}${t('Копировать')}</button></div></label>
    <label class="field">${t('Код')}<div class="row"><input class="input grow mono" readonly value="${esc(r.code)}"><button class="btn" data-copy="${esc(r.code)}">${icon('copy')}${t('Копировать')}</button></div></label>
    <div class="share-meta">${icon('box')}<span>${t('В коде {n} файлов', { n: r.total - r.skipped })}</span></div>
    ${r.skipped ? `<div class="share-warn">${icon('alert')}<span>${t('{n} файлов добавлены вручную и не найдены на Modrinth — их в коде нет, передайте их отдельно.', { n: r.skipped })}</span></div>` : ''}
    <p class="dim" style="font-size:12px;margin-bottom:0">${t('Настройки модов (папка config) и миры в код не входят.')}</p>`
  on(el, '[data-copy]', 'click', async (_, b) => { await call('app:copyText', b.dataset.copy); toast(t('Скопировано'), '', 'success', 'copy') })
}

/** Окно «Сборка по коду» */
export async function importCodeDialog(prefill = '') {
  const { el, close } = modal({
    title: t('Сборка по коду'),
    body: `
      <label class="field">${t('Код или ссылка')}<textarea class="input mono" id="ic-code" rows="3" placeholder="AXO1-…">${esc(prefill)}</textarea></label>
      <div id="ic-info"></div>`,
    foot: `<button class="btn" data-x>${t('Отмена')}</button><button class="btn primary" id="ic-go" disabled>${icon('download')}${t('Установить')}</button>`,
  })
  el.querySelector('[data-x]').onclick = close
  const ta = el.querySelector('#ic-code'), info = el.querySelector('#ic-info'), go = el.querySelector('#ic-go')
  const check = async () => {
    const v = ta.value.trim()
    if (!v) { info.innerHTML = ''; go.disabled = true; return }
    try {
      const d = await call('share:decode', v)
      info.innerHTML = `<div class="share-meta">${instIcon({ id: d.name, name: d.name })}<div><b>${esc(d.name)}</b><div class="dim">${esc(LOADERS[d.loader] || d.loader)} ${esc(d.mcVersion)} · ${t('{n} модов и ресурсов', { n: d.modrinth.length + d.curseforge.length })}</div></div></div>`
      go.disabled = false
    } catch (e) { info.innerHTML = `<div class="share-warn">${icon('alert')}<span>${esc(e.message)}</span></div>`; go.disabled = true }
  }
  ta.oninput = check
  if (prefill) check()
  else setTimeout(() => ta.focus(), 50)
  go.onclick = async () => {
    go.disabled = true
    close()
    toast(t('Устанавливаю сборку'), t('Прогресс — в загрузках слева внизу'), 'info', 'download')
    try {
      const r = await call('share:import', ta.value.trim())
      await refreshInstances()
      if (r.failed.length) toast(t('Не всё удалось скачать'), r.failed.slice(0, 5).join(', ') + (r.failed.length > 5 ? '…' : ''), 'error')
      else { toast(t('Сборка готова'), r.inst.name, 'success'); confetti(20) }
      navigate('instance', { id: r.inst.id })
    } catch (e) { errToast(e) }
  }
}

const SRC = () => ({
  modrinth: ['Modrinth App', 'modrinth'],
  curseforge: ['CurseForge', 'curseforge'],
  prism: ['Prism Launcher', 'box'],
  multimc: ['MultiMC', 'box'],
  official: [t('Официальный лаунчер / TLauncher'), 'world'],
})

/** Окно «Импорт из другого лаунчера» */
export async function importLaunchersDialog() {
  const { el, close } = modal({
    title: t('Импорт из другого лаунчера'), wide: true,
    body: `<div id="il-body"><div class="spinner"></div><p class="muted" style="text-align:center">${t('Ищу сборки на компьютере…')}</p></div>`,
    foot: `<label class="row" style="gap:8px;cursor:pointer;margin-right:auto"><span class="toggle"><input type="checkbox" id="il-saves"><span></span></span><span class="muted">${t('Копировать миры')}</span></label>
      <button class="btn" id="il-folder">${icon('folder')}${t('Выбрать папку…')}</button><button class="btn" data-x>${t('Закрыть')}</button>`,
  })
  el.querySelector('[data-x]').onclick = close
  let found = {}
  const all = []
  try { found = await call('import:scan') } catch (e) { errToast(e) }
  const { SOURCE_ICONS } = await import('./sources.js')
  const srcIcon = k => SOURCE_ICONS[k] || icon(SRC()[k][1])
  const groups = Object.entries(SRC()).map(([k, [name]]) => {
    const list = found[k] || []
    if (!list.length) return ''
    return `<div class="il-group"><h4>${srcIcon(k)}${esc(name)} <span class="dim">· ${list.length}</span></h4>${list.map(x => {
      const i = all.push(x) - 1
      return `<div class="il-item">${instIcon({ id: x.name, name: x.name })}<div class="grow"><b>${esc(x.name)}</b><div class="dim">${esc(LOADERS[x.loader] || x.loader)} ${esc(x.mcVersion)} · ${t('{n} модов', { n: x.mods })}${x.worlds ? ' · ' + t('{n} миров', { n: x.worlds }) : ''}</div></div><button class="btn sm primary" data-imp="${i}">${icon('download')}${t('Импорт')}</button></div>`
    }).join('')}</div>`
  }).join('')
  el.querySelector('#il-body').innerHTML = groups || `<div class="empty" style="padding:24px"><div class="big">${icon('search')}</div>${t('Сборок других лаунчеров не найдено. Нажмите «Выбрать папку…» и укажите папку MultiMC или нужной сборки.')}</div>`
  const run = async (src, btn) => {
    if (btn) { btn.disabled = true; btn.innerHTML = `<span class="spin"></span>${t('Импорт…')}` }
    try {
      const inst = await call('import:run', src, { saves: el.querySelector('#il-saves').checked })
      await refreshInstances()
      toast(t('Сборка импортирована'), inst.name, 'success')
      if (btn) { btn.classList.add('done'); btn.innerHTML = `${icon('check')}${t('Готово')}` }
    } catch (e) { errToast(e, t('Импорт не удался')); if (btn) { btn.disabled = false; btn.innerHTML = `${icon('download')}${t('Импорт')}` } }
  }
  on(el, '[data-imp]', 'click', (_, b) => run(all[Number(b.dataset.imp)], b))
  el.querySelector('#il-folder').onclick = async () => {
    const src = await call('import:pickFolder').catch(errToast)
    if (!src) return
    if (src.unknown) return toast(t('Формат не распознан'), t('Выберите папку MultiMC, Prism, CurseForge или Modrinth App'), 'error')
    if (!src.many) return run(src)
    // выбрали папку MultiMC целиком — показываем все её сборки
    const body = el.querySelector('#il-body')
    if (!all.length) body.innerHTML = ''
    body.insertAdjacentHTML('afterbegin', `<div class="il-group"><h4>${icon('folder')}${esc(src.name)} <span class="dim">· ${src.many.length}</span></h4>${src.many.map(x => {
      const i = all.push(x) - 1
      return `<div class="il-item">${instIcon({ id: x.name, name: x.name })}<div class="grow"><b>${esc(x.name)}</b><div class="dim">${esc(LOADERS[x.loader] || x.loader)} ${esc(x.mcVersion)} · ${t('{n} модов', { n: x.mods })}${x.worlds ? ' · ' + t('{n} миров', { n: x.worlds }) : ''}</div></div><button class="btn sm primary" data-imp="${i}">${icon('download')}${t('Импорт')}</button></div>`
    }).join('')}</div>`)
  }
}
