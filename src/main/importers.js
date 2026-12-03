// Импорт сборок из других лаунчеров: Modrinth App, CurseForge, Prism / MultiMC, официальный лаунчер и TLauncher
const fs = require('fs')
const path = require('path')
const os = require('os')
const { t: tr } = require('./i18n')
const instances = require('./instances')

const APPDATA = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
const HOME = os.homedir()
const exists = p => { try { return fs.existsSync(p) } catch { return false } }
const readJson = p => { try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^﻿/, '')) } catch { return null } }
const countFiles = (dir, re = /\.jar$/i) => { try { return fs.readdirSync(dir).filter(f => re.test(f)).length } catch { return 0 } }
const LOADERS = ['vanilla', 'fabric', 'quilt', 'forge', 'neoforge']

// ---------- Modrinth App ----------
function modrinthApp() {
  const root = path.join(APPDATA, 'ModrinthApp')
  const db = path.join(root, 'app.db')
  const out = []
  if (exists(db)) {
    try {
      const { DatabaseSync } = require('node:sqlite')
      const d = new DatabaseSync(db, { readOnly: true })
      const rows = d.prepare(`select i.path, i.name, i.icon_path, s.game_version, s.loader, s.loader_version
        from instances i left join instance_content_sets s on s.id = i.applied_content_set_id`).all()
      d.close()
      for (const r of rows) {
        const dir = path.join(root, 'profiles', r.path)
        if (!exists(dir) || !r.game_version) continue
        out.push({ name: r.name, dir, mcVersion: r.game_version, loader: LOADERS.includes(r.loader) ? r.loader : 'vanilla', loaderVersion: r.loader_version || '', icon: r.icon_path && exists(r.icon_path) ? r.icon_path : '' })
      }
    } catch (e) { console.warn('modrinth app import', e.message) }
  }
  // старый формат (Theseus): profile.json в каждой папке
  for (const base of [path.join(root, 'profiles'), path.join(APPDATA, 'com.modrinth.theseus', 'profiles')]) {
    if (!exists(base)) continue
    for (const p of fs.readdirSync(base)) {
      const dir = path.join(base, p)
      if (out.some(o => o.dir === dir)) continue
      const j = readJson(path.join(dir, 'profile.json'))
      const m = j?.metadata
      if (!m?.game_version) continue
      out.push({ name: m.name || p, dir, mcVersion: m.game_version, loader: LOADERS.includes(m.loader) ? m.loader : 'vanilla', loaderVersion: m.loader_version?.id || '', icon: m.icon && exists(m.icon) ? m.icon : '' })
    }
  }
  return out
}

// ---------- CurseForge App ----------
function curseforge() {
  const out = []
  const bases = [path.join(HOME, 'curseforge', 'minecraft', 'Instances'), path.join(HOME, 'Documents', 'Curse', 'Minecraft', 'Instances')]
  for (const base of bases) {
    if (!exists(base)) continue
    for (const p of fs.readdirSync(base)) {
      const dir = path.join(base, p)
      const j = readJson(path.join(dir, 'minecraftinstance.json'))
      if (!j?.gameVersion) continue
      // baseModLoader.name: «fabric-0.16.9-1.21.1», «forge-47.2.0», «neoforge-21.1.77», «quilt-0.26.0-1.20.1»
      const ml = String(j.baseModLoader?.name || '')
      const m = /^(fabric|forge|neoforge|quilt)-([^-]+)/i.exec(ml)
      out.push({ name: j.name || p, dir, mcVersion: j.gameVersion, loader: m ? m[1].toLowerCase() : 'vanilla', loaderVersion: m ? m[2] : '', icon: '' })
    }
  }
  return out
}

// ---------- Prism Launcher / MultiMC ----------
const MMC_UID = { 'net.fabricmc.fabric-loader': 'fabric', 'org.quiltmc.quilt-loader': 'quilt', 'net.minecraftforge': 'forge', 'net.neoforged': 'neoforge' }
function prismAt(base) {
  const out = []
  if (!exists(base)) return out
  for (const p of fs.readdirSync(base)) {
    const dir = path.join(base, p)
    const pack = readJson(path.join(dir, 'mmc-pack.json'))
    if (!pack?.components) continue
    let mc = '', loader = 'vanilla', lv = ''
    for (const c of pack.components) {
      if (c.uid === 'net.minecraft') mc = c.version || c.cachedVersion
      else if (MMC_UID[c.uid]) { loader = MMC_UID[c.uid]; lv = c.version || c.cachedVersion || '' }
    }
    if (!mc) continue
    let name = p
    try { name = (/^name=(.*)$/m.exec(fs.readFileSync(path.join(dir, 'instance.cfg'), 'utf8')) || [])[1] || p } catch {}
    const game = ['.minecraft', 'minecraft'].map(s => path.join(dir, s)).find(exists)
    if (game) out.push({ name: name.trim(), dir: game, mcVersion: mc, loader, loaderVersion: lv, icon: '' })
  }
  return out
}
// MultiMC (и переносные Prism/PolyMC) не устанавливается: папка лежит там, куда её распаковали.
// Ищем её в обычных местах и запоминаем папки, которые пользователь указал вручную.
const isMmcRoot = d => exists(path.join(d, 'instances')) && ['MultiMC.exe', 'multimc.cfg', 'prismlauncher.exe', 'prismlauncher.cfg', 'polymc.exe', 'polymc.cfg', 'MultiMC'].some(f => exists(path.join(d, f)))
function remembered() { try { return require('./store').getSettings().importRoots || [] } catch { return [] } }
function remember(dir) {
  try {
    const store = require('./store')
    const list = [...new Set([dir, ...(store.getSettings().importRoots || [])])].slice(0, 10)
    store.setSettings({ importRoots: list })
  } catch {}
}
function multimcRoots() {
  const out = new Set(remembered().filter(isMmcRoot))
  const lad = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local')
  const deep = [HOME, path.join(HOME, 'Desktop'), path.join(HOME, 'Downloads'), path.join(HOME, 'Documents'), path.join(HOME, 'OneDrive', 'Desktop'), path.join(HOME, 'OneDrive', 'Рабочий стол'), path.join(HOME, 'Games'), path.join(HOME, 'scoop', 'apps')]
  const shallow = [APPDATA, lad, path.join(lad, 'Programs'), process.env.ProgramFiles, process.env['ProgramFiles(x86)'], ...['C', 'D', 'E', 'F'].flatMap(l => [l + ':\\', path.join(l + ':\\', 'Games'), path.join(l + ':\\', 'Игры')])].filter(Boolean)
  const look = (base, depth) => {
    if (isMmcRoot(base)) out.add(base)
    if (!depth) return
    let list = []; try { list = fs.readdirSync(base, { withFileTypes: true }) } catch { return }
    for (const e of list) {
      if (!e.isDirectory() || /^(\$|Windows$|node_modules$|AppData$|\.)/i.test(e.name)) continue
      look(path.join(base, e.name), depth - 1)
    }
  }
  for (const b of deep) look(b, 2)
  for (const b of shallow) look(b, 1)
  // стандартные установки уже ищет prism()
  for (const d of [path.join(APPDATA, 'PrismLauncher'), path.join(APPDATA, 'PolyMC')]) out.delete(d)
  return [...out]
}
const multimc = () => multimcRoots().flatMap(r => prismAt(path.join(r, 'instances')))

const prism = () => [
  ...prismAt(path.join(APPDATA, 'PrismLauncher', 'instances')),
  ...prismAt(path.join(APPDATA, 'PolyMC', 'instances')),
]

// ---------- официальный лаунчер и TLauncher (launcher_profiles.json) ----------
function versionInfo(mcDir, id) {
  // разбираем versions/<id>/<id>.json: наследование и библиотеки загрузчика
  const j = readJson(path.join(mcDir, 'versions', id, id + '.json'))
  let mc = '', loader = 'vanilla', lv = ''
  const libs = (j?.libraries || []).map(l => l.name || '')
  for (const n of libs) {
    let m
    if ((m = /^net\.fabricmc:fabric-loader:(.+)$/.exec(n))) { loader = 'fabric'; lv = m[1] }
    else if ((m = /^org\.quiltmc:quilt-loader:(.+)$/.exec(n))) { loader = 'quilt'; lv = m[1] }
    else if ((m = /^net\.neoforged:(?:neoforge|forge):(.+?)(?::|$)/.exec(n))) { loader = 'neoforge'; lv = m[1] }
    else if ((m = /^net\.minecraftforge:(?:forge|fmlloader):([\d.]+)-([\d.]+)/.exec(n))) { loader = 'forge'; lv = m[2]; mc ||= m[1] }
  }
  mc = j?.inheritsFrom || mc || (j && !j.inheritsFrom ? j.id : '')
  if (!mc) { // версия ещё не скачана — угадываем по имени
    let m
    if ((m = /^fabric-loader-([\d.]+)-(.+)$/.exec(id))) return { mc: m[2], loader: 'fabric', lv: m[1] }
    if ((m = /^quilt-loader-([\d.]+)-(.+)$/.exec(id))) return { mc: m[2], loader: 'quilt', lv: m[1] }
    if ((m = /^(.+?)-forge-(.+)$/.exec(id))) return { mc: m[1], loader: 'forge', lv: m[2] }
    if (/^\d+\.\d+(\.\d+)?$/.test(id)) return { mc: id, loader: 'vanilla', lv: '' }
    return null
  }
  return { mc, loader, lv }
}
function official() {
  const mcDir = path.join(APPDATA, '.minecraft')
  const out = []
  for (const f of ['launcher_profiles.json', 'tlauncher_profiles.json']) {
    const j = readJson(path.join(mcDir, f))
    for (const [key, p] of Object.entries(j?.profiles || {})) {
      if (!p.lastVersionId || /^latest-/.test(p.lastVersionId)) continue
      const v = versionInfo(mcDir, p.lastVersionId)
      if (!v?.mc) continue
      const dir = p.gameDir && exists(p.gameDir) ? p.gameDir : mcDir
      if (out.some(o => o.dir === dir && o.mcVersion === v.mc && o.loader === v.loader)) continue
      out.push({ name: p.name || p.lastVersionId || key, dir, mcVersion: v.mc, loader: v.loader, loaderVersion: v.lv, icon: '', shared: dir === mcDir })
    }
  }
  return out
}

const SOURCES = { modrinth: modrinthApp, curseforge, prism, multimc, official }

/** Найденные сборки во всех лаунчерах */
function scan() {
  const res = {}
  for (const [k, fn] of Object.entries(SOURCES)) {
    try {
      res[k] = fn().map(x => ({ ...x, mods: countFiles(path.join(x.dir, 'mods')), worlds: countFiles(path.join(x.dir, 'saves'), /.*/) }))
    } catch (e) { console.warn('scan', k, e.message); res[k] = [] }
  }
  return res
}

/** Ручной выбор папки: пытаемся понять формат, иначе — просто папка игры */
function detect(dir) {
  // папка всего MultiMC/Prism или его instances — показываем все сборки
  const instDir = isMmcRoot(dir) || exists(path.join(dir, 'instances')) ? path.join(dir, 'instances') : dir
  const many = prismAt(instDir)
  if (many.length) {
    if (instDir !== dir) remember(dir)
    return many.length === 1 ? many[0] : { many: many.map(x => ({ ...x, mods: countFiles(path.join(x.dir, 'mods')), worlds: countFiles(path.join(x.dir, 'saves'), /.*/) })), name: path.basename(dir) }
  }
  const pr = prismAt(path.dirname(dir)).find(x => x.dir.startsWith(dir))
  if (pr) return pr
  const cf = readJson(path.join(dir, 'minecraftinstance.json'))
  if (cf?.gameVersion) return curseforge().find(x => x.dir === dir) || { name: cf.name || path.basename(dir), dir, mcVersion: cf.gameVersion, loader: 'vanilla', loaderVersion: '' }
  const mr = readJson(path.join(dir, 'profile.json'))?.metadata
  if (mr?.game_version) return { name: mr.name, dir, mcVersion: mr.game_version, loader: mr.loader || 'vanilla', loaderVersion: mr.loader_version?.id || '' }
  return { name: path.basename(dir), dir, mcVersion: '', loader: 'vanilla', loaderVersion: '', unknown: true }
}

const COPY = ['mods', 'config', 'defaultconfigs', 'kubejs', 'resourcepacks', 'shaderpacks', 'options.txt', 'optionsof.txt', 'optionsshaders.txt', 'servers.dat']

/** Копирует файлы найденной сборки в новую сборку Axolaunch */
async function importInto(src, { saves = false, screenshots = false } = {}, t) {
  if (!src?.dir || !exists(src.dir)) throw new Error(tr('Папка сборки не найдена'))
  if (!src.mcVersion) throw new Error(tr('Не удалось определить версию Minecraft'))
  const inst = instances.create({ name: src.name, mcVersion: src.mcVersion, loader: src.loader || 'vanilla', loaderVersion: src.loaderVersion || '' })
  const dst = instances.dirOf(inst.id)
  const items = [...COPY, ...(saves ? ['saves'] : []), ...(screenshots ? ['screenshots'] : [])].filter(n => exists(path.join(src.dir, n)))
  for (let i = 0; i < items.length; i++) {
    t?.update(i / items.length * 0.9, tr('Копирование: {name}', { name: items[i] }))
    await fs.promises.cp(path.join(src.dir, items[i]), path.join(dst, items[i]), { recursive: true, force: true, errorOnExist: false })
  }
  if (src.icon && exists(src.icon)) { try { instances.setIcon(inst.id, src.icon) } catch {} }
  return instances.get(inst.id)
}

module.exports = { scan, detect, importInto }
