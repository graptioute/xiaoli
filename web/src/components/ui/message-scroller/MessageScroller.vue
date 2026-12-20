<script lang="ts" setup>
import type {HTMLAttributes} from 'vue'
import {cn} from 'cn'
import {useMessageScrollerContext} from './useMessageScroller'

const props = defineProps<{
	class?: HTMLAttributes['class']
}>()

const { autoscrolling, scrollableAttr } = useMessageScrollerContext()
</script>

<template>
	<div
		:class="cn(
      'group/message-scroller relative flex size-full min-h-0 flex-col overflow-hidden',
      props.class,
    )"
		:data-autoscrolling="autoscrolling ? '' : undefined"
		:data-scrollable="scrollableAttr"
		data-slot="message-scroller"
	>
		<slot/>
	</div>
</template>
