<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import {
  AlertCircleIcon,
  BrainIcon,
  CheckCircle2Icon,
  CheckIcon,
  CopyIcon,
  XCircleIcon,
} from '@lucide/vue'
import type { ChatMessage } from '@/api/types.ts'
import MarkdownCodeBlock from '@/components/MarkdownCodeBlock.vue'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { Button } from '@/components/ui/button'
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from '@/components/ui/code-block'
import {
  Message,
  MessageAvatar,
  MessageContent,
  MessageFooter,
} from '@/components/ui/message'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace'
import { parseMarkdownBlocks } from '@/utils/markdown.ts'

const props = defineProps<{
  message: ChatMessage
}>()

const copied = ref(false)
let copyTimer: ReturnType<typeof setTimeout> | null = null

onUnmounted(() => {
  if (copyTimer !== null) {
    clearTimeout(copyTimer)
  }
})

function behaviorLabel(behavior: ChatMessage['behavior']): string {
  if (behavior === 'steer') return '插话'
  if (behavior === 'follow_up') return '排队'
  return ''
}

function isPartStreaming(index: number): boolean {
  return Boolean(props.message.streaming) && index === (props.message.parts?.length ?? 0) - 1
}

function hasPayload(value: unknown): boolean {
  return value !== null && value !== undefined && value !== ''
}

function formatJson(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function formatToolResult(value: unknown, isError: boolean): string {
  const formatted = formatJson(value)
  if (!formatted && isError) return '工具执行失败'
  return formatted
}

const fullAssistantText = computed(() =>
  (props.message.parts ?? [])
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('\n\n')
    .trim(),
)

function copyAssistantText(): void {
  if (!fullAssistantText.value) return
  void navigator.clipboard?.writeText(fullAssistantText.value).then(() => {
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
  <Message :align="message.role === 'user' ? 'end' : 'start'">
    <template v-if="message.role === 'user'">
      <MessageContent>
        <Bubble align="end" variant="tinted">
          <BubbleContent class="space-y-1">
            <Badge v-if="behaviorLabel(message.behavior)" class="text-[10px] px-1.5 py-0">
              {{ behaviorLabel(message.behavior) }}
            </Badge>
            <div class="whitespace-pre-wrap break-words">{{ message.text }}</div>
          </BubbleContent>
        </Bubble>
      </MessageContent>
    </template>

    <template v-else>
      <MessageAvatar class="size-7 self-start mt-0.5 border bg-secondary">
        <Avatar class="size-7">
          <AvatarFallback class="bg-secondary text-primary font-bold">荔</AvatarFallback>
        </Avatar>
      </MessageAvatar>

      <MessageContent>
        <Bubble variant="ghost" class="w-full max-w-full">
          <BubbleContent class="w-full space-y-2.5">
            <template v-for="(part, idx) in message.parts ?? []" :key="idx">
              <Trace v-if="part.type === 'thinking'">
                <TraceCollapsible :default-open="isPartStreaming(idx)">
                  <TraceCollapsibleTrigger>
                    <TraceLine :status="isPartStreaming(idx) ? 'running' : undefined">
                      <TraceIcon>
                        <BrainIcon />
                      </TraceIcon>
                      <TraceTitle>{{ isPartStreaming(idx) ? '正在思考…' : '思考过程' }}</TraceTitle>
                    </TraceLine>
                  </TraceCollapsibleTrigger>
                  <TraceCollapsibleContent>
                    <pre class="font-mono text-xs whitespace-pre-wrap break-words">{{ part.text }}</pre>
                  </TraceCollapsibleContent>
                </TraceCollapsible>
              </Trace>

              <Trace v-else-if="part.type === 'tool'">
                <TraceCollapsible>
                  <TraceCollapsibleTrigger>
                    <TraceLine
                      :status="
                        part.status === 'running'
                          ? 'running'
                          : part.status === 'error'
                            ? 'error'
                            : undefined
                      "
                    >
                      <TraceIcon>
                        <Spinner v-if="part.status === 'running'" class="text-primary" />
                        <XCircleIcon v-else-if="part.status === 'error'" class="text-destructive" />
                        <CheckCircle2Icon v-else class="text-emerald-600" />
                      </TraceIcon>
                      <TraceTitle class="font-mono">{{ part.name }}</TraceTitle>
                      <TraceDescription v-if="part.durationMs !== null">
                        {{ part.durationMs }}ms
                      </TraceDescription>
                    </TraceLine>
                  </TraceCollapsibleTrigger>

                  <TraceCollapsibleContent class="space-y-2.5">
                    <CodeBlock v-if="hasPayload(part.args)" size="sm">
                      <CodeBlockHeader>
                        <CodeBlockTitle>参数</CodeBlockTitle>
                        <CodeBlockActions>
                          <CodeBlockCopyButton :value="formatJson(part.args)" />
                        </CodeBlockActions>
                      </CodeBlockHeader>
                      <CodeBlockContent wrap>{{ formatJson(part.args) }}</CodeBlockContent>
                    </CodeBlock>

                    <CodeBlock
                      v-if="hasPayload(part.result) || part.status === 'error'"
                      size="sm"
                      :variant="part.status === 'error' ? 'destructive' : 'default'"
                    >
                      <CodeBlockHeader>
                        <CodeBlockTitle>{{ part.status === 'error' ? '错误' : '结果' }}</CodeBlockTitle>
                        <CodeBlockActions>
                          <CodeBlockCopyButton
                            :value="formatToolResult(part.result, part.status === 'error')"
                          />
                        </CodeBlockActions>
                      </CodeBlockHeader>
                      <CodeBlockContent wrap>{{
                        formatToolResult(part.result, part.status === 'error')
                      }}</CodeBlockContent>
                    </CodeBlock>
                  </TraceCollapsibleContent>
                </TraceCollapsible>
              </Trace>

              <div v-else-if="part.type === 'text'" class="space-y-2">
                <template
                  v-for="(block, blockIdx) in parseMarkdownBlocks(part.text)"
                  :key="blockIdx"
                >
                  <div
                    v-if="block.type === 'html'"
                    class="md-body"
                    v-html="block.html"
                  />
                  <MarkdownCodeBlock
                    v-else
                    :code="block.code"
                    :lang="block.lang"
                  />
                </template>
              </div>

              <Alert v-else-if="part.type === 'error'" variant="destructive">
                <AlertCircleIcon />
                <AlertDescription>{{ part.message }}</AlertDescription>
              </Alert>
            </template>

            <div v-if="message.streaming" class="flex items-center gap-2 pt-0.5">
              <span
                v-if="!message.parts || message.parts.length === 0"
                class="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
              >
                <Spinner class="size-3.5 text-primary" />
                <span>正在思考…</span>
              </span>
              <span v-else class="streaming-cursor" />
            </div>
          </BubbleContent>
        </Bubble>

        <MessageFooter
          v-if="message.aborted || (!message.streaming && fullAssistantText)"
          class="px-0 gap-2"
        >
          <Badge
            v-if="message.aborted"
            variant="outline"
            class="border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-400"
          >
            已停止生成
          </Badge>

          <Tooltip v-if="!message.streaming && fullAssistantText">
            <TooltipTrigger as-child>
              <Button
                variant="ghost"
                size="icon-xs"
                type="button"
                :aria-label="copied ? '已复制' : '复制回复'"
                @click="copyAssistantText"
              >
                <CheckIcon v-if="copied" class="text-emerald-600" />
                <CopyIcon v-else />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{{ copied ? '已复制' : '复制完整回复' }}</TooltipContent>
          </Tooltip>
        </MessageFooter>
      </MessageContent>
    </template>
  </Message>
</template>
