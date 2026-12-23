<script lang="ts" setup>
import { computed } from 'vue'
import MarkdownCodeBlock from '@/components/MarkdownCodeBlock.vue'
import { useSmoothStream } from '@/composables/useSmoothStream.ts'
import { parseMarkdownBlocks } from '@/utils/markdown.ts'

const props = withDefaults(
	defineProps<{
		content: string
		streaming?: boolean
	}>(),
	{
		streaming: false
	}
)

const displayedText = useSmoothStream({
	source: () => props.content,
	streaming: () => props.streaming
})

const blocks = computed(() =>
	parseMarkdownBlocks(displayedText.value, { cacheLast: !props.streaming })
)
</script>

<template>
	<div>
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
	</div>
</template>
