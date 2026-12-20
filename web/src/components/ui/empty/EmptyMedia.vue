<script lang="ts" setup>
import type {HTMLAttributes} from 'vue'
import type {EmptyMediaVariants} from '.'
import {emptyMediaVariants} from '.'
import {cn} from 'cn'

const props = defineProps<{
	class?: HTMLAttributes['class']
	variant?: EmptyMediaVariants['variant']
}>()
</script>

<template>
	<div
		:class="cn(emptyMediaVariants({ variant }), props.class)"
		:data-variant="variant"
		data-slot="empty-icon"
	>
		<slot/>
	</div>
</template>
