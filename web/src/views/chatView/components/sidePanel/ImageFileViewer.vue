<script lang="ts" setup>
import { computed, ref, watch } from 'vue'
import { AlertCircleIcon } from '@lucide/vue'
import { buildWorkspaceFileRawUrl } from '@/api/workspaceFiles.ts'
import { formatFileSize } from '@/stores/files/utils.ts'

const props = defineProps<{
	workspaceId: string
	path: string
	name: string
	size: number
	mime: string
	mtimeMs: number
}>()

const loadError = ref(false)

const imageUrl = computed(() => {
	const base = buildWorkspaceFileRawUrl(props.workspaceId, props.path)
	return `${base}&v=${Math.round(props.mtimeMs)}`
})

watch(imageUrl, () => {
	loadError.value = false
})
</script>

<template>
	<div class="flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto bg-[repeating-conic-gradient(var(--muted)_0%_25%,transparent_0%_50%)] bg-[length:16px_16px] p-6">
		<div v-if="loadError" class="flex flex-col items-center gap-2 rounded-lg border bg-background px-5 py-4 text-xs text-muted-foreground shadow-xs">
			<AlertCircleIcon class="size-5 text-destructive"/>
			<span>图片加载失败</span>
		</div>
		<img
			v-else
			:alt="name"
			:src="imageUrl"
			class="max-h-full max-w-full rounded border border-border/60 bg-background/80 object-contain shadow-xs"
			@error="loadError = true"
		>
		<p class="mt-3 rounded-full border border-border/60 bg-background/90 px-2.5 py-0.5 text-[11px] text-muted-foreground">
			{{ mime }} · {{ formatFileSize(size) }}
		</p>
	</div>
</template>
