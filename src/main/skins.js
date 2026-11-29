// Скины: библиотека скинов, смена скина у аккаунта Microsoft, скин по нику
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { t: tr } = require('./i18n')
const { P, readJson, writeJson } = require('./store')
const accounts = require('./accounts')

const DIR = path.join(P.root, 'skins')
const LIB = path.join(DIR, 'skins.json')
const MC = 'https://api.minecraftservices.com/minecraft/profile'

const lib = () => readJson(LIB, [])
const toData = buf => 'data:image/png;base64,' + buf.toString('base64')

async function fetchBuf(url) {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return Buffer.from(await r.arrayBuffer())
}

function checkPng(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error(tr('Скин должен быть картинкой PNG'))
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20)
  if (!(w === 64 && (h === 64 || h === 32))) throw new Error(tr('Скин должен быть размером 64×64 или 64×32 пикселя (сейчас {w}×{h})', { w, h }))
}

// slim-модель угадываем по прозрачности пикселя руки (у «тонких» рук 4-й столбец пустой) — не трогаем, пользователь выберет сам
function list() {
  return lib().filter(s => fs.existsSync(path.join(DIR, s.file))).map(s => ({ ...s, data: toData(fs.readFileSync(path.join(DIR, s.file))) }))
}

function addBuffer(buf, { name, variant = 'classic' } = {}) {
  checkPng(buf)
  fs.mkdirSync(DIR, { recursive: true })
  const id = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 12)
  const file = id + '.png'
  fs.writeFileSync(path.join(DIR, file), buf)
  const all = lib().filter(s => s.id !== id)
  all.unshift({ id, file, name: String(name || tr('Скин')).slice(0, 40), variant: variant === 'slim' ? 'slim' : 'classic', added: Date.now() })
  writeJson(LIB, all)
  return list()
}
const addFile = (file, opts) => addBuffer(fs.readFileSync(file), { name: path.basename(file, path.extname(file)), ...opts })

function remove(id) {
  const all = lib()
  const s = all.find(x => x.id === id)
  if (s) fs.rmSync(path.join(DIR, s.file), { force: true })
  writeJson(LIB, all.filter(x => x.id !== id))
  return list()
}
function update(id, patch) {
  writeJson(LIB, lib().map(s => s.id === id ? { ...s, ...(patch.name != null ? { name: String(patch.name).slice(0, 40) } : {}), ...(patch.variant ? { variant: patch.variant === 'slim' ? 'slim' : 'classic' } : {}) } : s))
  return list()
}

/** Скин любого игрока по нику (через открытое API Mojang) */
async function byName(nick) {
  nick = String(nick || '').trim()
  if (!/^[A-Za-z0-9_]{2,16}$/.test(nick)) throw new Error(tr('Введите ник игрока'))
  const u = await fetch('https://api.mojang.com/users/profiles/minecraft/' + nick)
  if (u.status === 204 || u.status === 404) throw new Error(tr('Игрок «{name}» не найден', { name: nick }))
  const { id, name } = await u.json()
  const prof = await (await fetch(`https://sessionserver.mojang.com/session/minecraft/profile/${id}`)).json()
  const tex = JSON.parse(Buffer.from(prof.properties.find(p => p.name === 'textures').value, 'base64').toString())
  const skin = tex.textures?.SKIN
  if (!skin?.url) throw new Error(tr('У игрока стандартный скин'))
  return { name, variant: skin.metadata?.model === 'slim' ? 'slim' : 'classic', data: toData(await fetchBuf(skin.url.replace(/^http:/, 'https:'))) }
}
const saveFromData = (dataUrl, opts) => addBuffer(Buffer.from(String(dataUrl).split(',')[1] || '', 'base64'), opts)

// ---------- аккаунт Microsoft ----------
async function token() {
  const acc = await accounts.getForLaunch()
  if (!acc) throw new Error(tr('Сначала добавьте аккаунт'))
  if (acc.userType !== 'msa') throw Object.assign(new Error(tr('Скин можно поменять только у лицензионного аккаунта Microsoft')), { offline: true })
  return acc.accessToken
}

/** Текущий скин и плащи активного аккаунта */
async function current() {
  let tk
  try { tk = await token() } catch (e) { if (e.offline) return { offline: true }; throw e }
  const r = await fetch(MC, { headers: { Authorization: 'Bearer ' + tk } })
  if (!r.ok) throw new Error(tr('Не удалось получить профиль Minecraft'))
  const p = await r.json()
  const s = p.skins?.find(x => x.state === 'ACTIVE')
  return {
    name: p.name, variant: s?.variant === 'SLIM' ? 'slim' : 'classic',
    data: s?.url ? toData(await fetchBuf(s.url.replace(/^http:/, 'https:'))) : '',
    capes: await Promise.all((p.capes || []).map(async c => ({ id: c.id, alias: c.alias, active: c.state === 'ACTIVE', data: await fetchBuf(c.url.replace(/^http:/, 'https:')).then(toData).catch(() => '') }))),
  }
}

/** Поставить скин из библиотеки на аккаунт */
async function apply(id) {
  const s = lib().find(x => x.id === id)
  if (!s) throw new Error(tr('Скин не найден'))
  const tk = await token()
  const form = new FormData()
  form.append('variant', s.variant)
  form.append('file', new Blob([fs.readFileSync(path.join(DIR, s.file))], { type: 'image/png' }), 'skin.png')
  const r = await fetch(MC + '/skins', { method: 'POST', headers: { Authorization: 'Bearer ' + tk }, body: form })
  if (r.status === 429) throw new Error(tr('Слишком часто — подождите минуту и попробуйте снова'))
  if (!r.ok) throw new Error(tr('Mojang не принял скин ({status})', { status: r.status }))
  return current()
}

async function setCape(capeId) {
  const tk = await token()
  const r = capeId
    ? await fetch(MC + '/capes/active', { method: 'PUT', headers: { Authorization: 'Bearer ' + tk, 'Content-Type': 'application/json' }, body: JSON.stringify({ capeId }) })
    : await fetch(MC + '/capes/active', { method: 'DELETE', headers: { Authorization: 'Bearer ' + tk } })
  if (!r.ok) throw new Error(tr('Не удалось сменить плащ ({status})', { status: r.status }))
  return current()
}

module.exports = { list, addFile, saveFromData, remove, update, byName, current, apply, setCape }
