// «Поделиться сборкой»: код вида AXO1-… (сжатый список версий модов) и ссылка на сайт.
// Сервер не нужен: всё содержимое — в самом коде, а в ссылке он стоит после «#» и не уходит на сервер.
const zlib = require('zlib')
const { t: tr } = require('./i18n')
const instances = require('./instances')
const modrinth = require('./modrinth')
const curseforge = require('./curseforge')

const SITE = 'https://keysliong.github.io/axolaunch/i/'
const PREFIX = 'AXO1-'
const LOADER_SHORT = { vanilla: 'v', fabric: 'f', quilt: 'q', forge: 'F', neoforge: 'n' }
const SHORT_LOADER = Object.fromEntries(Object.entries(LOADER_SHORT).map(([k, v]) => [v, k]))
const TYPE_SHORT = { mod: 'm', resourcepack: 'r', shader: 's' }

const b64url = buf => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const unb64url = s => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')

async function create(instId) {
  try { await modrinth.identifyContent(instId) } catch {} // привязываем к Modrinth то, что добавлено файлами
  const inst = instances.get(instId)
  const data = { n: inst.name, v: inst.mcVersion, l: LOADER_SHORT[inst.loader] || 'v', lv: inst.loaderVersion || '', m: [], c: [] }
  let skipped = 0, total = 0
  for (const type of Object.keys(TYPE_SHORT)) {
    for (const item of await instances.listContent(instId, type)) {
      if (!item.enabled || item.isDir) { if (item.isDir) skipped++; continue }
      total++
      if (item.versionId?.startsWith('cf:')) data.c.push(`${TYPE_SHORT[type]}${item.projectId.slice(3)}:${item.versionId.slice(3)}`)
      else if (item.versionId) data.m.push(item.versionId)
      else skipped++
    }
  }
  if (!data.c.length) delete data.c
  const code = PREFIX + b64url(zlib.deflateRawSync(Buffer.from(JSON.stringify(data)), { level: 9 }))
  return { code, link: SITE + '#' + code, total, skipped }
}

function decode(code) {
  code = String(code || '').trim().replace(/^axolaunch:\/\/(?:i\/)?/i, '').replace(/^.*#/, '')
  if (!code.startsWith(PREFIX)) throw new Error(tr('Это не код сборки Axolaunch'))
  let data
  try { data = JSON.parse(zlib.inflateRawSync(unb64url(code.slice(PREFIX.length))).toString()) } catch { throw new Error(tr('Код повреждён — скопируйте его целиком')) }
  if (!data.v) throw new Error(tr('Код повреждён — скопируйте его целиком'))
  return { name: data.n || tr('Сборка'), mcVersion: data.v, loader: SHORT_LOADER[data.l] || 'vanilla', loaderVersion: data.lv || '', modrinth: data.m || [], curseforge: data.c || [] }
}

/** Создаёт сборку по коду и ставит все моды */
async function importCode(code, t) {
  const d = decode(code)
  const inst = instances.create({ name: d.name, mcVersion: d.mcVersion, loader: d.loader, loaderVersion: d.loaderVersion })
  const total = d.modrinth.length + d.curseforge.length
  let done = 0
  const failed = []
  const step = name => t?.update(total ? done / total : 1, tr('Моды: {n} из {total}', { n: done, total }) + (name ? ` · ${name}` : ''))
  // одним запросом узнаём проекты всех версий
  const vers = []
  for (let i = 0; i < d.modrinth.length; i += 100) {
    try { vers.push(...await modrinth.versionsBulk(d.modrinth.slice(i, i + 100))) } catch (e) { console.warn('share versions', e.message) }
  }
  for (const v of vers) {
    step(v.name)
    try { await modrinth.installProject(inst.id, v.project_id, { versionId: v.id, noDeps: true }) } catch (e) { failed.push(v.name || v.id) }
    done++
  }
  done += d.modrinth.length - vers.length
  for (const c of d.curseforge) {
    const m = /^[mrs](\d+):(\d+)$/.exec(c)
    step()
    try { if (m) await curseforge.installProject(inst.id, 'cf:' + m[1], { fileId: Number(m[2]) }) } catch (e) { failed.push('CurseForge ' + (m?.[1] || c)) }
    done++
  }
  return { inst: instances.get(inst.id), failed }
}

module.exports = { create, decode, importCode }
