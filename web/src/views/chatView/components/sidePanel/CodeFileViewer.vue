<script lang="ts" setup>
import { computed, useTemplateRef, watch } from 'vue'
import { CodeBlockLine, CodeBlockToken, useHighlightedCode } from '@/components/ui/code-block'
import { detectCodeLanguage } from '@/stores/files/utils.ts'
import type { FileLineHighlight } from '@/stores/files/workspaceFilesStore.ts'

const props = defineProps<{
	fileName: string
	content: string
	truncated?: boolean
	highlight?: FileLineHighlight | null
}>()

const scrollEl = useTemplateRef<HTMLElement>('scrollEl')
const language = computed(() => detectCodeLanguage(props.fileName))
const highlightedLines = useHighlightedCode(
	() => props.content,
	() => language.value
)

function isLineHighlighted(lineNum: number): boolean {
	const range = props.highlight
	return Boolean(range && lineNum >= range.start && lineNum <= range.end)
}

watch(
	[() => props.highlight?.nonce, () => highlightedLines.value.length],
	() => {
		const range = props.highlight
		const container = scrollEl.value
		if (!range || !container) return
		const target = container.querySelector<HTMLElement>(`[data-line-number="${range.start}"]`)
		target?.scrollIntoView({ block: 'center', behavior: 'smooth' })
	},
	{ immediate: true, flush: 'post' }
)
</script>

<template>
	<div class="flex min-h-0 flex-1 flex-col">
		<div
			v-if="truncated"
			class="shrink-0 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-700 dark:text-amber-300"
		>
			文件较大，仅展示部分内容，请下载查看完整文件。
		</div>

		<div v-if="content.length === 0" class="flex flex-1 items-center justify-center text-xs text-muted-foreground">
			（空文件）
		</div>

		<pre
			v-else
			ref="scrollEl"
			class="group/code-block min-h-0 flex-1 overflow-auto bg-background px-3 py-3 font-mono text-xs leading-relaxed text-foreground outline-none"
			data-numbered="true"
			data-slot="code-block-content"
			dir="ltr"
			style="counter-reset: line 0"
			tabindex="0"
		><code class="grid min-h-lh min-w-max grid-cols-[auto_1fr] content-start"><CodeBlockLine v-for="(line, lineIdx) in highlightedLines" :key="lineIdx" :class="isLineHighlighted(lineIdx + 1) ? 'bg-primary/12 dark:bg-primary/18' : ''" :data-line-number="lineIdx + 1" :variant="isLineHighlighted(lineIdx + 1) ? 'highlighted' : 'default'"><CodeBlockToken v-for="(token, tokenIdx) in line" :key="tokenIdx" :token="token"/></CodeBlockLine></code></pre>
	</div>
</template>
