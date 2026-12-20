<script lang="ts" setup>
import type {HTMLAttributes} from 'vue'
import {cn} from 'cn'

const props = defineProps<{
	class?: HTMLAttributes['class']
}>()
</script>

<template>
	<div
		:class="cn(`font-sans text-sm font-medium text-foreground group-data-[variant=destructive]/code-block:text-destructive *:[svg]:me-1.5 [&_svg:not([class*='size-'])]:size-3.5 group-data-[size=sm]/code-block:text-xs min-w-0 truncate [&_svg]:pointer-events-none [&_svg]:inline-block [&_svg]:align-middle`, props.class)"
		data-slot="code-block-title"
	>
		<slot/>
	</div>
</template>
