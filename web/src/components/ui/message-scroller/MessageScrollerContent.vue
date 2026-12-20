<script lang="ts" setup>
import type {HTMLAttributes} from 'vue'
import {onBeforeUnmount, onMounted, useTemplateRef} from 'vue'
import {cn} from 'cn'
import {useMessageScrollerContext} from './useMessageScroller'

const props = defineProps<{
	class?: HTMLAttributes['class']
	spacerClass?: HTMLAttributes['class']
}>()

const {
	handleContentChange,
	handleResize,
	setContentElement,
	setSpacerElement,
} = useMessageScrollerContext()

const contentRef = useTemplateRef<HTMLElement>('content')
const spacerRef = useTemplateRef<HTMLElement>('spacer')

let mutationObserver: MutationObserver | null = null
let resizeObserver: ResizeObserver | null = null
let resizeFrame = 0

onMounted(() => {
	const content = contentRef.value
	if (!content)
		return

	setContentElement(content)
	setSpacerElement(spacerRef.value ?? null)
	handleContentChange()

	if (typeof MutationObserver !== 'undefined') {
		mutationObserver = new MutationObserver(() => handleContentChange())
		mutationObserver.observe(content, { childList: true })
	}

	if (typeof ResizeObserver !== 'undefined') {
		resizeObserver = new ResizeObserver(() => {
			window.cancelAnimationFrame(resizeFrame)
			resizeFrame = window.requestAnimationFrame(handleResize)
		})
		resizeObserver.observe(content)
	}
})

onBeforeUnmount(() => {
	window.cancelAnimationFrame(resizeFrame)
	mutationObserver?.disconnect()
	resizeObserver?.disconnect()
	mutationObserver = null
	resizeObserver = null
	setContentElement(null)
	setSpacerElement(null)
})
</script>

<template>
	<div
		ref="content"
		:class="cn('flex h-max min-h-full flex-col gap-8', props.class)"
		aria-relevant="additions"
		data-slot="message-scroller-content"
		role="log"
	>
		<slot/>
		<div
			ref="spacer"
			:class="props.spacerClass"
			aria-hidden="true"
			data-message-scroller-spacer=""
			hidden
		/>
	</div>
</template>
