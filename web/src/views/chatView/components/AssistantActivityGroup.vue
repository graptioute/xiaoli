<script setup lang="ts">
import { computed, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { ChevronDownIcon } from '@lucide/vue'
import type { ToolCallPart } from '@/api/types.ts'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import AssistantActivityStep from './AssistantActivityStep.vue'
import {
  type ActivityPart,
  extractToolSummary,
  formatSecondsDuration,
  getToolMeta,
  previewSingleLine,
  stepKey,
} from './activityFormatting.ts'

export type { ActivityPart } from './activityFormatting.ts'

const props = withDefaults(
  defineProps<{
    parts: ActivityPart[]
    active: boolean
    hasFollowingContent?: boolean
  }>(),
  {
    hasFollowingContent: false,
  },
)

const isOpen = ref(false)
const expandedSteps = ref<Record<string, boolean>>({})

const startedAt = ref<number | null>(props.active ? Date.now() : null)
const elapsedSeconds = ref<number | null>(null)

const listEl = useTemplateRef<HTMLElement>('list')
const canScrollTop = ref(false)
const canScrollBottom = ref(false)
const pinnedToBottom = ref(true)

const SCROLL_BOTTOM_PIN_THRESHOLD = 24

let scrollSyncRaf: number | null = null
let pendingScrollToBottom = false

onUnmounted(() => {
  if (scrollSyncRaf !== null && typeof window !== 'undefined') {
    window.cancelAnimationFrame(scrollSyncRaf)
    scrollSyncRaf = null
  }
})

function toggleStep(key: string): void {
  expandedSteps.value = {
    ...expandedSteps.value,
    [key]: !expandedSteps.value[key],
  }
  scheduleScrollSync(false)
}

const toolActionPhrases = computed(() => {
  const seen = new Set<string>()
  const phrases: string[] = []
  for (const part of props.parts) {
    if (part.type === 'tool') {
      const phrase = getToolMeta(part.name).categoryPhrase
      if (!seen.has(phrase)) {
        seen.add(phrase)
        phrases.push(phrase)
      }
    }
  }
  return phrases
})

const hasToolParts = computed(() => props.parts.some((p) => p.type === 'tool'))

const headerTitle = computed(() => {
  const actions = toolActionPhrases.value
  const last = props.parts[props.parts.length - 1]

  if (props.active) {
    const runningTool = [...props.parts]
      .reverse()
      .find((p): p is ToolCallPart => p.type === 'tool' && p.status === 'running')

    let currentPhrase: string
    if (runningTool) {
      currentPhrase = getToolMeta(runningTool.name).runningPhrase
    } else if (last?.type === 'thinking') {
      currentPhrase = hasToolParts.value ? '正在思考下一步' : '正在思考'
    } else {
      currentPhrase = hasToolParts.value ? '正在处理' : '正在思考'
    }

    if (actions.length === 0) return currentPhrase
    return `${actions.join('、')}，${currentPhrase}`
  }

  if (elapsedSeconds.value !== null) {
    const dur = formatSecondsDuration(elapsedSeconds.value)
    if (!hasToolParts.value) return `已完成思考 · 耗时 ${dur}`
    return actions.length > 0
      ? `已完成 · 耗时 ${dur} · ${actions.join('、')}`
      : `已完成 · 耗时 ${dur}`
  }

  if (!hasToolParts.value) return '已完成思考'
  return actions.length > 0
    ? `已执行 ${props.parts.length} 步 · ${actions.join('、')}`
    : `已执行 ${props.parts.length} 步`
})

const headerPreviewText = computed(() => {
  const last = props.parts[props.parts.length - 1]
  if (!last) return ''
  if (last.type === 'thinking') {
    return previewSingleLine(last.text)
  }
  return extractToolSummary(last).text
})

function updateScrollShadows(): void {
  const el = listEl.value
  if (!el) {
    canScrollTop.value = false
    canScrollBottom.value = false
    return
  }
  const { scrollTop, scrollHeight, clientHeight } = el
  canScrollTop.value = scrollTop > 2
  canScrollBottom.value = scrollHeight - scrollTop - clientHeight > 2
}

function handleListScroll(): void {
  const el = listEl.value
  if (!el) return
  const { scrollTop, scrollHeight, clientHeight } = el
  const distanceToBottom = scrollHeight - scrollTop - clientHeight
  pinnedToBottom.value = distanceToBottom <= SCROLL_BOTTOM_PIN_THRESHOLD
  canScrollTop.value = scrollTop > 2
  canScrollBottom.value = distanceToBottom > 2
}

function scrollToBottom(): void {
  const el = listEl.value
  if (!el) return
  const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
  if (Math.abs(el.scrollTop - maxScroll) > 1) {
    el.scrollTop = maxScroll
  }
  canScrollTop.value = maxScroll > 2
  canScrollBottom.value = false
}

function flushScrollSync(): void {
  scrollSyncRaf = null
  const toBottom = pendingScrollToBottom
  pendingScrollToBottom = false
  if (!isOpen.value) return
  if (toBottom) {
    scrollToBottom()
  } else {
    updateScrollShadows()
  }
}

function scheduleScrollSync(toBottom: boolean): void {
  if (toBottom) {
    pendingScrollToBottom = true
  }
  if (scrollSyncRaf !== null) return
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
    flushScrollSync()
    return
  }
  scrollSyncRaf = window.requestAnimationFrame(flushScrollSync)
}

function handleOpenChange(next: boolean): void {
  isOpen.value = next
  if (next) {
    scheduleScrollSync(props.active && pinnedToBottom.value)
  }
}

watch(
  () => props.active,
  (active, wasActive) => {
    if (active && !wasActive) {
      startedAt.value = Date.now()
      elapsedSeconds.value = null
      if (isOpen.value) {
        pinnedToBottom.value = true
        scheduleScrollSync(true)
      }
    } else if (!active && wasActive) {
      if (startedAt.value !== null) {
        elapsedSeconds.value = Math.max(1, Math.round((Date.now() - startedAt.value) / 1000))
      }
    }
  }
)

const expandedLastThinkingLength = computed(() => {
  if (!isOpen.value) return 0
  const lastIdx = props.parts.length - 1
  if (lastIdx < 0) return 0
  const last = props.parts[lastIdx]
  if (last?.type !== 'thinking') return 0
  return expandedSteps.value[stepKey(last, lastIdx)] ? last.text.length : 0
})

watch(
  () => [props.parts.length, expandedLastThinkingLength.value],
  () => {
    if (!isOpen.value) return
    scheduleScrollSync(props.active && pinnedToBottom.value)
  },
)
</script>

<template>
  <Collapsible
    :open="isOpen"
    :class="[
      'w-full min-w-0',
      hasFollowingContent ? 'border-b border-border/50 pb-2.5' : '',
    ]"
    @update:open="handleOpenChange"
  >
    <CollapsibleTrigger
      class="group flex w-full min-w-0 items-center gap-1.5 py-0.5 text-left text-[13px] leading-5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none"
    >
      <span class="flex size-4 shrink-0 items-center justify-center">
        <ChevronDownIcon
          class="size-3.5 transition-transform duration-150"
          :class="isOpen ? 'rotate-180' : ''"
        />
      </span>
      <span
        class="shrink-0 truncate max-w-[70%]"
        :class="active ? 'shimmer font-medium' : ''"
      >
        {{ headerTitle }}
      </span>
      <template v-if="headerPreviewText">
        <span class="shrink-0 text-muted-foreground/45">·</span>
        <span class="min-w-0 flex-1 truncate text-muted-foreground/70">
          {{ headerPreviewText }}
        </span>
      </template>
    </CollapsibleTrigger>

    <CollapsibleContent>
      <div class="relative mt-1">
        <div
          v-show="canScrollTop"
          aria-hidden="true"
          class="pointer-events-none absolute inset-x-0 top-0 z-10 h-6 bg-gradient-to-b from-background via-background/80 to-transparent"
        />

        <div
          ref="list"
          class="max-h-72 overflow-y-auto scrollbar-thin space-y-0.5 pr-1"
          @scroll="handleListScroll"
        >
          <AssistantActivityStep
            v-for="(part, idx) in isOpen ? parts : []"
            :key="stepKey(part, idx)"
            :part="part"
            :step-key="stepKey(part, idx)"
            :is-active="part.type === 'thinking' ? active && idx === parts.length - 1 : active && part.status === 'running'"
            :is-expanded="Boolean(expandedSteps[stepKey(part, idx)])"
            @toggle="toggleStep"
          />
        </div>

        <div
          v-show="canScrollBottom"
          aria-hidden="true"
          class="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-6 bg-gradient-to-t from-background via-background/80 to-transparent"
        />
      </div>
    </CollapsibleContent>
  </Collapsible>
</template>
