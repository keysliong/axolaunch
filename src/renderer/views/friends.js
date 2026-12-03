// Друзья: заявки по нику, статусы, совместная игра без Hamachi и передача сборок
import { $, call, esc, icon, on, toast, errToast, modal, confirmDialog, contextMenu, instIcon, fmtAgo, LOADERS, t } from '../ui.js'
import { state, registerView, navigate, refreshInstances, chrome, activeAccount } from '../core.js'

export const friendsState = { s: null }
let redraw = null

const avatar = name => `https://mc-heads.net/avatar/${encodeURIComponent(name)}/40`
const instLine = i => i ? `${esc(i.name)} · ${esc(LOADERS[i.loader] || i.loader)} ${esc(i.mcVersion)}` : ''

export const pendingCount = () => {
  const s = friendsState.s
  return s ? s.incoming.length + s.inbox.length : 0
}

function statusText(f) {
  if (!f.online) return f.lastSeen ? t('Не в сети · был(а) {ago}', { ago: fmtAgo(f.lastSeen) }) : t('Не в сети')
  if (f.hosting) return t('Открыл мир: {inst}', { inst: f.inst?.name || '' })
  if (f.status === 'playing') return t('Играет в {inst}', { inst: f.inst?.name || '' })
  return t('В сети')
}

registerView('friends', async el => {
  try { friendsState.s = await call('friends:status') } catch (e) { errToast(e) }
  const draw = () => {
    const s = friendsState.s
    if (!s?.enabled) {
      el.innerHTML = `
        <h1>${t('Друзья')}</h1>
        <div class="fr-intro card">
          <div class="fr-intro-ic">${icon('users')}</div>
          <h2>${t('Играйте с друзьями прямо из лаунчера')}</h2>
          <ul>
            <li>${icon('check')}${t('Добавляйте друзей по нику и видите, кто во что играет')}</li>
            <li>${icon('check')}${t('Заходите в мир друга в один клик — без Hamachi, Radmin VPN и проброса портов')}</li>
            <li>${icon('check')}${t('Отправляйте сборку другу: моды, настройки и ресурспаки придут целиком')}</li>
          </ul>
          <p class="muted">${t('Лаунчеры соединяются напрямую, данные шифруются. Ваш ник станет виден в сети Axolaunch, чтобы друзья могли вас найти. Выключить можно в любой момент.')}</p>
          <button class="btn primary" id="fr-on">${icon('power')}${t('Включить друзей')}</button>
        </div>`
      el.querySelector('#fr-on').onclick = async e => {
        e.target.disabled = true
        try { friendsState.s = await call('friends:enable', true); draw(); chrome() } catch (err) { errToast(err); e.target.disabled = false }
      }
      return
    }
    const online = s.friends.filter(f => f.online).length
    const me = s.me || {}
    el.innerHTML = `
      <div class="row between wrap" style="margin-bottom:16px">
        <h1 style="margin:0">${t('Друзья')} <span class="dim" style="font-size:16px">${online}/${s.friends.length} ${t('в сети')}</span></h1>
        <button class="btn sm ghost" id="fr-menu">${icon('more')}</button>
      </div>
      <div class="fr-me card">
        <img src="${avatar(s.name || 'Steve')}">
        <div class="grow">
          <b>${esc(s.name || t('Нет аккаунта'))}</b>
          <div class="dim">${me.hosting ? `<span class="fr-dot host"></span>${t('Мир открыт для друзей: {inst}', { inst: esc(me.inst?.name || '') })}` : me.status === 'playing' ? `<span class="fr-dot on"></span>${t('Играет в {inst}', { inst: esc(me.inst?.name || '') })} · ${t('откройте мир для сети, чтобы друзья могли зайти')}` : `<span class="fr-dot on"></span>${t('В сети')} · ${t('друзья ищут вас по этому нику')}`}</div>
        </div>
        <form class="row fr-add" id="fr-add">
          <input class="input" id="fr-nick" placeholder="${t('Ник друга')}" spellcheck="false" maxlength="32" autocomplete="off">
          <button class="btn primary" type="submit">${icon('plus')}${t('Добавить')}</button>
        </form>
      </div>
      ${!me.hosting ? `<div class="fr-tip">${icon('bulb')}<span>${t('Как позвать друга в свой мир: запустите игру, нажмите Esc → «Открыть для сети» → «Открыть мир». Лаунчер сам пустит туда ваших друзей — у них появится кнопка «Зайти».')}</span></div>` : ''}
      ${activeAccount()?.type !== 'msa' ? `<div class="fr-tip">${icon('alert')}<span>${t('Без лицензии: обычный мир «для сети» пускает только лицензионные аккаунты. Хосту нужен мод, который выключает проверку (Online Mode) в меню «Открыть для сети»:')}
        <a href="#" data-proj="custom-lan">Custom LAN</a> (Fabric, Quilt) ${t('или')} <a href="#" data-proj="lan-server-properties">LAN Server Properties</a> (Forge, NeoForge).</span></div>` : ''}

      ${s.incoming.length ? `<h3 class="fr-h">${t('Заявки в друзья')}</h3>${s.incoming.map(r => `
        <div class="fr-item accent"><img src="${avatar(r.name)}"><div class="grow"><b>${esc(r.name)}</b><div class="dim">${t('хочет добавить вас в друзья')} · ${fmtAgo(r.at)}</div></div>
          <button class="btn sm primary" data-accept="${esc(r.key)}">${icon('check')}${t('Принять')}</button><button class="btn sm" data-decline="${esc(r.key)}">${t('Отклонить')}</button></div>`).join('')}` : ''}

      ${s.inbox.length ? `<h3 class="fr-h">${t('Сборки от друзей')}</h3>${s.inbox.map(x => `
        <div class="fr-item accent">${instIcon({ id: x.inst.name, name: x.inst.name })}<div class="grow"><b>${esc(x.inst.name)}</b><div class="dim">${t('{name} хочет поделиться сборкой', { name: esc(x.name) })} · ${esc(LOADERS[x.inst.loader] || x.inst.loader)} ${esc(x.inst.mcVersion)}${x.inst.mods ? ' · ' + t('{n} модов', { n: x.inst.mods }) : ''}</div></div>
          <button class="btn sm primary" data-recv="${esc(x.id)}">${icon('download')}${t('Принять')}</button><button class="btn sm" data-dismiss="${esc(x.id)}">${t('Отклонить')}</button></div>`).join('')}` : ''}

      ${s.outgoing.length ? `<h3 class="fr-h">${t('Отправленные заявки')}</h3>${s.outgoing.map(o => `
        <div class="fr-item"><img src="${avatar(o.nick)}"><div class="grow"><b>${esc(o.nick)}</b><div class="dim">${o.found ? t('Заявка доставлена, ждём ответа') : t('Игрок пока не найден — заявка уйдёт, когда он откроет Axolaunch')}</div></div>
          <button class="btn sm ghost" data-cancel="${esc(o.nick)}">${t('Отменить')}</button></div>`).join('')}` : ''}

      <h3 class="fr-h">${t('Друзья')}</h3>
      ${s.friends.length ? s.friends.map(f => `
        <div class="fr-item ${f.online ? '' : 'off'}" data-key="${esc(f.key)}">
          <div class="fr-av"><img src="${avatar(f.name)}"><span class="fr-dot ${f.hosting ? 'host' : f.online ? 'on' : ''}"></span></div>
          <div class="grow"><b>${esc(f.name)}</b><div class="dim">${esc(statusText(f))}${f.hosting && f.inst ? ` · ${esc(LOADERS[f.inst.loader] || f.inst.loader)} ${esc(f.inst.mcVersion)}` : ''}</div></div>
          ${f.hosting ? `<button class="btn sm primary" data-join="${esc(f.key)}">${icon('play')}${t('Зайти')}</button>` : ''}
          ${me.hosting && f.online ? `<button class="btn sm" data-invite="${esc(f.key)}">${icon('gamepad')}${t('Позвать')}</button>` : ''}
          <button class="btn sm" data-share="${esc(f.key)}" data-tip="${t('Отправить сборку')}">${icon('share')}${t('Сборка')}</button>
          <button class="btn sm icon ghost" data-more="${esc(f.key)}">${icon('more')}</button>
        </div>`).join('')
      : `<div class="empty" style="padding:28px"><div class="big">${icon('users')}</div><p class="muted">${t('Пока никого. Впишите ник друга выше — у него тоже должен быть Axolaunch с включёнными друзьями.')}</p></div>`}
    `
    const form = el.querySelector('#fr-add')
    form.onsubmit = async e => {
      e.preventDefault()
      const inp = el.querySelector('#fr-nick'), btn = form.querySelector('button')
      const nick = inp.value.trim(); if (!nick) return inp.focus()
      btn.disabled = true; btn.innerHTML = `<span class="spin"></span>${t('Ищу…')}`
      try {
        const r = await call('friends:add', nick)
        if (r.accepted) toast(t('Теперь вы друзья'), nick, 'success', 'users')
        else if (r.sent) toast(t('Заявка отправлена'), t('{name} увидит её в лаунчере', { name: nick }), 'success', 'users')
        else toast(t('Заявка сохранена'), t('{name} сейчас не в сети — отправим, когда он появится', { name: nick }), 'info', 'users')
        inp.value = ''
      } catch (err) { errToast(err) }
      btn.disabled = false; btn.innerHTML = `${icon('plus')}${t('Добавить')}`
    }
    el.querySelector('#fr-menu').onclick = e => {
      const r = e.currentTarget.getBoundingClientRect()
      contextMenu(r.left, r.bottom + 4, [
        { icon: 'power', label: t('Выключить друзей'), danger: true, action: async () => { friendsState.s = await call('friends:enable', false); draw(); chrome() } },
      ])
    }
  }
  redraw = draw
  draw()

  const act = (fn, b) => async (...a) => { if (b) b.disabled = true; try { friendsState.s = await fn(...a) || friendsState.s; draw() } catch (e) { errToast(e) } if (b) b.disabled = false }
  on(el, '[data-accept]', 'click', (_, b) => act(() => call('friends:accept', b.dataset.accept), b)())
  on(el, '[data-decline]', 'click', (_, b) => act(() => call('friends:decline', b.dataset.decline), b)())
  on(el, '[data-cancel]', 'click', (_, b) => act(() => call('friends:cancel', b.dataset.cancel), b)())
  on(el, '[data-dismiss]', 'click', (_, b) => act(() => call('friends:dismiss', b.dataset.dismiss), b)())
  on(el, '[data-recv]', 'click', async (_, b) => {
    const x = friendsState.s.inbox.find(i => i.id === b.dataset.recv)
    b.disabled = true; b.innerHTML = `<span class="spin"></span>${t('Получаю…')}`
    try {
      const r = await call('friends:receive', b.dataset.recv)
      await refreshInstances()
      toast(t('Сборка получена'), r.inst.name, 'success', 'box')
      navigate('instance', { id: r.inst.id })
    } catch (e) { errToast(e, t('Не удалось получить сборку от {name}', { name: x?.name || '' })); b.disabled = false; b.innerHTML = `${icon('download')}${t('Принять')}` }
  })
  on(el, '[data-invite]', 'click', async (_, b) => {
    try { await call('friends:invite', b.dataset.invite); toast(t('Приглашение отправлено'), '', 'success', 'gamepad') } catch (e) { errToast(e) }
  })
  on(el, '[data-share]', 'click', (_, b) => shareToFriend(b.dataset.share))
  on(el, '[data-proj]', 'click', (e, a) => { e.preventDefault(); navigate('project', { id: a.dataset.proj }) })
  on(el, '[data-join]', 'click', (_, b) => joinFriend(b.dataset.join))
  on(el, '[data-more]', 'click', (e, b) => {
    const f = friendsState.s.friends.find(x => x.key === b.dataset.more)
    const r = b.getBoundingClientRect()
    contextMenu(r.left - 150, r.bottom + 4, [
      { icon: 'share', label: t('Отправить сборку'), action: () => shareToFriend(f.key) },
      '-',
      { icon: 'trash', label: t('Удалить из друзей'), danger: true, action: async () => {
        if (await confirmDialog(t('Удалить из друзей?'), t('{name} пропадёт из списка, и вы больше не сможете заходить друг к другу, пока снова не добавитесь.', { name: f.name }), { okText: t('Удалить'), danger: true })) act(() => call('friends:remove', f.key))()
      } },
    ])
  })
  return () => { redraw = null }
})

/** Выбор сборки, которую отправить другу */
export function shareToFriend(key, instId) {
  const f = friendsState.s?.friends.find(x => x.key === key)
  const send = async id => {
    try {
      const r = await call('friends:share', key, id)
      const inst = state.instances.find(i => i.id === id)
      toast(t('Сборка предложена'), r.online ? t('{name} получит уведомление о «{inst}»', { name: f?.name || '', inst: inst?.name || '' }) : t('{name} не в сети — предложение придёт, когда он зайдёт. Держите Axolaunch открытым, чтобы он смог скачать сборку.', { name: f?.name || '' }), 'success', 'share')
    } catch (e) { errToast(e) }
  }
  if (instId) return send(instId)
  const { el, close } = modal({
    title: t('Отправить сборку {name}', { name: f?.name || '' }),
    body: `<p class="muted" style="margin-top:0">${t('Друг получит уведомление и сможет принять сборку: моды, конфиги, ресурспаки и шейдеры придут целиком, миры — нет. Пока он скачивает, держите Axolaunch открытым.')}</p>
      <div class="fr-pick">${state.instances.map(i => `<button class="il-item" data-pick="${esc(i.id)}">${instIcon(i)}<div class="grow" style="text-align:left"><b>${esc(i.name)}</b><div class="dim">${esc(LOADERS[i.loader] || i.loader)} ${esc(i.mcVersion)}</div></div>${icon('share')}</button>`).join('') || `<p class="muted">${t('У вас пока нет сборок')}</p>`}</div>`,
  })
  on(el, '[data-pick]', 'click', (_, b) => { close(); send(b.dataset.pick) })
}

/** Из меню сборки: кому отправить */
export async function pickFriend(instId) {
  try { friendsState.s = await call('friends:status') } catch {}
  const s = friendsState.s
  if (!s?.enabled || !s.friends.length) { toast(t('Сначала добавьте друзей'), t('Вкладка «Друзья» слева'), 'info', 'users'); return navigate('friends') }
  const inst = state.instances.find(i => i.id === instId)
  const { el, close } = modal({
    title: t('Отправить «{name}» другу', { name: inst?.name || '' }),
    body: `<div class="fr-pick">${s.friends.map(f => `<button class="il-item" data-to="${esc(f.key)}"><div class="fr-av"><img src="${avatar(f.name)}"><span class="fr-dot ${f.hosting ? 'host' : f.online ? 'on' : ''}"></span></div><div class="grow" style="text-align:left"><b>${esc(f.name)}</b><div class="dim">${esc(statusText(f))}</div></div>${icon('share')}</button>`).join('')}</div>`,
  })
  on(el, '[data-to]', 'click', (_, b) => { close(); shareToFriend(b.dataset.to, instId) })
}

/** Зайти в мир друга: выбираем свою сборку и запускаем сразу на его сервер */
export function joinFriend(key) {
  const f = friendsState.s?.friends.find(x => x.key === key)
  if (!f?.hosting) return toast(t('Друг закрыл мир'), '', 'error')
  const want = f.inst || {}
  const same = state.instances.filter(i => i.mcVersion === want.mcVersion && (i.loader || 'vanilla') === (want.loader || 'vanilla'))
  const best = same.find(i => i.name === want.name) || same[0]
  const others = state.instances.filter(i => !same.includes(i))
  const row = i => `<button class="il-item ${i === best ? 'sel' : ''}" data-play="${esc(i.id)}">${instIcon(i)}<div class="grow" style="text-align:left"><b>${esc(i.name)}</b><div class="dim">${esc(LOADERS[i.loader] || i.loader)} ${esc(i.mcVersion)}</div></div>${icon('play')}</button>`
  const { el, close } = modal({
    title: t('Зайти к {name}', { name: f.name }),
    body: `<div class="fr-host">${instIcon({ id: want.name || '?', name: want.name || '?' })}<div><b>${esc(want.name || '')}</b><div class="dim">${instLine(want)}</div></div></div>
      ${same.length ? `<p class="muted">${t('Выберите сборку, в которой зайти. Моды должны совпадать с модами друга.')}</p><div class="fr-pick">${same.map(row).join('')}</div>`
        : `<p class="muted">${t('У вас нет сборки {loader} {v}. Попросите {name} отправить вам сборку — кнопка «Сборка» в его списке друзей.', { loader: LOADERS[want.loader] || want.loader || '', v: want.mcVersion || '', name: f.name })}</p>`}
      ${others.length ? `<details class="fr-other"><summary>${t('Другие сборки')}</summary><div class="fr-pick">${others.map(row).join('')}</div></details>` : ''}`,
  })
  on(el, '[data-play]', 'click', async (_, b) => {
    b.disabled = true
    try {
      await call('friends:join', key, b.dataset.play)
      close()
      toast(t('Запускаю игру'), t('Игра сразу подключится к миру {name}', { name: f.name }), 'success', 'gamepad')
    } catch (e) { errToast(e); b.disabled = false }
  })
}

// ---------- события из main ----------
window.axo.on('friends:state', s => {
  const before = pendingCount()
  friendsState.s = s
  if (redraw && state.route.name === 'friends') redraw()
  if (pendingCount() !== before) chrome()
})
window.axo.on('friends:open', () => navigate('friends'))
window.axo.on('friends:notify', d => {
  const map = {
    request: [t('Заявка в друзья'), t('{name} хочет добавить вас в друзья', { name: d.name }), 'users'],
    accepted: [t('Новый друг'), t('{name} принял вашу заявку', { name: d.name }), 'users'],
    share: [t('Сборка от друга'), t('{name} хочет поделиться с вами сборкой «{inst}»', { name: d.name, inst: d.item?.inst?.name || '' }), 'box'],
    invite: [t('Приглашение в игру'), t('{name} зовёт вас играть в «{inst}»', { name: d.name, inst: d.inst?.name || '' }), 'gamepad'],
  }[d.kind]
  if (!map) return
  toast(map[0], map[1], 'info', map[2])
  const el = document.querySelector('#toasts')?.lastElementChild
  if (el) el.onclick = () => { el.remove(); if (d.kind === 'invite') joinFriend(d.key); else navigate('friends') }
})
call('friends:status').then(s => { friendsState.s = s; chrome() }).catch(() => {})
