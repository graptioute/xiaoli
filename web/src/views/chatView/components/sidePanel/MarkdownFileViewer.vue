<script lang="ts" setup>
import { computed } from 'vue'
import MarkdownCodeBlock from '@/components/MarkdownCodeBlock.vue'
import { parseMarkdownBlocks } from '@/utils/markdown.ts'

const props = defineProps<{
	content: string
}>()

const blocks = computed(() => parseMarkdownBlocks(props.content, { cacheLast: true }))
</script>

<template>
	<div class="min-h-0 flex-1 overflow-y-auto px-5 py-4">
		<div v-if="content.trim().length === 0" class="py-12 text-center text-xs text-muted-foreground">
			（空文件）
		</div>
		<template v-else>
			<template v-for="(block, idx) in blocks" :key="idx">
				<div
					v-if="block.type === 'html'"
					class="md-body md-block"
					v-html="block.html"
				/>
				<MarkdownCodeBlock
					v-else
					:code="block.code"
					:lang="block.lang"
				/>
			</template>
		</template>
	</div>
</template>
