// Друзья: поиск по нику, заявки, статус, совместная игра и передача сборок.
// Своего сервера нет: лаунчеры находят друг друга через публичную DHT (hyperdht — та же сеть, что у Holesail/Keet)
// и соединяются напрямую с шифрованием Noise. Если прямое соединение невозможно, DHT пробивает NAT.
// Игра по сети: хост открывает мир для сети (Esc → «Открыть для сети»), лаунчер видит порт в логе
// и пускает к нему только друзей; у друга лаунчер поднимает локальный порт 127.0.0.1:N и запускает игру сразу на сервер.
const { EventEmitter } = require('events')
const crypto = require('crypto')
const net = require('net')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { P, readJson, writeJson, getSettings } = require('./store')
const { t: tr } = require('./i18n')

const bus = new EventEmitter()
const FILE = () => path.join(P.root, 'friends.json')
const VERSION = 1
const MAX_LINE = 256 * 1024

let DHT = null, node = null, server = null, keyPair = null, started = false, announceTimer = null, retryTimer = null
let myName = ''
const conns = new Map() // ключ друга (hex) → { send, close, stream }
const presence = new Map() // ключ → { status, inst, hosting, name }
const lastTry = new Map()
let me = { status: 'online', inst: null, hosting: null } // hosting: { port, inst }
const tunnels = new Map() // ключ друга → { server, port }

// ---------- хранение ----------
function load() {
  const d = readJson(FILE(), null) || {}
  d.friends ||= []; d.incoming ||= []; d.outgoing ||= []; d.inbox ||= []; d.offers ||= {}; d.outbox ||= {}
  return d
}
let data = null
const db = () => (data ||= load())
const save = () => writeJson(FILE(), db())

function getKeyPair() {
  const d = db()
  if (!d.key) {
    const kp = DHT.keyPair()
    d.key = { publicKey: kp.publicKey.toString('hex'), secretKey: kp.secretKey.toString('hex') }
    save()
  }
  return { publicKey: Buffer.from(d.key.publicKey, 'hex'), secretKey: Buffer.from(d.key.secretKey, 'hex') }
}
const hex = b => Buffer.isBuffer(b) ? b.toString('hex') : String(b)
const nickTopic = nick => crypto.createHash('sha256').update('axolaunch/nick/' + String(nick).trim().toLowerCase()).digest()
const isFriend = key => db().friends.some(f => f.key === key)
const friendOf = key => db().friends.find(f => f.key === key)

function currentName() {
  try {
    const a = require('./accounts').publicList()
    return (a.accounts.find(x => x.id === a.active) || a.accounts[0])?.name || ''
  } catch { return '' }
}

// ---------- канал: строки JSON поверх зашифрованного потока ----------
function lineReader(stream, onLine, onRaw) {
  let buf = Buffer.alloc(0), raw = false
  const onData = chunk => {
    if (raw) return
    buf = Buffer.concat([buf, chunk])
    let i
    while (!raw && (i = buf.indexOf(10)) !== -1) {
      const line = buf.subarray(0, i).toString('utf8'); buf = buf.subarray(i + 1)
      let msg; try { msg = JSON.parse(line) } catch { continue }
      const r = onLine(msg)
      if (r === 'raw') { raw = true; stream.removeListener('data', onData); onRaw?.(buf); buf = null }
    }
    if (buf && buf.length > MAX_LINE) stream.destroy()
  }
  stream.on('data', onData)
}
const write = (stream, msg) => { try { stream.write(JSON.stringify(msg) + '\n') } catch {} }

function hello(extra) { return { t: 'hello', v: VERSION, name: myName, ...extra } }

/** Новое соединение (входящее или исходящее) для сообщений */
function attach(stream, key, initiator) {
  const prev = conns.get(key)
  const conn = { stream, send: m => write(stream, m), close: () => stream.destroy() }
  conns.set(key, conn)
  if (prev && prev.stream !== stream) setTimeout(() => prev.close(), 2000) // оставляем новое, старое закрываем чуть позже
  stream.on('close', () => {
    if (conns.get(key) === conn) { conns.delete(key); presence.delete(key); emit() }
  })
  stream.on('error', () => {})
  // отдаём накопленное и свой статус
  if (isFriend(key)) conn.send({ t: 'presence', ...publicPresence() })
  const box = db().outbox[key]
  if (box?.length) { for (const m of box) conn.send(m); delete db().outbox[key]; save() }
  emit()
}

function sendTo(key, msg, { queue = false } = {}) {
  const c = conns.get(key)
  if (c) { c.send(msg); return true }
  if (queue) { (db().outbox[key] ||= []).push(msg); save(); connect(key) }
  return false
}

function publicPresence() {
  return { status: me.hosting ? 'hosting' : me.inst ? 'playing' : 'online', inst: me.hosting?.inst || me.inst || null, hosting: !!me.hosting }
}

function notify(kind, payload) { bus.emit('notify', { kind, ...payload }) }

// ---------- входящие сообщения ----------
function handle(key, msg, stream) {
  const d = db()
  const f = friendOf(key)
  if (msg.name && f && f.name !== msg.name && /^[\w]{1,32}$/.test(msg.name)) { f.name = msg.name; save() }
  const name = String(msg.name || f?.name || '?').slice(0, 32)
  switch (msg.t) {
    case 'hello': return
    case 'request': {
      if (f) { sendTo(key, { t: 'accept', name: myName }); return }
      // мы тоже отправили заявку этому нику — сразу дружим
      const out = d.outgoing.find(o => o.nick.toLowerCase() === name.toLowerCase())
      if (out) { addFriend(key, name); sendTo(key, { t: 'accept', name: myName }); return }
      if (d.incoming.length > 50 || d.incoming.some(r => r.key === key)) return
      d.incoming.push({ key, name, at: Date.now() }); save()
      notify('request', { key, name })
      return emit()
    }
    case 'accept': {
      const out = d.outgoing.find(o => o.nick.toLowerCase() === name.toLowerCase() || o.keys?.includes(key))
      if (!out && !f) return // не просили
      addFriend(key, name)
      if (!f) notify('accepted', { key, name })
      return
    }
    case 'decline':
      return
    case 'remove':
      if (f) { d.friends = d.friends.filter(x => x.key !== key); save(); presence.delete(key); emit() }
      return
    case 'presence':
      if (!f) return
      presence.set(key, { status: String(msg.status || 'online'), inst: msg.inst || null, hosting: !!msg.hosting })
      f.lastSeen = Date.now(); save()
      return emit()
    case 'invite':
      if (!f) return
      notify('invite', { key, name, inst: msg.inst || null })
      return
    case 'share': {
      if (!f || !msg.id) return
      if (d.inbox.some(x => x.id === msg.id)) return
      const item = { id: String(msg.id).slice(0, 64), from: key, name, at: Date.now(), inst: { name: String(msg.inst?.name || tr('Сборка')).slice(0, 80), mcVersion: String(msg.inst?.mcVersion || ''), loader: String(msg.inst?.loader || 'vanilla'), mods: Number(msg.inst?.mods) || 0 } }
      d.inbox.push(item); save()
      notify('share', { key, name, item })
      return emit()
    }
    case 'share-cancel':
      d.inbox = d.inbox.filter(x => !(x.id === msg.id && x.from === key)); save(); return emit()
  }
}

function addFriend(key, name) {
  const d = db()
  if (!d.friends.some(x => x.key === key)) d.friends.push({ key, name, added: Date.now(), lastSeen: Date.now() })
  d.incoming = d.incoming.filter(r => r.key !== key)
  d.outgoing = d.outgoing.filter(o => o.nick.toLowerCase() !== name.toLowerCase())
  save()
  sendTo(key, { t: 'presence', ...publicPresence() })
  emit()
}

// ---------- сервер: кто к нам подключается ----------
function onConnection(stream) {
  const key = hex(stream.remotePublicKey)
  stream.on('error', () => {})
  let purpose = null, fileId = null
  lineReader(stream, msg => {
    if (!purpose) {
      if (msg.t !== 'hello') return stream.destroy()
      purpose = msg.p || 'msg'
      if (purpose === 'tunnel' || purpose === 'file') { fileId = msg.id; return 'raw' }
      write(stream, hello())
      attach(stream, key, false)
      return handle(key, msg, stream)
    }
    handle(key, msg, stream)
  }, rest => {
    if (purpose === 'tunnel') serveTunnel(stream, key, rest)
    else if (purpose === 'file') serveFile(stream, key, fileId)
  })
}

// ---------- исходящие соединения ----------
const connecting = new Map()
function connect(key) {
  if (!node || conns.has(key)) return Promise.resolve(conns.get(key))
  if (connecting.has(key)) return connecting.get(key)
  lastTry.set(key, Date.now())
  const p = new Promise(resolve => {
    const stream = node.connect(Buffer.from(key, 'hex'), { keyPair })
    let done = false
    const finish = v => { if (!done) { done = true; connecting.delete(key); resolve(v) } }
    stream.on('error', () => finish(null))
    stream.on('close', () => finish(null))
    stream.on('open', () => {
      write(stream, hello())
      attach(stream, key, true)
      lineReader(stream, msg => handle(key, msg, stream))
      finish(conns.get(key))
    })
    setTimeout(() => { if (!done) { stream.destroy(); finish(null) } }, 25000)
  })
  connecting.set(key, p)
  return p
}

function reconnectAll() {
  const now = Date.now()
  for (const f of db().friends) {
    if (conns.has(f.key) || connecting.has(f.key)) continue
    const wait = Math.min(5 * 60e3, 30e3 + (now - (f.lastSeen || 0)) / 20)
    if (now - (lastTry.get(f.key) || 0) >= wait) connect(f.key)
  }
  // неотвеченные заявки: ищем ник снова раз в пару минут
  for (const o of db().outgoing) if (now - (o.tried || 0) > 120e3) sendRequest(o.nick, true).catch(() => {})
}

async function announce() {
  if (!node || !myName) return
  try { await node.announce(nickTopic(myName), keyPair).finished() } catch (e) { console.warn('friends announce', e.message) }
}

// ---------- запуск ----------
async function start() {
  if (started) return status()
  started = true
  DHT ||= require('hyperdht')
  keyPair = getKeyPair()
  myName = currentName()
  node = new DHT()
  server = node.createServer({ firewall: () => false }, onConnection)
  await server.listen(keyPair)
  announce()
  announceTimer = setInterval(() => { const n = currentName(); if (n !== myName) { myName = n; broadcast({ t: 'hello', name: myName }) } announce() }, 8 * 60e3)
  retryTimer = setInterval(reconnectAll, 15e3)
  for (const f of db().friends) connect(f.key)
  emit()
  return status()
}

async function stop() {
  if (!started) return
  started = false
  clearInterval(announceTimer); clearInterval(retryTimer)
  for (const c of conns.values()) c.close()
  conns.clear(); presence.clear()
  for (const t of tunnels.values()) t.server.close()
  tunnels.clear()
  try { await node?.destroy() } catch {}
  node = null; server = null
  emit()
}

/** Сменился активный аккаунт — объявляемся под новым ником */
function renamed() {
  if (!started) return
  const n = currentName()
  if (n && n !== myName) { myName = n; broadcast({ t: 'hello', name: myName }); announce() }
}

function broadcast(msg) { for (const c of conns.values()) c.send(msg) }

// ---------- заявки ----------
async function lookupNick(nick) {
  const keys = new Set()
  const mine = hex(keyPair.publicKey)
  for await (const r of node.lookup(nickTopic(nick))) for (const p of r.peers) { const k = hex(p.publicKey); if (k !== mine) keys.add(k) }
  return [...keys]
}

async function sendRequest(nick, silent = false) {
  nick = String(nick || '').trim()
  if (!/^[A-Za-z0-9_]{2,32}$/.test(nick)) throw new Error(tr('Ник: латиница, цифры и _'))
  if (!started) await start()
  if (nick.toLowerCase() === myName.toLowerCase()) throw new Error(tr('Это ваш собственный ник'))
  const d = db()
  if (d.friends.some(f => f.name.toLowerCase() === nick.toLowerCase())) throw new Error(tr('«{name}» уже у вас в друзьях', { name: nick }))
  // если он уже прислал нам заявку — просто принимаем
  const inc = d.incoming.find(r => r.name.toLowerCase() === nick.toLowerCase())
  if (inc) { await accept(inc.key); return { accepted: true } }
  let out = d.outgoing.find(o => o.nick.toLowerCase() === nick.toLowerCase())
  if (!out) { out = { nick, at: Date.now(), keys: [] }; d.outgoing.push(out) }
  out.tried = Date.now(); save(); emit()
  const keys = await lookupNick(nick).catch(() => [])
  let sent = 0
  for (const k of keys) {
    const c = await connect(k)
    if (c) { c.send({ t: 'request', name: myName }); sent++; if (!out.keys.includes(k)) out.keys.push(k) }
  }
  save(); emit()
  return { found: keys.length, sent }
}

async function accept(key) {
  const d = db()
  const r = d.incoming.find(x => x.key === key)
  if (!r) return status()
  addFriend(key, r.name)
  const c = conns.get(key) || await connect(key)
  if (c) c.send({ t: 'accept', name: myName })
  else (d.outbox[key] ||= []).push({ t: 'accept', name: myName }), save()
  return status()
}
function decline(key) {
  const d = db()
  d.incoming = d.incoming.filter(x => x.key !== key); save()
  sendTo(key, { t: 'decline', name: myName })
  emit(); return status()
}
function cancelRequest(nick) {
  const d = db()
  d.outgoing = d.outgoing.filter(o => o.nick.toLowerCase() !== String(nick).toLowerCase()); save(); emit(); return status()
}
function remove(key) {
  const d = db()
  sendTo(key, { t: 'remove', name: myName })
  d.friends = d.friends.filter(f => f.key !== key)
  delete d.outbox[key]
  save()
  setTimeout(() => conns.get(key)?.close(), 500)
  presence.delete(key)
  emit(); return status()
}

// ---------- статус игры и хостинг ----------
/** Вызывается из main: что сейчас запущено */
function setPlaying(inst) {
  me.inst = inst ? { id: inst.id, name: inst.name, mcVersion: inst.mcVersion, loader: inst.loader } : null
  if (!inst) setHosting(null)
  else pushPresence()
}
/** Игра открыта для сети на порту port (или закрыта — null) */
function setHosting(port, inst) {
  me.hosting = port ? { port, inst: inst ? { id: inst.id, name: inst.name, mcVersion: inst.mcVersion, loader: inst.loader } : me.inst } : null
  pushPresence()
}
function pushPresence() { if (started) broadcast({ t: 'presence', ...publicPresence() }); emit() }

function invite(key) {
  if (!me.hosting) throw new Error(tr('Сначала откройте мир для сети: Esc → «Открыть для сети»'))
  if (!sendTo(key, { t: 'invite', name: myName, inst: me.hosting.inst })) throw new Error(tr('Друг не в сети'))
  return true
}

// хост: друг просит туннель к нашей игре
function serveTunnel(stream, key, rest) {
  if (!isFriend(key) || !me.hosting) return stream.destroy()
  const sock = net.connect(me.hosting.port, '127.0.0.1')
  sock.on('connect', () => { if (rest?.length) sock.write(rest) })
  stream.pipe(sock).pipe(stream)
  const kill = () => { stream.destroy(); sock.destroy() }
  sock.on('error', kill); stream.on('error', kill); sock.on('close', kill); stream.on('close', kill)
}

/** Друг: локальный порт, который ведёт к игре хоста. Возвращает «127.0.0.1:порт» */
async function openTunnel(key) {
  const p = presence.get(key)
  if (!p?.hosting) throw new Error(tr('Друг сейчас не открыл мир для сети'))
  const old = tunnels.get(key)
  if (old) return `127.0.0.1:${old.port}`
  const srv = net.createServer(sock => {
    sock.pause()
    const stream = node.connect(Buffer.from(key, 'hex'), { keyPair })
    const kill = () => { stream.destroy(); sock.destroy() }
    stream.on('open', () => {
      write(stream, hello({ p: 'tunnel' }))
      sock.pipe(stream).pipe(sock)
      sock.resume()
    })
    stream.on('error', kill); sock.on('error', kill); stream.on('close', kill); sock.on('close', kill)
  })
  await new Promise((res, rej) => srv.listen(0, '127.0.0.1', res).on('error', rej))
  const port = srv.address().port
  tunnels.set(key, { server: srv, port })
  return `127.0.0.1:${port}`
}
function closeTunnels() { for (const t of tunnels.values()) t.server.close(); tunnels.clear() }

// ---------- передача сборки ----------
const SHARE_ITEMS = ['mods', 'config', 'defaultconfigs', 'kubejs', 'resourcepacks', 'shaderpacks', 'scripts', 'options.txt', 'optionsof.txt', 'optionsshaders.txt', 'servers.dat']

async function shareInstance(key, instId) {
  const instances = require('./instances')
  const inst = instances.get(instId)
  if (!isFriend(key)) throw new Error(tr('Это не ваш друг'))
  let mods = 0; try { mods = fs.readdirSync(path.join(instances.dirOf(instId), 'mods')).filter(f => f.endsWith('.jar')).length } catch {}
  const id = crypto.randomBytes(9).toString('hex')
  db().offers[id] = { instId, to: key, at: Date.now() }; save()
  const msg = { t: 'share', id, name: myName, inst: { name: inst.name, mcVersion: inst.mcVersion, loader: inst.loader, mods } }
  const online = sendTo(key, msg, { queue: true })
  return { online }
}

// хост: друг принял сборку и скачивает её
async function serveFile(stream, key, id) {
  const offer = db().offers[id]
  if (!offer || offer.to !== key) { write(stream, { t: 'err', error: 'gone' }); return stream.end() }
  const zippack = require('./zippack')
  const instances = require('./instances')
  const dest = path.join(os.tmpdir(), `axolaunch-share-${id}.zip`)
  try {
    const root = instances.dirOf(offer.instId)
    const include = SHARE_ITEMS.filter(n => fs.existsSync(path.join(root, n)))
    write(stream, { t: 'packing' })
    await zippack.exportZip(offer.instId, { include, dest, format: 'folder' })
    const size = fs.statSync(dest).size
    write(stream, { t: 'file', size })
    const rs = fs.createReadStream(dest)
    rs.pipe(stream)
    rs.on('close', () => fs.rm(dest, { force: true }, () => {}))
    stream.on('close', () => rs.destroy())
  } catch (e) {
    write(stream, { t: 'err', error: e.message }); stream.end()
    fs.rm(dest, { force: true }, () => {})
  }
}

/** Друг: скачать предложенную сборку в zip. ui — задача с прогрессом */
function fetchShare(itemId, ui) {
  const item = db().inbox.find(x => x.id === itemId)
  if (!item) throw new Error(tr('Предложение уже недоступно'))
  const dest = path.join(os.tmpdir(), `axolaunch-recv-${item.id}.zip`)
  return new Promise((resolve, reject) => {
    const stream = node.connect(Buffer.from(item.from, 'hex'), { keyPair })
    let size = 0, got = 0, out = null, finished = false
    const fail = e => { if (finished) return; finished = true; out?.destroy(); stream.destroy(); fs.rm(dest, { force: true }, () => {}); reject(e) }
    const timer = setTimeout(() => { if (!size) fail(new Error(tr('{name} не в сети — попросите его открыть Axolaunch', { name: item.name }))) }, 60e3)
    ui?.signal?.addEventListener('abort', () => fail(Object.assign(new Error(tr('Отменено')), { cancelled: true })))
    stream.on('error', () => fail(new Error(tr('{name} не в сети — попросите его открыть Axolaunch', { name: item.name }))))
    stream.on('open', () => {
      write(stream, hello({ p: 'file', id: item.id }))
      ui?.update(0.01, tr('{name} упаковывает сборку…', { name: item.name }))
    })
    lineReader(stream, msg => {
      if (msg.t === 'packing') return
      if (msg.t === 'err') return fail(new Error(msg.error === 'gone' ? tr('Предложение уже недоступно') : msg.error))
      if (msg.t === 'file') {
        size = Number(msg.size) || 0
        clearTimeout(timer)
        out = fs.createWriteStream(dest)
        return 'raw'
      }
    }, rest => {
      const onChunk = c => {
        got += c.length
        out.write(c)
        ui?.update(got / size * 0.95, tr('Получаю сборку: {a} из {b} МБ', { a: (got / 1048576).toFixed(1), b: (size / 1048576).toFixed(1) }))
        if (got >= size && !finished) { finished = true; stream.destroy(); out.end(() => resolve(dest)) }
      }
      if (rest?.length) onChunk(rest)
      if (!finished) stream.on('data', onChunk)
      stream.on('close', () => { if (!finished) fail(new Error(tr('Передача прервалась'))) })
    })
  })
}
function dismissShare(itemId) {
  const d = db()
  d.inbox = d.inbox.filter(x => x.id !== itemId); save(); emit(); return status()
}

// ---------- состояние для интерфейса ----------
function status() {
  const d = db()
  const s = getSettings()
  return {
    enabled: s.friendsOn === true, running: started, name: myName || currentName(), key: d.key?.publicKey || '',
    friends: d.friends.map(f => ({ key: f.key, name: f.name, lastSeen: f.lastSeen, online: conns.has(f.key), ...(presence.get(f.key) || {}), queued: (d.outbox[f.key] || []).length }))
      .sort((a, b) => (b.online - a.online) || (b.hosting - a.hosting) || a.name.localeCompare(b.name)),
    incoming: d.incoming, outgoing: d.outgoing.map(o => ({ nick: o.nick, at: o.at, found: (o.keys || []).length })),
    inbox: d.inbox, me: publicPresence(),
  }
}
let emitTimer = null
function emit() { clearTimeout(emitTimer); emitTimer = setTimeout(() => bus.emit('state', status()), 80) }

module.exports = { bus, start, stop, status, renamed, sendRequest, accept, decline, cancelRequest, remove, setPlaying, setHosting, invite, openTunnel, closeTunnels, shareInstance, fetchShare, dismissShare }
