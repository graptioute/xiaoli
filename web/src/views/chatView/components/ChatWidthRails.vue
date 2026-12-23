<script lang="ts" setup>
import { onUnmounted, ref, useTemplateRef } from 'vue'
import { CHAT_WIDTH_MAX, CHAT_WIDTH_MIN, useUiStore } from '@/stores/ui.ts'

const uiStore = useUiStore()
const overlayRef = useTemplateRef<HTMLElement>('overlay')
const columnRef = useTemplateRef<HTMLElement>('column')
const indicatorTop = ref('50%')

const RAIL_INSET_Y = 24
const INDICATOR_CLAMP_PADDING = 36

let cleanupListeners: (() => void) | null = null
let prevCursor = ''
let prevUserSelect = ''

function updateIndicatorY(clientY: number): void {
	const colRect = columnRef.value?.getBoundingClientRect()
	if (!colRect) return
	const railTop = colRect.top + RAIL_INSET_Y
	const railHeight = colRect.height - RAIL_INSET_Y * 2
	if (railHeight <= INDICATOR_CLAMP_PADDING * 2) {
		indicatorTop.value = '50%'
		return
	}
	const rawY = clientY - railTop
	const clamped = Math.min(railHeight - INDICATOR_CLAMP_PADDING, Math.max(INDICATOR_CLAMP_PADDING, rawY))
	indicatorTop.value = `${Math.round(clamped)}px`
}

function onRailPointerMove(event: PointerEvent): void {
	if (!uiStore.isResizingChatWidth) {
		updateIndicatorY(event.clientY)
	}
}

function getEffectiveMax(): number {
	const overlayWidth = overlayRef.value?.clientWidth ?? 0
	if (overlayWidth <= 0) return CHAT_WIDTH_MAX
	return Math.max(CHAT_WIDTH_MIN, Math.min(CHAT_WIDTH_MAX, Math.floor(overlayWidth - 64)))
}

function stopResize(persist: boolean): void {
	if (cleanupListeners) {
		cleanupListeners()
		cleanupListeners = null
	}
	document.body.style.cursor = prevCursor
	document.body.style.userSelect = prevUserSelect
	if (uiStore.isResizingChatWidth) {
		uiStore.setIsResizingChatWidth(false)
		if (persist) {
			uiStore.persistChatWidth()
		}
	}
}

function onPointerDown(side: 'left' | 'right', event: PointerEvent): void {
	if (event.button !== 0) return

	updateIndicatorY(event.clientY)
	const startX = event.clientX
	const startWidth = Math.round(columnRef.value?.getBoundingClientRect().width ?? uiStore.chatWidth)
	let dragging = false

	prevCursor = document.body.style.cursor
	prevUserSelect = document.body.style.userSelect

	const onPointerMove = (moveEvent: PointerEvent) => {
		updateIndicatorY(moveEvent.clientY)
		const delta = side === 'left' ? startX - moveEvent.clientX : moveEvent.clientX - startX
		if (!dragging && Math.abs(delta) < 2) return
		if (!dragging) {
			dragging = true
			uiStore.setIsResizingChatWidth(true)
			document.body.style.cursor = 'col-resize'
			document.body.style.userSelect = 'none'
		}
		uiStore.setChatWidth(startWidth + delta * 2, getEffectiveMax())
	}

	const onPointerUp = () => {
		stopResize(dragging)
	}

	window.addEventListener('pointermove', onPointerMove)
	window.addEventListener('pointerup', onPointerUp)
	window.addEventListener('pointercancel', onPointerUp)

	cleanupListeners = () => {
		window.removeEventListener('pointermove', onPointerMove)
		window.removeEventListener('pointerup', onPointerUp)
		window.removeEventListener('pointercancel', onPointerUp)
	}
}

function onKeydown(side: 'left' | 'right', event: KeyboardEvent): void {
	const currentWidth = Math.round(columnRef.value?.getBoundingClientRect().width ?? uiStore.chatWidth)
	const max = getEffectiveMax()

	if (event.key === 'ArrowLeft') {
		event.preventDefault()
		const step = side === 'left' ? 24 : -24
		uiStore.setChatWidth(currentWidth + step, max)
		uiStore.persistChatWidth()
	} else if (event.key === 'ArrowRight') {
		event.preventDefault()
		const step = side === 'left' ? -24 : 24
		uiStore.setChatWidth(currentWidth + step, max)
		uiStore.persistChatWidth()
	} else if (event.key === 'Home') {
		event.preventDefault()
		uiStore.resetChatWidth()
	}
}

onUnmounted(() => {
	stopResize(false)
})
</script>

<template>
	<div
		ref="overlay"
		class="pointer-events-none absolute inset-0 z-20 hidden justify-center px-3.5 md:flex md:px-5"
	>
		<div
			ref="column"
			class="relative h-full w-full max-w-[var(--chat-max-width,56rem)]"
		>
			<div
				v-for="side in (['left', 'right'] as const)"
				:key="side"
				:aria-valuemax="CHAT_WIDTH_MAX"
				:aria-valuemin="CHAT_WIDTH_MIN"
				:aria-valuenow="uiStore.chatWidth"
				:class="[
					side === 'left' ? '-left-5' : '-right-5',
					'group/rail pointer-events-auto absolute inset-y-6 w-4 cursor-col-resize touch-none outline-none select-none',
				]"
				:data-resizing="uiStore.isResizingChatWidth ? 'true' : undefined"
				:tabindex="0"
				aria-label="拖动调整对话宽度（双击恢复默认）"
				aria-orientation="vertical"
				role="separator"
				title="拖动调整对话宽度（双击恢复默认）"
				@dblclick="uiStore.resetChatWidth()"
				@keydown="onKeydown(side, $event)"
				@pointerdown="onPointerDown(side, $event)"
				@pointermove="onRailPointerMove"
			>
				<span
					:style="{ top: indicatorTop }"
					aria-hidden="true"
					class="pointer-events-none absolute left-1/2 h-14 w-[2px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-gradient-to-b from-transparent via-foreground/22 to-transparent opacity-0 transition-opacity duration-150 group-hover/rail:opacity-100 group-focus-visible/rail:opacity-100 group-data-[resizing=true]/rail:via-foreground/35 group-data-[resizing=true]/rail:opacity-100"
				/>
			</div>
		</div>
	</div>
</template>
