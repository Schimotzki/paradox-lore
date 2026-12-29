// Generate 800x320 museum-gallery WebP banners for CK3 More Historical Events using sharp.
// Reads a JSON array of { src, dst, focus_x, focus_y, mode } from stdin and writes JSON stats to stdout.
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

const TARGET_W = 800
const TARGET_H = 320
const GALLERY_MAX_ASPECT = 1.95
const CONCURRENCY = 8

function readStdin() {
  return new Promise((resolve, reject) => {
    const chunks = []
    process.stdin.on('data', (c) => chunks.push(c))
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    process.stdin.on('error', reject)
  })
}

async function renderOne(task) {
  const { src, dst } = task
  const focusX = Number.isFinite(task.focus_x) ? task.focus_x : 0.5
  const focusY = Number.isFinite(task.focus_y) ? task.focus_y : 0.45

  const srcStat = fs.statSync(src)
  if (fs.existsSync(dst)) {
    const dstStat = fs.statSync(dst)
    if (dstStat.size > 0 && dstStat.mtimeMs >= srcStat.mtimeMs) {
      return false
    }
  }

  fs.mkdirSync(path.dirname(dst), { recursive: true })
  const tmp = `${dst}.tmp.${process.pid}`

  const { data: rgbBuf, info } = await sharp(src, { failOn: 'none', limitInputPixels: false })
    .rotate()
    .flatten({ background: '#1c1a17' })
    .toColorspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true })

  const { width: w, height: h, channels: ch } = info
  const rawSpec = { raw: { width: w, height: h, channels: ch } }
  const aspect = h > 0 ? w / h : 1.0

  if (task.mode === 'fullbleed_crop' || task.mode === 'crop' || aspect >= GALLERY_MAX_ASPECT) {
    const targetRatio = TARGET_W / TARGET_H
    let cropW
    let cropH
    if (aspect >= targetRatio) {
      cropH = h
      cropW = Math.min(w, Math.max(1, Math.round(h * targetRatio)))
    } else {
      cropW = w
      cropH = Math.min(h, Math.max(1, Math.round(w / targetRatio)))
    }
    const left = Math.max(0, Math.min(w - cropW, Math.round(focusX * w - cropW / 2)))
    const top = Math.max(0, Math.min(h - cropH, Math.round(focusY * h - cropH / 2)))
    await sharp(rgbBuf, rawSpec)
      .extract({ left, top, width: cropW, height: cropH })
      .resize(TARGET_W, TARGET_H, { kernel: 'lanczos3' })
      .sharpen({ sigma: 0.7 })
      .webp({ quality: 76 })
      .toFile(tmp)
    fs.renameSync(tmp, dst)
    return true
  }

  const naturalW = Math.round(TARGET_H * aspect)
  const fitW = Math.max(210, Math.min(756, naturalW))

  let fgPipe = sharp(rgbBuf, rawSpec)
  if (naturalW < 210) {
    const sh = Math.min(h, Math.max(1, Math.round(w / (fitW / TARGET_H))))
    const top = Math.max(0, Math.min(h - sh, Math.round(focusY * h - sh / 2)))
    fgPipe = fgPipe.extract({ left: 0, top, width: w, height: sh }).resize(fitW, TARGET_H, { kernel: 'lanczos3' })
  } else if (naturalW > 756) {
    const sw = Math.min(w, Math.max(1, Math.round(h * (fitW / TARGET_H))))
    const left = Math.max(0, Math.min(w - sw, Math.round(focusX * w - sw / 2)))
    fgPipe = fgPipe.extract({ left, top: 0, width: sw, height: h }).resize(fitW, TARGET_H, { kernel: 'lanczos3' })
  } else {
    fgPipe = fgPipe.resize(fitW, TARGET_H, { kernel: 'lanczos3' })
  }

  const [fgRgb, bgBuf] = await Promise.all([
    fgPipe.sharpen({ sigma: 0.65 }).raw().toBuffer(),
    sharp(rgbBuf, rawSpec).resize(TARGET_W, TARGET_H, { fit: 'fill' }).blur(24).linear(0.40, 0).raw().toBuffer(),
  ])

  const feather = Math.max(1, Math.min(Math.floor(fitW / 10), 26))
  const alphaRow = new Uint8Array(fitW)
  alphaRow.fill(255)
  for (let x = 0; x < feather; x++) {
    const t = (x + 0.5) / feather
    const v = Math.round(t * t * (3 - 2 * t) * 255)
    alphaRow[x] = v
    alphaRow[fitW - 1 - x] = v
  }
  const fgRgba = Buffer.allocUnsafe(fitW * TARGET_H * 4)
  for (let y = 0; y < TARGET_H; y++) {
    const rowOff = y * fitW
    for (let x = 0; x < fitW; x++) {
      const si = (rowOff + x) * ch
      const di = (rowOff + x) * 4
      fgRgba[di] = fgRgb[si]
      fgRgba[di + 1] = ch >= 3 ? fgRgb[si + 1] : fgRgb[si]
      fgRgba[di + 2] = ch >= 3 ? fgRgb[si + 2] : fgRgb[si]
      fgRgba[di + 3] = alphaRow[x]
    }
  }

  const xOff = Math.floor((TARGET_W - fitW) / 2)
  await sharp(bgBuf, { raw: { width: TARGET_W, height: TARGET_H, channels: ch } })
    .composite([{ input: fgRgba, raw: { width: fitW, height: TARGET_H, channels: 4 }, left: xOff, top: 0 }])
    .webp({ quality: 76 })
    .toFile(tmp)
  fs.renameSync(tmp, dst)
  return true
}

const raw = await readStdin()
const tasks = JSON.parse(raw)
let idx = 0
let converted = 0
let cached = 0

async function worker() {
  while (idx < tasks.length) {
    const i = idx++
    const did = await renderOne(tasks[i])
    if (did) converted++
    else cached++
  }
}

await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tasks.length || 1) }, worker))
process.stdout.write(JSON.stringify({ total: tasks.length, converted, cached }) + '\n')
