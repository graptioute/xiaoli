<script setup lang="ts">
import { ref } from 'vue'
import { ArchiveRestoreIcon, ArrowUpIcon, SquareIcon } from '@lucide/vue'
import type { MessageBehavior } from '@/api/types.ts'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from '@/components/ui/input-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useSessionStore } from '@/stores'

const sessionStore = useSessionStore()

const draftText = ref('')
const busyBehavior = ref<'steer' | 'follow_up'>('steer')

function onBehaviorChange(val: unknown): void {
  if (val === 'steer' || val === 'follow_up') {
    busyBehavior.value = val
  }
}

async function handleSend(): Promise<void> {
  const text = draftText.value.trim()
  if (!text || !sessionStore.activeSession) return

  const behavior: MessageBehavior = sessionStore.isActiveSessionBusy ? busyBehavior.value : 'new'
  draftText.value = ''

  try {
    await sessionStore.sendMessage(text, behavior)
  } catch {
    // 错误状态已由 store 写入 error / assistant error part
  }
}

function handleComposerKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) {
    return
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    void handleSend()
  }
}
</script>

<template>
  <footer
    v-if="sessionStore.activeSession"
    class="px-3.5 md:px-5 pb-4 pt-2 bg-background shrink-0"
  >
    <div class="mx-auto max-w-3xl space-y-2">
      <div
        v-if="sessionStore.activeSession.archivedAt"
        class="flex items-center justify-between gap-3 rounded-xl border bg-muted/40 px-4 py-3"
      >
        <span class="text-xs text-muted-foreground">
          该会话已归档，取消归档后可继续发送消息。
        </span>
        <Button
          variant="outline"
          size="sm"
          type="button"
          @click="sessionStore.unarchiveSession(sessionStore.activeSession.id)"
        >
          <ArchiveRestoreIcon />
          <span>取消归档</span>
        </Button>
      </div>

      <template v-else>
      <div v-if="sessionStore.hasActiveQueue" class="flex gap-2">
        <Badge
          v-if="sessionStore.activeQueue.steering.length > 0"
          variant="outline"
          class="border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-400"
        >
          待插话（{{ sessionStore.activeQueue.steering.length }}）
        </Badge>
        <Badge
          v-if="sessionStore.activeQueue.followUp.length > 0"
          variant="outline"
          class="border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-400"
        >
          排队中（{{ sessionStore.activeQueue.followUp.length }}）
        </Badge>
      </div>

      <form @submit.prevent="handleSend()">
        <InputGroup class="rounded-xl bg-card">
          <InputGroupTextarea
            v-model="draftText"
            rows="1"
            class="min-h-11 max-h-44 px-3.5 py-2.5"
            placeholder="输入消息…（Enter 发送，Shift+Enter 换行）"
            @keydown="handleComposerKeydown"
          />

          <InputGroupAddon align="block-end" class="border-t bg-muted/20 py-2 justify-between">
            <div class="flex items-center gap-2 flex-wrap">
              <template v-if="sessionStore.isActiveSessionBusy">
                <span class="text-xs text-muted-foreground">运行中发送方式：</span>
                <Select :model-value="busyBehavior" @update:model-value="onBehaviorChange">
                  <SelectTrigger class="h-7 w-36 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="steer">插话 (steer)</SelectItem>
                    <SelectItem value="follow_up">排队 (follow_up)</SelectItem>
                  </SelectContent>
                </Select>

                <InputGroupButton
                  v-if="draftText.trim()"
                  variant="destructive"
                  size="xs"
                  type="button"
                  @click="sessionStore.abortActiveSession"
                >
                  <SquareIcon class="size-3 fill-current" />
                  <span>停止</span>
                </InputGroupButton>
              </template>
              <span v-else class="text-xs text-muted-foreground">
                Enter 发送 · Shift + Enter 换行
              </span>
            </div>

            <Tooltip
              v-if="
                sessionStore.isActiveSessionBusy &&
                !draftText.trim() &&
                !sessionStore.sendingMessage
              "
            >
              <TooltipTrigger as-child>
                <InputGroupButton
                  variant="destructive"
                  size="icon-sm"
                  type="button"
                  class="ml-auto rounded-lg"
                  aria-label="停止生成"
                  @click="sessionStore.abortActiveSession"
                >
                  <SquareIcon class="size-3.5 fill-current" />
                </InputGroupButton>
              </TooltipTrigger>
              <TooltipContent>停止生成</TooltipContent>
            </Tooltip>

            <Tooltip v-else>
              <TooltipTrigger as-child>
                <InputGroupButton
                  variant="default"
                  size="icon-sm"
                  type="submit"
                  class="ml-auto rounded-lg"
                  :disabled="sessionStore.sendingMessage || !draftText.trim()"
                  aria-label="发送消息"
                >
                  <Spinner v-if="sessionStore.sendingMessage" />
                  <ArrowUpIcon v-else />
                </InputGroupButton>
              </TooltipTrigger>
              <TooltipContent>发送消息</TooltipContent>
            </Tooltip>
          </InputGroupAddon>
        </InputGroup>
      </form>
      </template>
    </div>
  </footer>
</template>
