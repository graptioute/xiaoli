<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArchiveRestoreIcon, SquareIcon } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useSessionStore } from '@/stores'
import MessageComposerBox from './MessageComposerBox.vue'
import QueuedMessagesCard from './QueuedMessagesCard.vue'

const sessionStore = useSessionStore()

const draftText = ref('')

const canSend = computed(() =>
  Boolean(draftText.value.trim() && !sessionStore.sendingMessage),
)

const showStopOnly = computed(
  () => sessionStore.isActiveSessionBusy && !draftText.value.trim() && !sessionStore.sendingMessage,
)

const submitLabel = computed(() =>
  sessionStore.isActiveSessionBusy ? '加入待发送队列' : '发送消息',
)

async function handleSend(): Promise<void> {
  const text = draftText.value.trim()
  if (!text || !sessionStore.activeSession || sessionStore.sendingMessage) return

  if (sessionStore.isActiveSessionBusy) {
    sessionStore.enqueueMessage(text)
    draftText.value = ''
    return
  }

  draftText.value = ''
  try {
    await sessionStore.sendMessage(text, 'new')
  } catch {
    // 错误状态已由 store 写入 error / assistant error part
  }
}
</script>

<template>
  <footer
    v-if="sessionStore.activeSession"
    class="w-full shrink-0 bg-background px-3.5 pb-6 pt-1 md:px-6"
  >
    <div
      v-if="sessionStore.activeSession.archivedAt"
      class="mx-auto flex max-w-3xl items-center justify-between gap-3 rounded-[20px] border border-border/75 bg-muted/45 px-4 py-3"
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

    <div v-else class="space-y-2.5">
      <QueuedMessagesCard />

      <MessageComposerBox
        v-model="draftText"
        placeholder="输入消息…"
        :submitting="sessionStore.sendingMessage"
        :can-submit="canSend"
        :submit-label="submitLabel"
        :hide-submit="showStopOnly"
        @submit="handleSend"
      >
        <template #actions-after>
          <Tooltip v-if="sessionStore.isActiveSessionBusy && !sessionStore.sendingMessage">
            <TooltipTrigger as-child>
              <Button
                variant="ghost"
                size="icon-sm"
                type="button"
                class="size-8 rounded-full bg-muted text-destructive hover:bg-muted/80 hover:text-destructive"
                aria-label="停止生成"
                @click="sessionStore.abortActiveSession"
              >
                <SquareIcon class="size-3.5 fill-current" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>停止生成</TooltipContent>
          </Tooltip>
        </template>
      </MessageComposerBox>
    </div>
  </footer>
</template>
