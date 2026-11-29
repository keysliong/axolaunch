// Автообновление лаунчера через GitHub Releases.
// Установленная версия: качаем новый установщик и запускаем его тихо (/S --force-run) — он сам перезапустит лаунчер.
// Переносная версия: качаем новый exe рядом, текущий переименовываем (запущенный файл на Windows переименовать можно), запускаем новый.
const { app, shell } = require('electron')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { spawn } = require('child_process')
const { t: tr } = require('./i18n')
const { getJson, download } = require('./net')
const { P } = require('./store')

const REPO = 'keysliong/axolaunch'
const portableExe = () => process.env.PORTABLE_EXECUTABLE_FILE || ''
const mode = () => !app.isPackaged ? 'dev' : portableExe() ? 'portable' : 'installed'

function newer(a, b) { // a > b ?
  const pa = String(a).replace(/^v/, '').split(/[.-]/).map(n => parseInt(n) || 0)
  const pb = String(b).replace(/^v/, '').split(/[.-]/).map(n => parseInt(n) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) }
  return false
}

let latest = null
async function check() {
  const r = await getJson(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } })
  const version = String(r.tag_name || '').replace(/^v/, '')
  const pick = re => r.assets.find(a => re.test(a.name))
  const asset = mode() === 'portable' ? pick(/portable\.exe$/i) : pick(/setup.*\.exe$/i)
  latest = {
    version, current: app.getVersion(), available: newer(version, app.getVersion()),
    notes: r.body || '', url: r.html_url, mode: mode(),
    asset: asset ? { name: asset.name, url: asset.browser_download_url, size: asset.size, sha256: (asset.digest || '').replace(/^sha256:/, '') } : null,
  }
  return latest
}

async function sha256(file) {
  const h = crypto.createHash('sha256')
  await new Promise((res, rej) => fs.createReadStream(file).on('data', d => h.update(d)).on('end', res).on('error', rej))
  return h.digest('hex')
}

/** Скачивает и ставит обновление. После успеха приложение закрывается. */
async function install(t) {
  const info = latest?.available ? latest : await check()
  if (!info.available) throw new Error(tr('У вас последняя версия'))
  if (info.mode === 'dev' || !info.asset) { shell.openExternal(info.url); return { opened: true } }
  const dir = path.join(P.cache, 'update')
  fs.mkdirSync(dir, { recursive: true })
  const dest = path.join(dir, info.asset.name)
  t?.update(0, tr('Скачивание {v}…', { v: info.version }))
  await download(info.asset.url, dest, { onProgress: (got, total) => t?.update(total ? got / total * 0.95 : 0, tr('Скачивание {v}…', { v: info.version })) })
  if (info.asset.sha256 && (await sha256(dest)) !== info.asset.sha256) { fs.rmSync(dest, { force: true }); throw new Error(tr('Файл обновления повреждён, попробуйте ещё раз')) }
  t?.update(1, tr('Установка…'))

  if (info.mode === 'installed') {
    spawn(dest, ['/S', '--force-run'], { detached: true, stdio: 'ignore' }).unref()
  } else {
    const cur = portableExe()
    const old = cur + '.old'
    fs.rmSync(old, { force: true })
    fs.renameSync(cur, old)
    try { fs.copyFileSync(dest, cur) } catch (e) { fs.renameSync(old, cur); throw e }
    spawn(cur, [], { detached: true, stdio: 'ignore', cwd: path.dirname(cur) }).unref()
  }
  setTimeout(() => app.quit(), 600)
  return { installing: true }
}

// убираем хвосты прошлого обновления
function cleanup() {
  try { if (portableExe()) fs.rmSync(portableExe() + '.old', { force: true }) } catch {}
  try { fs.rmSync(path.join(P.cache, 'update'), { recursive: true, force: true }) } catch {}
}

module.exports = { check, install, cleanup, newer }
