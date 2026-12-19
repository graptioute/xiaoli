<script setup lang="ts">
import type { HTMLAttributes } from "vue"
import { cn } from "cn"
import { onUnmounted } from "vue"
import { useSidebar } from "./utils"

const props = defineProps<{
  class?: HTMLAttributes["class"]
}>()

const {
  state,
  width,
  minWidth,
  maxWidth,
  isResizing,
  setWidth,
  setIsResizing,
  persistWidth,
  resetWidth,
} = useSidebar()

let cleanupListeners: (() => void) | null = null
let prevCursor = ""
let prevUserSelect = ""

function stopResize(persist: boolean) {
  if (cleanupListeners) {
    cleanupListeners()
    cleanupListeners = null
  }
  document.body.style.cursor = prevCursor
  document.body.style.userSelect = prevUserSelect
  if (isResizing.value) {
    setIsResizing(false)
    if (persist) {
      persistWidth()
    }
  }
}

function onPointerDown(event: PointerEvent) {
  if (event.button !== 0 || state.value !== "expanded") return

  const target = event.currentTarget as HTMLElement | null
  const sidebarEl = target?.closest("[data-side]") as HTMLElement | null
  const side = sidebarEl?.dataset.side === "right" ? "right" : "left"

  const startX = event.clientX
  const startWidth = width.value
  let dragging = false

  prevCursor = document.body.style.cursor
  prevUserSelect = document.body.style.userSelect

  const onPointerMove = (moveEvent: PointerEvent) => {
    const delta = side === "right" ? startX - moveEvent.clientX : moveEvent.clientX - startX
    if (!dragging && Math.abs(delta) < 2) return
    if (!dragging) {
      dragging = true
      setIsResizing(true)
      document.body.style.cursor = "col-resize"
      document.body.style.userSelect = "none"
    }
    setWidth(startWidth + delta)
  }

  const onPointerUp = () => {
    stopResize(dragging)
  }

  window.addEventListener("pointermove", onPointerMove)
  window.addEventListener("pointerup", onPointerUp)
  window.addEventListener("pointercancel", onPointerUp)

  cleanupListeners = () => {
    window.removeEventListener("pointermove", onPointerMove)
    window.removeEventListener("pointerup", onPointerUp)
    window.removeEventListener("pointercancel", onPointerUp)
  }
}

function onKeydown(event: KeyboardEvent) {
  if (state.value !== "expanded") return
  if (event.key === "ArrowLeft") {
    event.preventDefault()
    setWidth(width.value - 16)
    persistWidth()
  } else if (event.key === "ArrowRight") {
    event.preventDefault()
    setWidth(width.value + 16)
    persistWidth()
  } else if (event.key === "Home") {
    event.preventDefault()
    resetWidth()
  }
}

onUnmounted(() => {
  stopResize(false)
})
</script>

<template>
  <div
    data-sidebar="rail"
    data-slot="sidebar-rail"
    :data-resizing="isResizing ? 'true' : undefined"
    role="separator"
    aria-orientation="vertical"
    :aria-valuenow="width"
    :aria-valuemin="minWidth"
    :aria-valuemax="maxWidth"
    aria-label="拖动调整侧边栏宽度（双击恢复默认）"
    title="拖动调整宽度（双击恢复默认）"
    :tabindex="0"
    :class="cn(
      'absolute inset-y-0 z-20 hidden w-3 cursor-col-resize touch-none outline-none select-none md:flex',
      'group-data-[state=collapsed]:hidden',
      'group-data-[side=left]:-right-1.5 group-data-[side=right]:-left-1.5',
      'after:pointer-events-none after:absolute after:inset-y-0 after:left-1/2 after:w-[2px] after:-translate-x-1/2 after:bg-transparent after:transition-colors after:duration-150',
      'hover:after:bg-foreground/20 focus-visible:after:bg-foreground/30 data-[resizing=true]:after:bg-foreground/35',
      props.class,
    )"
    @pointerdown="onPointerDown"
    @dblclick="resetWidth"
    @keydown="onKeydown"
  >
    <slot />
  </div>
</template>
