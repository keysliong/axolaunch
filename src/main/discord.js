// Discord Rich Presence без зависимостей: локальный IPC Discord через именованный канал \\.\pipe\discord-ipc-N
const net = require('net')
const { t: tr } = require('./i18n')

// Application ID приложения «Axolaunch» на discord.com/developers (публичный, не секрет)
const CLIENT_ID = '1576587604412072136'
const SITE = 'https://keysliong.github.io/axolaunch/'
const REPO = 'https://github.com/keysliong/axolaunch'
const ICON = 'https://keysliong.github.io/axolaunch/icon.png'

let sock = null, ready = false, connecting = false, enabled = false, clientId = CLIENT_ID
let want = null // последняя активность, которую надо показать
let retry = null, buf = Buffer.alloc(0), nonce = 0

function frame(op, data) {
  const json = Buffer.from(JSON.stringify(data))
  const head = Buffer.alloc(8); head.writeInt32LE(op, 0); head.writeInt32LE(json.length, 4)
  return Buffer.concat([head, json])
}

function tryPipe(i) {
  return new Promise((res, rej) => {
    const s = net.createConnection(process.platform === 'win32' ? `\\\\?\\pipe\\discord-ipc-${i}` : `${process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || '/tmp'}/discord-ipc-${i}`)
    s.once('connect', () => res(s)); s.once('error', rej)
  })
}

async function connect() {
  if (connecting || sock || !enabled || !clientId || clientId === '0') return
  connecting = true
  for (let i = 0; i < 10 && !sock; i++) { try { sock = await tryPipe(i) } catch {} }
  connecting = false
  if (!sock) return schedule()
  sock.on('data', d => {
    buf = Buffer.concat([buf, d])
    while (buf.length >= 8) {
      const op = buf.readInt32LE(0), len = buf.readInt32LE(4)
      if (buf.length < 8 + len) break
      let msg = {}; try { msg = JSON.parse(buf.subarray(8, 8 + len).toString()) } catch {}
      buf = buf.subarray(8 + len)
      if (op === 3) sock.write(frame(4, msg)) // ping → pong
      else if (op === 2) drop()
      else if (msg.evt === 'READY') { ready = true; push() }
      else if (msg.evt === 'ERROR') console.warn('discord rpc:', msg.data?.code, msg.data?.message)
    }
  })
  sock.on('error', () => drop())
  sock.on('close', () => drop())
  sock.write(frame(0, { v: 1, client_id: clientId }))
}
function drop() {
  try { sock?.destroy() } catch {}
  sock = null; ready = false; buf = Buffer.alloc(0)
  schedule()
}
function schedule() { // Discord может быть закрыт — пробуем подключиться позже
  clearTimeout(retry)
  if (enabled) retry = setTimeout(connect, 20000)
}

function push() {
  if (!ready || !sock) return
  sock.write(frame(1, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity: want }, nonce: String(++nonce) }))
}

const LOADER = { vanilla: 'Vanilla', fabric: 'Fabric', quilt: 'Quilt', forge: 'Forge', neoforge: 'NeoForge' }
const buttons = () => [{ label: tr('Скачать Axolaunch'), url: SITE }, { label: 'GitHub', url: REPO }]

/** Обновить статус. inst = сборка, в которую играют (или null — просто в лаунчере) */
function setStatus(inst, { start, mods } = {}) {
  want = inst ? {
    type: 0,
    details: tr('Играет в «{name}»', { name: inst.name }).slice(0, 128),
    state: [`${LOADER[inst.loader] || inst.loader} ${inst.mcVersion}`, mods ? tr('{n} модов', { n: mods }) : ''].filter(Boolean).join(' · '),
    timestamps: { start: start || Date.now() },
    assets: { large_image: ICON, large_text: 'Axolaunch' },
    buttons: buttons(),
  } : {
    type: 0,
    details: tr('Выбирает сборку'),
    assets: { large_image: ICON, large_text: 'Axolaunch' },
    buttons: buttons(),
  }
  if (ready) push(); else connect()
}

function configure({ on, id } = {}) {
  enabled = !!on
  if (id) clientId = id
  if (!enabled) { clearTimeout(retry); if (ready) { want = null; push() } try { sock?.destroy() } catch {} sock = null; ready = false; return }
  connect()
}

const status = () => ({ enabled, connected: ready, configured: !!clientId && clientId !== '0' })

module.exports = { setStatus, configure, status }
