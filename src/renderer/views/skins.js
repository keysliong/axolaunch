// Скины: 3D-превью, библиотека, смена скина и плаща у аккаунта Microsoft
import { call, esc, icon, on, toast, errToast, promptDialog, confirmDialog, t } from '../ui.js'
import { registerView, activeAccount } from '../core.js'
import { confetti } from '../fun.js'

let libLoaded = null
const loadLib = () => libLoaded ||= new Promise((res, rej) => {
  if (window.skinview3d) return res()
  const s = document.createElement('script'); s.src = 'vendor/skinview3d.bundle.js'; s.onload = res; s.onerror = rej
  document.head.append(s)
})

// плоская картинка «спереди» для карточки — без WebGL, чтобы карточек могло быть много
function flatSkin(dataUrl, slim, canvas) {
  const img = new Image()
  img.onload = () => {
    const c = canvas.getContext('2d'), S = 4, old = img.height === 32
    canvas.width = 16 * S; canvas.height = 32 * S
    c.imageSmoothingEnabled = false
    const part = (sx, sy, w, h, dx, dy, flip) => {
      c.save()
      if (flip) { c.translate((dx + w) * S, dy * S); c.scale(-1, 1); c.drawImage(img, sx, sy, w, h, 0, 0, w * S, h * S) }
      else c.drawImage(img, sx, sy, w, h, dx * S, dy * S, w * S, h * S)
      c.restore()
    }
    const aw = slim ? 3 : 4, ax = slim ? 1 : 0
    // у старых скинов 64×32 шляпа часто залита сплошным цветом — Minecraft её тогда не рисует
    let hat = true
    if (old) { const tc = document.createElement('canvas'); tc.width = 8; tc.height = 8; const x = tc.getContext('2d'); x.drawImage(img, 40, 8, 8, 8, 0, 0, 8, 8); hat = x.getImageData(0, 0, 8, 8).data.some((v, i) => i % 4 === 3 && v < 255) }
    part(8, 8, 8, 8, 4, 0); if (hat) part(40, 8, 8, 8, 4, 0)   // голова + шляпа
    part(20, 20, 8, 12, 4, 8); if (!old) part(20, 36, 8, 12, 4, 8) // тело + куртка
    part(44, 20, aw, 12, ax, 8); if (!old) part(44, 36, aw, 12, ax, 8) // правая рука
    if (old) part(44, 20, aw, 12, 12, 8, true); else { part(36, 52, aw, 12, 12, 8); part(52, 52, aw, 12, 12, 8) } // левая рука
    part(4, 20, 4, 12, 4, 20); if (!old) part(4, 36, 4, 12, 4, 20)  // правая нога
    if (old) part(4, 20, 4, 12, 8, 20, true); else { part(20, 52, 4, 12, 8, 20); part(4, 52, 4, 12, 8, 20) } // левая нога
  }
  img.src = dataUrl
}

registerView('skins', async el => {
  const acc = activeAccount()
  el.innerHTML = `<div class="skins-layout">
      <div class="card skin-stage">
        <canvas id="sk-3d"></canvas>
        <div class="skin-stage-info" id="sk-info"></div>
        <div class="row" style="justify-content:center;gap:6px" id="sk-anim">
          ${[['walk', t('Ходьба')], ['idle', t('Стоит')], ['run', t('Бег')], ['fly', t('Полёт')]].map(([k, n], i) => `<button class="btn sm ${i === 0 ? 'primary' : ''}" data-anim="${k}">${n}</button>`).join('')}
        </div>
      </div>
      <div class="col" style="gap:16px;min-width:0">
        <div class="card" id="sk-acc"></div>
        <div class="card">
          <div class="row between wrap" style="margin-bottom:12px"><h2 style="margin:0">${t('Мои скины')}</h2>
            <div class="row" style="gap:6px"><button class="btn sm" id="sk-nick">${icon('search')}${t('По нику')}</button><button class="btn sm primary" id="sk-add">${icon('plus')}${t('Добавить файл')}</button></div></div>
          <div class="skin-grid" id="sk-grid"></div>
          <p class="dim" style="font-size:12px;margin:12px 0 0">${t('PNG 64×64. Скины можно перетащить прямо в это окно.')}</p>
        </div>
      </div>
    </div>`

  await loadLib().catch(() => {})
  const canvas = el.querySelector('#sk-3d')
  let viewer = null
  if (window.skinview3d) {
    viewer = new skinview3d.SkinViewer({ canvas, width: 300, height: 400 })
    viewer.fov = 40; viewer.zoom = 0.72
    viewer.autoRotate = true; viewer.autoRotateSpeed = 0.6
    viewer.animation = new skinview3d.WalkingAnimation()
    viewer.controls.enableZoom = false
  }
  const ANIM = { walk: () => new skinview3d.WalkingAnimation(), idle: () => new skinview3d.IdleAnimation(), run: () => new skinview3d.RunningAnimation(), fly: () => new skinview3d.FlyingAnimation() }
  on(el, '[data-anim]', 'click', (_, b) => {
    el.querySelectorAll('[data-anim]').forEach(x => x.classList.toggle('primary', x === b))
    if (viewer) viewer.animation = ANIM[b.dataset.anim]()
  })
  const resize = () => { if (viewer) { const r = canvas.parentElement.getBoundingClientRect(); viewer.setSize(Math.max(220, r.width - 32), Math.max(320, Math.min(520, window.innerHeight - 260))) } }
  resize(); window.addEventListener('resize', resize)

  let cur = null // скин аккаунта
  let lib = []
  let cape = ''
  const preview = (data, variant, label) => {
    if (viewer && data) viewer.loadSkin(data, { model: variant === 'slim' ? 'slim' : 'default' })
    if (viewer) { if (cape) viewer.loadCape(cape); else viewer.resetCape() }
    el.querySelector('#sk-info').innerHTML = label ? `<b>${esc(label)}</b> <span class="dim">· ${variant === 'slim' ? t('тонкие руки') : t('обычные руки')}</span>` : ''
  }

  function drawAcc() {
    const box = el.querySelector('#sk-acc')
    if (!acc) { box.innerHTML = `<h2>${t('Аккаунт')}</h2><p class="muted">${t('Добавьте аккаунт, чтобы менять скин.')}</p>`; return }
    if (cur?.offline) {
      box.innerHTML = `<h2>${esc(acc.name)}</h2><p class="muted" style="margin-bottom:0">${t('Это офлайн-аккаунт: Mojang не даёт ему скин, поэтому в игре будет стандартный Стив или Алекс. Скины можно собирать здесь и надеть, когда войдёте через Microsoft.')}</p>`
      return
    }
    if (!cur) { box.innerHTML = `<h2>${esc(acc.name)}</h2><div class="spinner"></div>`; return }
    box.innerHTML = `<div class="row" style="gap:14px"><canvas class="skin-flat big" id="sk-cur"></canvas><div class="grow"><h2 style="margin:0 0 4px">${esc(cur.name)}</h2>
      <div class="muted">${t('Скин сейчас на аккаунте')} · ${cur.variant === 'slim' ? t('тонкие руки') : t('обычные руки')}</div>
      <div class="row" style="gap:6px;margin-top:10px"><button class="btn sm" id="sk-show-cur">${icon('eye')}${t('Показать')}</button><button class="btn sm" id="sk-save-cur">${icon('download')}${t('Сохранить в библиотеку')}</button></div></div></div>
      ${cur.capes.length ? `<h4 style="margin:16px 0 8px">${t('Плащ')}</h4><div class="row wrap" style="gap:6px"><button class="btn sm ${cur.capes.some(c => c.active) ? '' : 'primary'}" data-cape="">${t('Без плаща')}</button>${cur.capes.map(c => `<button class="btn sm ${c.active ? 'primary' : ''}" data-cape="${esc(c.id)}">${esc(c.alias)}</button>`).join('')}</div>` : ''}`
    if (cur.data) flatSkin(cur.data, cur.variant === 'slim', box.querySelector('#sk-cur'))
    box.querySelector('#sk-show-cur').onclick = () => preview(cur.data, cur.variant, cur.name)
    box.querySelector('#sk-save-cur').onclick = async () => { lib = await call('skins:save', cur.data, { name: cur.name, variant: cur.variant }).catch(errToast) || lib; drawLib() }
  }

  function drawLib() {
    const grid = el.querySelector('#sk-grid')
    grid.innerHTML = lib.length ? lib.map(s => `<div class="skin-card" data-sel="${s.id}">
        <canvas class="skin-flat" data-flat="${s.id}"></canvas>
        <div class="nm" title="${esc(s.name)}">${esc(s.name)}</div>
        <div class="skin-card-act">
          ${cur && !cur.offline ? `<button class="btn sm primary" data-apply="${s.id}">${t('Надеть')}</button>` : ''}
          <button class="btn sm icon" data-variant="${s.id}" data-tip="${s.variant === 'slim' ? t('Тонкие руки (Алекс)') : t('Обычные руки (Стив)')}">${s.variant === 'slim' ? 'S' : 'C'}</button>
          <button class="btn sm icon" data-rename="${s.id}" data-tip="${t('Переименовать')}">${icon('edit')}</button>
          <button class="btn sm icon" data-del="${s.id}" data-tip="${t('Удалить')}">${icon('trash')}</button>
        </div></div>`).join('')
      : `<div class="empty" style="grid-column:1/-1;padding:20px"><div class="big">${icon('shirt')}</div>${t('Здесь будут ваши скины')}</div>`
    for (const s of lib) flatSkin(s.data, s.variant === 'slim', grid.querySelector(`[data-flat="${s.id}"]`))
  }
  const byId = id => lib.find(s => s.id === id)

  on(el, '[data-sel]', 'click', (_, c) => { const s = byId(c.dataset.sel); if (s) preview(s.data, s.variant, s.name) })
  on(el, '[data-apply]', 'click', async (e, b) => {
    e.stopPropagation()
    b.disabled = true; b.innerHTML = '<span class="spin"></span>'
    try { cur = await call('skins:apply', b.dataset.apply); drawAcc(); drawLib(); preview(cur.data, cur.variant, cur.name); toast(t('Скин надет'), t('В игре он появится после перезахода'), 'success', 'shirt'); confetti(15) }
    catch (er) { errToast(er); b.disabled = false; b.textContent = t('Надеть') }
  })
  on(el, '[data-variant]', 'click', async (e, b) => {
    e.stopPropagation()
    const s = byId(b.dataset.variant)
    lib = await call('skins:update', s.id, { variant: s.variant === 'slim' ? 'classic' : 'slim' })
    drawLib(); const n = byId(s.id); preview(n.data, n.variant, n.name)
  })
  on(el, '[data-rename]', 'click', async (e, b) => {
    e.stopPropagation()
    const s = byId(b.dataset.rename)
    const name = await promptDialog(t('Название скина'), { value: s.name, okText: t('Сохранить') })
    if (name) { lib = await call('skins:update', s.id, { name }); drawLib() }
  })
  on(el, '[data-del]', 'click', async (e, b) => {
    e.stopPropagation()
    const s = byId(b.dataset.del)
    if (await confirmDialog(t('Удалить скин?'), t('«{name}» будет удалён из библиотеки.', { name: s.name }), { okText: t('Удалить'), danger: true })) { lib = await call('skins:remove', s.id); drawLib() }
  })
  on(el, '[data-cape]', 'click', async (_, b) => {
    try { cur = await call('skins:cape', b.dataset.cape || null); cape = cur.capes.find(c => c.active)?.data || ''; drawAcc(); preview(cur.data, cur.variant, cur.name) } catch (er) { errToast(er) }
  })
  el.querySelector('#sk-add').onclick = async () => { lib = await call('skins:pick').catch(errToast) || lib; drawLib() }
  el.querySelector('#sk-nick').onclick = async () => {
    const nick = await promptDialog(t('Скин игрока'), { label: t('Ник в Minecraft'), placeholder: 'Notch', okText: t('Найти') })
    if (!nick) return
    try {
      const r = await call('skins:byName', nick)
      preview(r.data, r.variant, r.name)
      lib = await call('skins:save', r.data, { name: r.name, variant: r.variant }); drawLib()
      toast(t('Скин добавлен'), r.name, 'success', 'shirt')
    } catch (er) { errToast(er) }
  }
  // перетаскивание PNG прямо на страницу
  el.addEventListener('drop', async e => {
    const files = [...e.dataTransfer.files].map(f => window.axo.pathForFile(f)).filter(f => /\.png$/i.test(f))
    if (!files.length) return
    e.preventDefault(); e.stopPropagation()
    for (const f of files) { try { lib = await call('skins:addFile', f, {}) } catch (er) { errToast(er) } }
    drawLib()
  }, true)

  lib = await call('skins:list').catch(() => [])
  drawLib(); drawAcc()
  if (lib[0]) preview(lib[0].data, lib[0].variant, lib[0].name)
  if (acc) {
    try { cur = await call('skins:current') } catch (e) { cur = null; errToast(e, t('Не удалось загрузить скин аккаунта')) }
    if (cur && !cur.offline) { cape = cur.capes.find(c => c.active)?.data || ''; if (cur.data) preview(cur.data, cur.variant, cur.name) }
    drawAcc(); drawLib()
  }
  if (!viewer) el.querySelector('#sk-info').textContent = t('3D-превью недоступно')
  else if (!lib.length && !cur?.data) el.querySelector('#sk-info').innerHTML = `<span class="dim">${t('Добавьте скин файлом или найдите по нику — он появится здесь в 3D')}</span>`

  return () => { window.removeEventListener('resize', resize); viewer?.dispose() }
})
