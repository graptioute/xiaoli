// 将 curated 的 simple-icons SVG 复制并注入品牌色到 web/public/icons/simple/
// 避免在前端源码里 import simple-icons 导致 JS 主包膨胀
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { titleToSlug } from 'simple-icons/sdk'
import { getUsedSimpleIconSlugs } from '../src/stores/files/fileIcons.ts'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const webRoot = path.resolve(scriptDir, '..')
const packageDir = path.join(webRoot, 'node_modules', 'simple-icons')
const sourceDir = path.join(packageDir, 'icons')
const dataPath = path.join(packageDir, 'data', 'simple-icons.json')
const targetDir = path.join(webRoot, 'public', 'icons', 'simple')

/** 极深品牌色（如 #000000）在深色模式下几乎不可见，回退到中性石板灰 */
const DARK_FALLBACK_HEX = '#64748B'

function relativeLuminance(hex) {
	const clean = hex.replace(/^#/, '')
	if (clean.length !== 6) return 1
	const channels = [0, 2, 4].map((offset) => {
		const value = Number.parseInt(clean.slice(offset, offset + 2), 16) / 255
		return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
	})
	return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}

function resolveFillColor(hex) {
	if (!hex) return DARK_FALLBACK_HEX
	return relativeLuminance(hex) < 0.03 ? DARK_FALLBACK_HEX : `#${hex.replace(/^#/, '')}`
}

const rawData = JSON.parse(await readFile(dataPath, 'utf8'))
const hexBySlug = new Map()
for (const entry of rawData) {
	const slug = entry.slug ?? titleToSlug(entry.title)
	hexBySlug.set(slug, entry.hex)
}

const slugs = getUsedSimpleIconSlugs()
const missing = []
for (const slug of slugs) {
	try {
		await stat(path.join(sourceDir, `${slug}.svg`))
	} catch {
		missing.push(slug)
	}
}

if (missing.length > 0) {
	console.error(`[sync:icons] Missing SVGs in simple-icons:\n  ${missing.join('\n  ')}`)
	process.exit(1)
}

await rm(targetDir, { recursive: true, force: true })
await mkdir(targetDir, { recursive: true })

let totalBytes = 0
for (const slug of slugs) {
	const src = path.join(sourceDir, `${slug}.svg`)
	const dest = path.join(targetDir, `${slug}.svg`)
	let svg = await readFile(src, 'utf8')
	if (!/<svg\b[^>]*\bfill=/.test(svg)) {
		const color = resolveFillColor(hexBySlug.get(slug))
		svg = svg.replace(/<svg\b/, `<svg fill="${color}"`)
	}
	await writeFile(dest, svg, 'utf8')
	const info = await stat(dest)
	totalBytes += info.size
}

const kb = (totalBytes / 1024).toFixed(1)
console.log(`[sync:icons] Copied ${slugs.length} SVG icons (${kb} KB) to public/icons/simple/`)
