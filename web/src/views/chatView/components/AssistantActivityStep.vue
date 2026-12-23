<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import {
  BrainIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  XCircleIcon,
} from '@lucide/vue'
import { Spinner } from '@/components/ui/spinner'
import { useWorkspaceStore } from '@/stores'
import {
  type ActivityPart,
  asArgsRecord,
  extractToolSummary,
  formatDuration,
  formatToolHeaderTokens,
  formatToolResult,
  getToolMeta,
  previewSingleLine,
  tokenClass,
} from './activityFormatting.ts'

const props = defineProps<{
  part: ActivityPart
  stepKey: string
  isActive: boolean
  isExpanded: boolean
}>()

const emit = defineEmits<{
  toggle: [key: string]
}>()

const workspaceStore = useWorkspaceStore()

const copied = ref(false)
let copyTimer: ReturnType<typeof setTimeout> | null = null

onUnmounted(() => {
  if (copyTimer !== null) {
    clearTimeout(copyTimer)
    copyTimer = null
  }
})

const thinkingPreview = computed(() =>
  props.part.type === 'thinking' ? previewSingleLine(props.part.text) : '',
)

const parsedArgs = computed(() =>
  props.part.type === 'tool' ? asArgsRecord(props.part.args) : null,
)

const toolMeta = computed(() =>
  props.part.type === 'tool' ? getToolMeta(props.part.name) : null,
)

const toolSummary = computed(() =>
  props.part.type === 'tool'
    ? extractToolSummary(props.part, parsedArgs.value)
    : { text: '', isPath: false },
)

const durationText = computed(() =>
  props.part.type === 'tool' && props.part.durationMs !== null
    ? formatDuration(props.part.durationMs)
    : '',
)

const toolHeader = computed(() =>
  props.isExpanded && props.part.type === 'tool'
    ? formatToolHeaderTokens(props.part, parsedArgs.value, workspaceStore.activeWorkspace?.name)
    : null,
)

const toolResultText = computed(() =>
  props.isExpanded && props.part.type === 'tool'
    ? formatToolResult(props.part.result, props.part.status === 'error')
    : '',
)

function copyText(text: string): void {
  if (!text) return
  void navigator.clipboard?.writeText(text).then(() => {
    copied.value = true
    if (copyTimer !== null) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copied.value = false
      copyTimer = null
    }, 1500)
  })
}
</script>

<template>
  <div class="min-w-0">
    <button
      type="button"
      class="group/step flex w-full min-w-0 items-center gap-1.5 rounded-sm py-0.5 text-left text-[13px] leading-6 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none"
      :aria-expanded="isExpanded"
      @click="emit('toggle', stepKey)"
    >
      <span class="flex size-4 shrink-0 items-center justify-center">
        <ChevronDownIcon
          v-if="isExpanded"
          class="size-3.5 text-muted-foreground"
        />
        <Spinner
          v-else-if="part.type === 'tool' && part.status === 'running'"
          class="size-3.5 text-muted-foreground"
        />
        <template v-else-if="part.type === 'tool' && part.status === 'error'">
          <XCircleIcon class="size-3.5 text-destructive/80 group-hover/step:hidden" />
          <ChevronRightIcon class="hidden size-3.5 group-hover/step:block" />
        </template>
        <template v-else>
          <BrainIcon
            v-if="part.type === 'thinking'"
            class="size-3.5 text-muted-foreground/75 group-hover/step:hidden"
          />
          <component
            :is="toolMeta.icon"
            v-else-if="toolMeta"
            class="size-3.5 text-muted-foreground/75 group-hover/step:hidden"
          />
          <ChevronRightIcon class="hidden size-3.5 group-hover/step:block" />
        </template>
      </span>

      <template v-if="part.type === 'thinking'">
        <span
          class="shrink-0"
          :class="isActive ? 'shimmer font-medium' : ''"
        >
          思考
        </span>
        <template v-if="thinkingPreview">
          <span class="shrink-0 text-muted-foreground/45">·</span>
          <span class="min-w-0 flex-1 truncate text-muted-foreground/75">
            {{ thinkingPreview }}
          </span>
        </template>
      </template>

      <template v-else-if="toolMeta">
        <span
          class="shrink-0"
          :class="
            part.status === 'error'
              ? 'text-destructive/85'
              : isActive
                ? 'shimmer font-medium'
                : ''
          "
        >
          {{ toolMeta.label }}
        </span>
        <template v-if="toolSummary.text">
          <span class="shrink-0 text-muted-foreground/45">·</span>
          <span
            class="min-w-0 flex-1 truncate text-muted-foreground/80"
            :class="
              toolSummary.isPath
                ? 'underline decoration-muted-foreground/30 underline-offset-2'
                : ''
            "
          >
            {{ toolSummary.text }}
          </span>
        </template>
        <span
          v-if="durationText"
          class="ml-auto shrink-0 pl-2 text-[11px] tabular-nums text-muted-foreground/55"
        >
          {{ durationText }}
        </span>
      </template>
    </button>

    <div
      v-if="isExpanded && part.type === 'thinking'"
      class="ml-6 mt-1 mb-2 border-l-2 border-border/70 pl-3 py-0.5 text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap break-words"
    >
      {{ part.text }}
    </div>

    <div
      v-else-if="isExpanded && part.type === 'tool' && toolHeader"
      class="group/tool-card ml-5 mt-1.5 mb-2.5 overflow-hidden rounded-xl border border-border/80 bg-background shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
    >
      <div class="flex items-start gap-2.5 px-3.5 py-2.5">
        <div class="flex min-w-0 flex-1 items-start gap-2 font-mono text-[12.5px] leading-5">
          <span class="shrink-0 select-none text-muted-foreground">
            {{ toolHeader.prefix }}
          </span>
          <span class="min-w-0 flex-1 whitespace-pre-wrap break-all">
            <span
              v-for="(tok, tIdx) in toolHeader.tokens"
              :key="tIdx"
              :class="tokenClass(tok.kind)"
            >{{ tok.text }}</span>
          </span>
        </div>

        <button
          v-if="toolResultText"
          type="button"
          class="mt-0.5 shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover/tool-card:opacity-100 focus-visible:opacity-100"
          :class="copied ? 'opacity-100' : ''"
          :aria-label="copied ? '已复制' : '复制结果'"
          @click.stop="copyText(toolResultText)"
        >
          <CheckIcon
            v-if="copied"
            class="size-3.5 text-emerald-600"
          />
          <CopyIcon v-else class="size-3.5" />
        </button>
      </div>

      <div
        v-if="toolResultText || part.status === 'running'"
        class="border-t border-border/60 bg-background"
      >
        <pre
          v-if="toolResultText"
          class="max-h-72 overflow-y-auto scrollbar-thin px-3.5 py-2.5 font-mono text-[12.5px] leading-5 whitespace-pre-wrap break-words"
          :class="part.status === 'error' ? 'text-destructive' : 'text-foreground'"
        >{{ toolResultText }}</pre>

        <div
          v-else
          class="px-3.5 py-2.5 font-mono text-xs text-muted-foreground/70"
        >
          正在执行中…
        </div>
      </div>
    </div>
  </div>
</template>
