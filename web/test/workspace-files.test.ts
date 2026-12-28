import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
	FILE_ICON_BASE_URL,
	getSimpleIconUrl,
	getUsedOfficeIconNames,
	getUsedSimpleIconSlugs,
	OFFICE_ICON_BASE_URL,
	resolveFileIconSlug,
	resolveFileIconUrl,
	resolveOfficeIconName
} from '../src/stores/files/fileIcons.ts'
import { parseWorkspaceFileHref } from '../src/utils/fileLinks.ts'
import {
	detectCodeLanguage,
	disambiguateTabLabels,
	FILES_TAB_ID,
	formatFileSize,
	getFileName,
	getParentPath,
	isMarkdownFile,
	normalizeRelativePath,
	resolveNextActiveTabAfterClose,
	splitBreadcrumbs
} from '../src/stores/files/utils.ts'

describe('workspace files utils', () => {
	it('normalizes paths and builds breadcrumbs', () => {
		assert.equal(normalizeRelativePath(''), '')
		assert.equal(normalizeRelativePath('a\\b//c/'), 'a/b/c')
		assert.equal(getFileName('server/src/index.ts'), 'index.ts')
		assert.equal(getParentPath('server/src/index.ts'), 'server/src')
		assert.equal(getParentPath('README.md'), '')
		assert.deepEqual(splitBreadcrumbs('server/src/http'), [
			{ name: 'server', path: 'server' },
			{ name: 'src', path: 'server/src' },
			{ name: 'http', path: 'server/src/http' }
		])
	})

	it('detects highlight languages, markdown files, and formats sizes', () => {
		assert.equal(detectCodeLanguage('App.vue'), 'vue')
		assert.equal(detectCodeLanguage('server.ts'), 'typescript')
		assert.equal(detectCodeLanguage('Dockerfile'), 'dockerfile')
		assert.equal(detectCodeLanguage('.env.local'), 'bash')
		assert.equal(detectCodeLanguage('unknown.xyz'), '')
		assert.equal(isMarkdownFile('AGENTS.md'), true)
		assert.equal(isMarkdownFile('notes.MARKDOWN'), true)
		assert.equal(isMarkdownFile('app.ts'), false)
		assert.equal(formatFileSize(512), '512 B')
		assert.equal(formatFileSize(2048), '2.0 KB')
		assert.equal(formatFileSize(2 * 1024 * 1024), '2.0 MB')
	})

	it('disambiguates duplicate tab labels minimally', () => {
		const labels = disambiguateTabLabels([
			{ id: 'file:README.md', path: 'README.md', name: 'README.md' },
			{ id: 'file:server/package.json', path: 'server/package.json', name: 'package.json' },
			{ id: 'file:web/package.json', path: 'web/package.json', name: 'package.json' }
		])
		assert.deepEqual(labels, {
			'file:README.md': 'README.md',
			'file:server/package.json': 'server/package.json',
			'file:web/package.json': 'web/package.json'
		})
	})

	it('resolves next active tab after closing', () => {
		const tabs = [{ id: 'file:a' }, { id: 'file:b' }, { id: 'file:c' }]
		assert.equal(resolveNextActiveTabAfterClose(tabs, 'file:a', 'file:c'), 'file:c')
		assert.equal(resolveNextActiveTabAfterClose(tabs, 'file:b', 'file:b'), 'file:c')
		assert.equal(resolveNextActiveTabAfterClose(tabs, 'file:c', 'file:c'), 'file:b')
		assert.equal(resolveNextActiveTabAfterClose([{ id: 'file:a' }], 'file:a', 'file:a'), FILES_TAB_ID)
	})
})

describe('simple-icons file icons', () => {
	it('resolves exact names, prefixes, extensions, and returns null for generic files', () => {
		assert.equal(resolveFileIconSlug('package.json'), 'nodedotjs')
		assert.equal(resolveFileIconSlug('package-lock.json'), 'npm')
		assert.equal(resolveFileIconSlug('docker-compose.yml'), 'docker')
		assert.equal(resolveFileIconSlug('Dockerfile.prod'), 'docker')
		assert.equal(resolveFileIconSlug('README.md'), 'markdown')
		assert.equal(resolveFileIconSlug('AGENTS.md'), 'markdown')
		assert.equal(resolveFileIconSlug('App.vue'), 'vuedotjs')
		assert.equal(resolveFileIconSlug('PrimHeap.java'), 'openjdk')
		assert.equal(resolveFileIconSlug('index.ts'), 'typescript')
		assert.equal(resolveFileIconSlug('.env.local'), 'dotenv')
		assert.equal(resolveFileIconSlug('unknown.xyz'), null)
		assert.equal(getSimpleIconUrl('vuedotjs'), `${FILE_ICON_BASE_URL}/vuedotjs.svg`)
	})

	it('resolves common office, WPS, OpenDocument, and PDF formats', () => {
		assert.equal(resolveOfficeIconName('report.doc'), 'word')
		assert.equal(resolveOfficeIconName('report.docx'), 'word')
		assert.equal(resolveOfficeIconName('report.wps'), 'word')
		assert.equal(resolveOfficeIconName('report.odt'), 'word')
		assert.equal(resolveOfficeIconName('report.rtf'), 'word')
		assert.equal(resolveOfficeIconName('budget.xls'), 'excel')
		assert.equal(resolveOfficeIconName('budget.xlsx'), 'excel')
		assert.equal(resolveOfficeIconName('budget.et'), 'excel')
		assert.equal(resolveOfficeIconName('budget.ods'), 'excel')
		assert.equal(resolveOfficeIconName('data.csv'), 'csv')
		assert.equal(resolveOfficeIconName('data.tsv'), 'csv')
		assert.equal(resolveOfficeIconName('slides.ppt'), 'powerpoint')
		assert.equal(resolveOfficeIconName('slides.pptx'), 'powerpoint')
		assert.equal(resolveOfficeIconName('slides.dps'), 'powerpoint')
		assert.equal(resolveOfficeIconName('slides.odp'), 'powerpoint')
		assert.equal(resolveOfficeIconName('manual.pdf'), 'pdf')
		assert.equal(resolveOfficeIconName('server.key'), null)
		assert.equal(resolveFileIconUrl('manual.pdf'), `${OFFICE_ICON_BASE_URL}/pdf.svg`)
		assert.equal(resolveFileIconUrl('budget.xlsx'), `${OFFICE_ICON_BASE_URL}/excel.svg`)
		assert.equal(resolveFileIconUrl('App.vue'), `${FILE_ICON_BASE_URL}/vuedotjs.svg`)
		assert.equal(resolveFileIconUrl('server.key'), null)
	})

	it('has every referenced office SVG present in public/icons/office/', () => {
		const officeIconsDir = path.resolve(import.meta.dirname, '..', 'public', 'icons', 'office')
		const missing = getUsedOfficeIconNames().filter(
			(name) => !existsSync(path.join(officeIconsDir, `${name}.svg`))
		)
		assert.deepEqual(missing, [])
	})

	it('has every referenced tinted SVG synced into public/icons/simple/', () => {
		const publicIconsDir = path.resolve(import.meta.dirname, '..', 'public', 'icons', 'simple')
		const missing = []
		const unfilled = []
		for (const slug of getUsedSimpleIconSlugs()) {
			const filePath = path.join(publicIconsDir, `${slug}.svg`)
			if (!existsSync(filePath)) {
				missing.push(slug)
				continue
			}
			const svg = readFileSync(filePath, 'utf8')
			if (!/\bfill=/.test(svg)) {
				unfilled.push(slug)
			}
		}
		assert.deepEqual(missing, [])
		assert.deepEqual(unfilled, [])
	})
})

describe('workspace file link parser', () => {
	it('parses workspace:// links with optional line numbers and ranges', () => {
		assert.deepEqual(parseWorkspaceFileHref('workspace://src/App.vue'), { path: 'src/App.vue' })
		assert.deepEqual(parseWorkspaceFileHref('workspace://src/App.vue#L10'), {
			path: 'src/App.vue',
			lineStart: 10
		})
		assert.deepEqual(parseWorkspaceFileHref('workspace://src/App.vue#L10-L20'), {
			path: 'src/App.vue',
			lineStart: 10,
			lineEnd: 20
		})
		assert.deepEqual(parseWorkspaceFileHref('workspace://src/App.vue#L10-20'), {
			path: 'src/App.vue',
			lineStart: 10,
			lineEnd: 20
		})
		assert.deepEqual(parseWorkspaceFileHref('workspace://src/App.vue:42'), {
			path: 'src/App.vue',
			lineStart: 42
		})
		assert.deepEqual(parseWorkspaceFileHref('workspace://src/App.vue:42-50'), {
			path: 'src/App.vue',
			lineStart: 42,
			lineEnd: 50
		})
	})

	it('extracts relative path from container file:// workspace paths and relative links', () => {
		assert.deepEqual(
			parseWorkspaceFileHref('file:///srv/xiaoli/users/u1/workspaces/ws1/src/index.ts#L5-L8'),
			{ path: 'src/index.ts', lineStart: 5, lineEnd: 8 }
		)
		assert.deepEqual(parseWorkspaceFileHref('./README.md#L12'), {
			path: 'README.md',
			lineStart: 12
		})
	})

	it('rejects external URLs, dangerous schemes, traversal, and non-workspace host paths', () => {
		assert.equal(parseWorkspaceFileHref('https://example.com/a.ts'), null)
		assert.equal(parseWorkspaceFileHref('javascript:alert(1)'), null)
		assert.equal(parseWorkspaceFileHref('workspace://../secret.txt'), null)
		assert.equal(parseWorkspaceFileHref('file:///etc/passwd'), null)
		assert.equal(parseWorkspaceFileHref('#section'), null)
	})
})
