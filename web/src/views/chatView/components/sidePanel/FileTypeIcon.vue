<script lang="ts" setup>
import { computed, ref, watch } from 'vue'
import type { HTMLAttributes } from 'vue'
import {
	FileArchiveIcon,
	FileIcon,
	FileImageIcon,
	FileKeyIcon,
	FileTextIcon,
	FolderIcon,
	FolderOpenIcon
} from '@lucide/vue'
import { cn } from 'cn'
import { resolveFileIconUrl } from '@/stores/files/fileIcons.ts'

const props = withDefaults(defineProps<{
	name: string
	kind?: 'file' | 'dir'
	open?: boolean
	class?: HTMLAttributes['class']
}>(), {
	kind: 'file',
	open: false
})

const failed = ref(false)

const iconUrl = computed(() => (props.kind === 'file' ? resolveFileIconUrl(props.name) : null))

watch(iconUrl, () => {
	failed.value = false
})

const fallbackIcon = computed(() => {
	if (props.kind === 'dir') {
		return props.open ? FolderOpenIcon : FolderIcon
	}
	const lower = props.name.trim().toLowerCase()
	if (/\.(png|jpe?g|gif|webp|bmp|ico)$/.test(lower)) return FileImageIcon
	if (/\.(zip|tar|gz|tgz|7z|rar)$/.test(lower)) return FileArchiveIcon
	if (/\.(pem|crt|key|lock)$/.test(lower)) return FileKeyIcon
	if (/\.(txt|log|csv|diff|patch|pdf)$/.test(lower)) return FileTextIcon
	return FileIcon
})
</script>

<template>
	<img
		v-if="iconUrl && !failed"
		:class="cn('size-4 shrink-0 select-none', props.class)"
		:src="iconUrl"
		alt=""
		aria-hidden="true"
		decoding="async"
		draggable="false"
		loading="lazy"
		@error="failed = true"
	>
	<component
		:is="fallbackIcon"
		v-else
		:class="cn('size-4 shrink-0 select-none', props.class)"
		aria-hidden="true"
	/>
</template>
