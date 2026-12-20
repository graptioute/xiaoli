<script lang="ts" setup>
import type {HTMLAttributes} from 'vue'
import type {CodeBlockVariants} from '.'
import {codeBlockVariants} from '.'
import {cn} from 'cn'

const props = withDefaults(defineProps<{
	variant?: CodeBlockVariants['variant']
	size?: 'default' | 'sm'
	class?: HTMLAttributes['class']
}>(), {
	variant: 'default',
	size: 'default',
})
</script>

<template>
	<div
		:class="cn(codeBlockVariants({ variant }), props.class)"
		:data-size="size"
		:data-variant="variant"
		data-slot="code-block"
	>
		<slot/>
	</div>
</template>
