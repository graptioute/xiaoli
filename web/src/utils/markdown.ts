import DOMPurify from 'dompurify'
import { Marked, type Tokens } from 'marked'

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const marked = new Marked({
  gfm: true,
  breaks: true,
})

marked.use({
  renderer: {
    code({ text, lang, escaped }: Tokens.Code): string {
      const cleanLang = (lang ?? '').trim().split(/\s+/)[0] ?? ''
      const langClass = cleanLang ? ` class="language-${escapeHtml(cleanLang)}"` : ''
      const langLabel = cleanLang ? escapeHtml(cleanLang) : 'text'
      const body = escaped ? text : escapeHtml(text)
      return [
        '<div class="code-block-wrap">',
        `<div class="code-block-header"><span>${langLabel}</span><button type="button" class="code-copy-btn" data-copy-code="1">复制</button></div>`,
        `<pre><code${langClass}>${body}</code></pre>`,
        '</div>',
      ].join('')
    },
  },
})

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    const href = node.getAttribute('href') ?? ''
    if (/^https?:\/\//i.test(href)) {
      node.setAttribute('target', '_blank')
      node.setAttribute('rel', 'noopener noreferrer')
    }
  }
})

export function renderMarkdown(source: string): string {
  if (!source) return ''
  const html = marked.parse(source, { async: false })
  return DOMPurify.sanitize(html, {
    ADD_ATTR: ['data-copy-code', 'target', 'rel'],
  })
}
