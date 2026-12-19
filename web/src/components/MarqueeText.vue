<script setup lang="ts">
import type { HTMLAttributes } from 'vue'
import { useResizeObserver } from '@vueuse/core'
import { cn } from 'cn'
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'

const props = withDefaults(
  defineProps<{
    text: string
    active?: boolean
    speed?: number
    dwellMs?: number
    delayMs?: number
    leadingInset?: boolean
    class?: HTMLAttributes['class']
  }>(),
  {
    active: false,
    speed: 36,
    dwellMs: 200,
    delayMs: 120,
    leadingInset: true,
  },
)

const viewportRef = ref<HTMLElement | null>(null)
const singleRef = ref<HTMLElement | null>(null)

const isScrolling = ref(false)
const reachedEnd = ref(false)
const scrollDistance = ref(0)
const measuredContentWidth = ref(0)
const durationSec = ref(2.5)

let dwellTimer: ReturnType<typeof setTimeout> | null = null

function clearDwellTimer(): void {
  if (dwellTimer !== null) {
    clearTimeout(dwellTimer)
    dwellTimer = null
  }
}

function reset(): void {
  clearDwellTimer()
  isScrolling.value = false
  reachedEnd.value = false
}

function measureAndStart(): void {
  if (!props.active || isScrolling.value) return
  const el = singleRef.value
  if (!el) return

  const contentWidth = el.scrollWidth
  const containerWidth = el.clientWidth
  const overflow = contentWidth - containerWidth
  if (overflow > 1) {
    const distance = overflow + 4
    measuredContentWidth.value = contentWidth
    scrollDistance.value = distance
    durationSec.value = Math.max(0.8, distance / props.speed)
    reachedEnd.value = false
    isScrolling.value = true
  }
}

function scheduleMeasure(): void {
  clearDwellTimer()
  dwellTimer = setTimeout(() => {
    dwellTimer = null
    measureAndStart()
  }, props.dwellMs)
}

watch(
  () => props.active,
  (nextActive) => {
    if (nextActive) {
      scheduleMeasure()
    } else {
      reset()
    }
  },
  { immediate: true },
)

watch(
  () => props.text,
  () => {
    reset()
    if (props.active) {
      void nextTick(() => {
        scheduleMeasure()
      })
    }
  },
)

useResizeObserver(viewportRef, () => {
  if (!props.active) return
  const viewport = viewportRef.value
  if (!viewport) return

  if (isScrolling.value) {
    if (viewport.clientWidth >= measuredContentWidth.value - 1) {
      isScrolling.value = false
      reachedEnd.value = false
    }
  } else if (dwellTimer === null) {
    scheduleMeasure()
  }
})

onUnmounted(() => {
  clearDwellTimer()
})

const trackStyle = computed(() => ({
  '--marquee-distance': `-${scrollDistance.value}px`,
  '--marquee-duration': `${durationSec.value}s`,
  '--marquee-delay': `${props.delayMs}ms`,
}))
</script>

<template>
  <span
    ref="viewportRef"
    :class="
      cn(
        'block min-w-0 flex-1 overflow-hidden',
        isScrolling && (reachedEnd ? 'marquee-mask-left' : 'marquee-mask'),
        isScrolling && (leadingInset ? '-ml-2' : '-ml-1'),
        props.class,
      )
    "
  >
    <span
      v-if="isScrolling"
      :class="cn('marquee-track inline-flex whitespace-nowrap', leadingInset ? 'pl-2' : 'pl-1')"
      :style="trackStyle"
      @animationend="reachedEnd = true"
    >
      <span class="shrink-0">{{ text }}</span>
    </span>
    <span v-else ref="singleRef" class="block truncate">{{ text }}</span>
  </span>
</template>
