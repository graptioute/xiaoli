<script lang="ts" setup>
import type {HTMLAttributes} from 'vue'
import {cn} from 'cn'

const props = defineProps<{
	class?: HTMLAttributes['class']
}>()
</script>

<template>
  <span
		:class="cn('min-w-0 truncate motion-reduce:shimmer-none', props.class)"
		data-slot="trace-title"
	>
    <slot/>
  </span>
</template>
