// Сборки в .zip: импорт (папка игры, CurseForge, Prism/MultiMC, mrpack с другим расширением) и экспорт
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const AdmZip = require('adm-zip')
const { t: tr } = require('./i18n')
const { getJson } = require('./net')
const instances = require('./instances')
const versions = require('./versions')
const curseforge = require('./curseforge')
const modrinth = require('./modrinth')
const { updateStats } = require('./store')

const GAME_DIRS = ['mods', 'config', 'resourcepacks', 'shaderpacks', 'saves', 'kubejs', 'defaultconfigs', 'scripts']
const RELEASE = /^\d+\.\d+(\.\d+)?$/
const MMC_UID = { 'net.fabricmc.fabric-loader': 'fabric', 'org.quiltmc.quilt-loader': 'quilt', 'net.minecraftforge': 'forge', 'net.neoforged': 'neoforge' }
const CF_LOADER = /^(forge|fabric|quilt|neoforge)-(.+)$/i

const json = e => { try { return JSON.parse(e.getData().toString('utf8').replace(/^﻿/, '')) } catch { return null } }
const cmpVer = (a, b) => { const pa = a.split('.').map(Number), pb = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0); return 0 }

// где внутри архива лежит «папка игры»: '', 'Имя/', 'Имя/.minecraft/', 'overrides/' …
function findPrefix(names) {
  const cands = new Map()
  for (const n of names) {
    const m = /^(.*?)(mods|config|resourcepacks|shaderpacks|saves)\//.exec(n)
    if (m && m[1].split('/').length <= 3) cands.set(m[1], (cands.get(m[1]) || 0) + 1)
  }
  return [...cands.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0]?.[0] ?? null
}

// ---------- угадываем загрузчик и версию игры по самим модам ----------
async function guessFromJars(jars) {
  const loaders = {}, declared = {}, named = {}
  const sha = []
  for (const e of jars) {
    const buf = e.getData()
    sha.push(crypto.createHash('sha1').update(buf).digest('hex'))
    // имя файла: «…-1.20.1-…», «mc1.20.1»
    for (const m of e.entryName.split('/').pop().matchAll(/(?<![\d.])(1\.\d{1,2}(?:\.\d{1,2})?)(?![\d])/g)) named[m[1]] = (named[m[1]] || 0) + 1
    let z; try { z = new AdmZip(buf) } catch { continue }
    const txt = n => { const x = z.getEntry(n); return x ? x.getData().toString('utf8') : null }
    const neo = txt('META-INF/neoforge.mods.toml'), forge = txt('META-INF/mods.toml'), fab = txt('fabric.mod.json'), quilt = txt('quilt.mod.json')
    const l = neo ? 'neoforge' : quilt ? 'quilt' : forge ? (/modId\s*=\s*["']neoforge["']/.test(forge) ? 'neoforge' : 'forge') : fab ? 'fabric' : null
    if (l) loaders[l] = (loaders[l] || 0) + 1
    const toml = neo || forge
    if (toml) {
      const r = /modId\s*=\s*["']minecraft["'][\s\S]{0,200}?versionRange\s*=\s*["']\[?([\d.]+)/.exec(toml)
      if (r && RELEASE.test(r[1])) declared[r[1]] = (declared[r[1]] || 0) + 1
    }
    if (fab) {
      try {
        const mc = JSON.parse(fab.replace(/[\u0000-\u001f]+/g, ' ')).depends?.minecraft
        for (const v of [].concat(mc || [])) { const m = /([\d]+\.[\d]+(?:\.[\d]+)?)/.exec(String(v)); if (m) declared[m[1]] = (declared[m[1]] || 0) + 1 }
      } catch {}
    }
  }
  // самое точное — Modrinth по хешам: у каждого мода есть список поддерживаемых версий
  const support = {}
  let known = 0
  for (let i = 0; i < sha.length; i += 500) {
    try {
      const res = await getJson('https://api.modrinth.com/v2/version_files', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hashes: sha.slice(i, i + 500), algorithm: 'sha1' }) })
      for (const v of Object.values(res)) {
        known++
        for (const g of v.game_versions || []) if (RELEASE.test(g)) support[g] = (support[g] || 0) + 1
        for (const l of v.loaders || []) if (['fabric', 'forge', 'neoforge', 'quilt'].includes(l)) loaders[l] = (loaders[l] || 0) + 0.5
      }
    } catch (e) { console.warn('zip guess modrinth', e.message) }
  }
  const score = {}
  for (const [v, n] of Object.entries(support)) score[v] = (score[v] || 0) + n * 3
  for (const [v, n] of Object.entries(declared)) score[v] = (score[v] || 0) + n * 2
  for (const [v, n] of Object.entries(named)) score[v] = (score[v] || 0) + n
  const ranked = Object.entries(score).sort((a, b) => b[1] - a[1] || cmpVer(b[0], a[0])).map(x => x[0])
  const loader = Object.entries(loaders).sort((a, b) => b[1] - a[1])[0]?.[0] || 'vanilla'
  return { mcVersion: ranked[0] || '', candidates: ranked.slice(0, 6), loader, known }
}

/** Что внутри архива. Ничего не распаковывает. */
async function analyze(file, { quick = false } = {}) {
  const zip = new AdmZip(file)
  const entries = zip.getEntries().filter(e => !e.isDirectory)
  const names = entries.map(e => e.entryName.replace(/\\/g, '/'))
  const base = path.basename(file).replace(/\.(zip|mrpack)$/i, '')
  const at = n => entries.find(e => e.entryName.replace(/\\/g, '/') === n)
  const out = { file, name: base, kind: 'unknown', mcVersion: '', loader: 'vanilla', loaderVersion: '', prefix: '', guessed: false, candidates: [], counts: {} }

  if (at('modrinth.index.json')) { const j = json(at('modrinth.index.json')); return { ...out, kind: 'mrpack', name: j?.name || base, mcVersion: j?.dependencies?.minecraft || '' } }

  const manifest = at('manifest.json') && json(at('manifest.json'))
  if (manifest?.minecraft?.version) {
    const ml = (manifest.minecraft.modLoaders || []).find(m => m.primary) || manifest.minecraft.modLoaders?.[0]
    const m = CF_LOADER.exec(ml?.id || '')
    Object.assign(out, { kind: 'curseforge', name: manifest.name || base, mcVersion: manifest.minecraft.version, loader: m ? m[1].toLowerCase() : 'vanilla', loaderVersion: m ? m[2] : '', prefix: (manifest.overrides || 'overrides') + '/', cfFiles: (manifest.files || []).length, version: manifest.version || '' })
  }

  const mmc = names.find(n => /(^|\/)mmc-pack\.json$/.test(n))
  if (out.kind === 'unknown' && mmc) {
    const root = mmc.slice(0, -'mmc-pack.json'.length)
    const pack = json(at(mmc))
    for (const c of pack?.components || []) {
      if (c.uid === 'net.minecraft') out.mcVersion = c.version || c.cachedVersion || ''
      else if (MMC_UID[c.uid]) { out.loader = MMC_UID[c.uid]; out.loaderVersion = c.version || c.cachedVersion || '' }
    }
    const cfg = at(root + 'instance.cfg')
    const nm = cfg && /^name=(.*)$/m.exec(cfg.getData().toString('utf8'))
    out.kind = 'prism'; out.name = nm ? nm[1].trim() : base
    out.prefix = [root + '.minecraft/', root + 'minecraft/'].find(p => names.some(n => n.startsWith(p))) || root
  }

  const ax = names.find(n => /(^|\/)axolaunch\.json$/.test(n))
  if (out.kind === 'unknown' && ax) {
    const j = json(at(ax))
    Object.assign(out, { kind: 'axolaunch', name: j?.name || base, mcVersion: j?.mcVersion || '', loader: j?.loader || 'vanilla', loaderVersion: j?.loaderVersion || '', prefix: ax.slice(0, -'axolaunch.json'.length) })
  }

  if (out.kind === 'unknown') {
    const p = findPrefix(names)
    if (p === null) throw new Error(tr('В архиве нет папок mods, config, resourcepacks или shaderpacks — это не сборка'))
    out.kind = 'folder'; out.prefix = p
    if (p && !/\.?minecraft\/$/.test(p)) out.name = p.split('/')[0] || base
  }

  // считаем элементы верхнего уровня: распакованный шейдер — один пак, а не сотни файлов
  for (const d of GAME_DIRS) out.counts[d] = new Set(names.filter(n => n.startsWith(out.prefix + d + '/')).map(n => n.slice((out.prefix + d + '/').length).split('/')[0])).size
  out.counts.mods = names.filter(n => n.startsWith(out.prefix + 'mods/') && /\.jar$/i.test(n)).length

  if (out.kind === 'folder' && !quick) {
    const jars = entries.filter(e => e.entryName.startsWith(out.prefix + 'mods/') && /\.jar$/i.test(e.entryName) && !e.entryName.slice((out.prefix + 'mods/').length).includes('/'))
    if (jars.length) Object.assign(out, await guessFromJars(jars), { guessed: true })
  }
  return out
}

/** Создаёт сборку из архива. opts — то, что пользователь подтвердил в окне: name, mcVersion, loader, loaderVersion */
async function importZip(file, opts, ui) {
  const info = await analyze(file, { quick: true })
  if (info.kind === 'mrpack') throw Object.assign(new Error('mrpack'), { mrpack: true })
  const mc = opts.mcVersion || info.mcVersion
  if (!mc) throw new Error(tr('Не удалось определить версию Minecraft'))
  const loader = opts.loader || info.loader || 'vanilla'
  let lv = opts.loaderVersion || (loader === info.loader ? info.loaderVersion : '')
  if (loader !== 'vanilla' && !lv) {
    ui?.update(0.02, tr('Подбираю версию {loader}…', { loader }))
    const list = await versions.getLoaderVersions(loader, mc).catch(() => [])
    lv = (list.find(v => v.stable) || list[0])?.id || ''
    if (!lv) throw new Error(tr('{loader} не поддерживает Minecraft {v}', { loader, v: mc }))
  }
  const inst = instances.create({ name: opts.name || info.name, mcVersion: mc, loader, loaderVersion: lv })
  const dir = instances.dirOf(inst.id)
  try {
    const zip = new AdmZip(file)
    const entries = zip.getEntries().filter(e => !e.isDirectory && e.entryName.replace(/\\/g, '/').startsWith(info.prefix))
    let i = 0
    for (const e of entries) {
      const rel = e.entryName.replace(/\\/g, '/').slice(info.prefix.length)
      if (!rel || rel === 'axolaunch.json' || /^(logs|crash-reports|natives|versions|libraries|assets)\//.test(rel)) continue
      const dest = modrinth.safeJoin(dir, rel)
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.writeFileSync(dest, e.getData())
      if (++i % 20 === 0) ui?.update(0.05 + i / entries.length * 0.55, tr('Распаковка: {n} из {total}', { n: i, total: entries.length }))
    }
    // CurseForge: моды из манифеста скачиваем по их номерам
    const failed = []
    if (info.kind === 'curseforge') {
      const files = (json(zip.getEntry('manifest.json'))?.files || []).filter(f => f.required !== false)
      if (files.length && !curseforge.hasKey()) failed.push(tr('Для модов CurseForge нужен API-ключ — укажите его в настройках и переустановите сборку'))
      else {
        let n = 0
        for (const f of files) {
          ui?.update(0.6 + n / files.length * 0.35, tr('CurseForge: {n} из {total}', { n: n + 1, total: files.length }))
          try { await curseforge.installProject(inst.id, 'cf:' + f.projectID, { fileId: f.fileID }) } catch (e) { failed.push(`${f.projectID}: ${e.message}`) }
          n++
        }
      }
    }
    ui?.update(0.96, tr('Поиск модов на Modrinth…'))
    try { await modrinth.identifyContent(inst.id) } catch {}
    return { inst: instances.get(inst.id), failed }
  } catch (e) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch {}
    throw e
  }
}

function expandPaths(root, rels) {
  const out = []
  const walk = rel => {
    const full = path.join(root, rel)
    if (!fs.existsSync(full)) return
    if (fs.statSync(full).isDirectory()) for (const c of fs.readdirSync(full)) walk(`${rel}/${c}`)
    else out.push(rel.replace(/\\/g, '/'))
  }
  rels.forEach(walk)
  return [...new Set(out)]
}
const htmlEsc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

/**
 * Экспорт в .zip
 * format: 'folder' — папка игры (+ axolaunch.json, чтобы при обратном импорте не гадать версию)
 *         'curseforge' — manifest.json + overrides, моды с CurseForge ссылками
 */
async function exportZip(instId, { name, version = '1.0.0', include = [], dest, format = 'folder' }, ui) {
  const inst = instances.get(instId)
  const root = instances.dirOf(instId)
  const files = expandPaths(root, include)
  const zip = new AdmZip()
  let linked = 0
  if (format === 'curseforge') {
    const byRel = Object.fromEntries(Object.entries(inst.content || {}).filter(([, c]) => c.projectId?.startsWith('cf:') && c.versionId?.startsWith('cf:')))
    const manifestFiles = [], listHtml = []
    for (const f of files) {
      const c = byRel[f.replace(/\.disabled$/, '')]
      if (c && !f.endsWith('.disabled')) {
        manifestFiles.push({ projectID: Number(c.projectId.slice(3)), fileID: Number(c.versionId.slice(3)), required: true })
        listHtml.push(`<li><a href="${htmlEsc(c.url || '')}">${htmlEsc(c.title || f)}</a></li>`)
        linked++
      } else zip.addLocalFile(path.join(root, f), path.posix.dirname('overrides/' + f))
    }
    const loaderId = inst.loader !== 'vanilla' ? [{ id: `${inst.loader}-${inst.loaderVersion}`, primary: true }] : []
    zip.addFile('manifest.json', Buffer.from(JSON.stringify({ minecraft: { version: inst.mcVersion, modLoaders: loaderId }, manifestType: 'minecraftModpack', manifestVersion: 1, name: name || inst.name, version, author: 'Axolaunch', files: manifestFiles, overrides: 'overrides' }, null, 2)))
    zip.addFile('modlist.html', Buffer.from(`<ul>\n${listHtml.join('\n')}\n</ul>\n`))
  } else {
    let i = 0
    for (const f of files) { zip.addLocalFile(path.join(root, f), path.posix.dirname(f) === '.' ? '' : path.posix.dirname(f)); if (++i % 50 === 0) ui?.update(i / files.length * 0.8, tr('Упаковываю…')) }
    zip.addFile('axolaunch.json', Buffer.from(JSON.stringify({ name: name || inst.name, version, mcVersion: inst.mcVersion, loader: inst.loader, loaderVersion: inst.loaderVersion, exportedBy: 'Axolaunch' }, null, 2)))
  }
  ui?.update(0.9, tr('Упаковываю…'))
  await new Promise((res, rej) => zip.writeZip(dest, err => err ? rej(err) : res()))
  updateStats(s => { s.exports = (s.exports || 0) + 1 })
  return { dest, files: files.length, linked, overrides: files.length - linked }
}

module.exports = { analyze, importZip, exportZip }
