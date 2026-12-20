import DOMPurify from 'dompurify'
import {Marked, type Token, type TokensList} from 'marked'

export type MarkdownBlock =
	| { type: 'html'; html: string }
	| { type: 'code'; lang: string; code: string }

const marked = new Marked({
	gfm: true,
	breaks: true,
})

const MAX_TOKEN_CACHE_SIZE = 500
const tokenHtmlCache = new Map<string, string>()

function setCachedHtml(key: string, html: string): void {
	if (tokenHtmlCache.size >= MAX_TOKEN_CACHE_SIZE) {
		const oldest = tokenHtmlCache.keys().next().value
		if (oldest !== undefined) {
			tokenHtmlCache.delete(oldest)
		}
	}
	tokenHtmlCache.set(key, html)
}

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
	if (node.tagName === 'A') {
		const href = node.getAttribute('href') ?? ''
		if (/^https?:\/\//i.test(href)) {
			node.setAttribute('target', '_blank')
			node.setAttribute('rel', 'noopener noreferrer')
		}
	}
})

function sanitizeHtml(html: string): string {
	return DOMPurify.sanitize(html, {
		ADD_ATTR: ['target', 'rel'],
	})
}

export function renderMarkdown(source: string): string {
	if (!source) return ''
	const html = marked.parse(source, { async: false })
	return sanitizeHtml(html)
}

export function parseMarkdownBlocks(
	source: string,
	options?: { cacheLast?: boolean },
): MarkdownBlock[] {
	if (!source) return []

	const tokens = marked.lexer(source)
	const hasLinks = Boolean(tokens.links && Object.keys(tokens.links).length > 0)
	const contentTokens = tokens.filter((token): token is Token => token.type !== 'space')
	const blocks: MarkdownBlock[] = []

	for (let i = 0; i < contentTokens.length; i++) {
		const token = contentTokens[i]
		if (!token) continue

		if (token.type === 'code') {
			const lang = (token.lang ?? '').trim().split(/\s+/)[0] ?? ''
			blocks.push({
				type: 'code',
				lang,
				code: token.text,
			})
			continue
		}

		const isLast = i === contentTokens.length - 1
		const canUseCache = !hasLinks && token.raw.length > 0
		if (canUseCache) {
			const cached = tokenHtmlCache.get(token.raw)
			if (cached !== undefined) {
				if (cached) {
					blocks.push({ type: 'html', html: cached })
				}
				continue
			}
		}

		const singleList = Object.assign([token], { links: tokens.links }) as TokensList
		const rawHtml = marked.parser(singleList)
		const sanitized = sanitizeHtml(rawHtml).trim()

		if (canUseCache && (!isLast || options?.cacheLast !== false)) {
			setCachedHtml(token.raw, sanitized)
		}

		if (sanitized) {
			blocks.push({ type: 'html', html: sanitized })
		}
	}

	return blocks
}
