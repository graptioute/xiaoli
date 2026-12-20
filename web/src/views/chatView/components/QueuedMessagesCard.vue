<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  PencilIcon,
  Trash2Icon,
  XIcon,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useSessionStore, type QueuedMessageItem } from '@/stores'

const sessionStore = useSessionStore()

const isOpen = ref(true)
const editingId = ref<string | null>(null)
const editingText = ref('')

watch(
  () => sessionStore.activePendingQueue.length,
  (nextLen, prevLen) => {
    if (nextLen > prevLen) {
      isOpen.value = true
    }
  },
)

watch(
  () => sessionStore.activePendingQueue,
  (list) => {
    if (editingId.value && !list.some((item) => item.id === editingId.value)) {
      editingId.value = null
      editingText.value = ''
    }
  },
)

function startEdit(item: QueuedMessageItem): void {
  editingId.value = item.id
  editingText.value = item.text
  void nextTick(() => {
    const input = document.querySelector<HTMLInputElement>('[data-queue-edit-input]')
    input?.focus()
    input?.select()
  })
}

function cancelEdit(): void {
  editingId.value = null
  editingText.value = ''
}

function saveEdit(itemId: string): void {
  const trimmed = editingText.value.trim()
  if (!trimmed) {
    cancelEdit()
    return
  }
  sessionStore.updateQueuedMessage(itemId, trimmed)
  editingId.value = null
  editingText.value = ''
}

function handleEditKeydown(event: KeyboardEvent, itemId: string): void {
  if (event.isComposing || event.keyCode === 229) {
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    saveEdit(itemId)
  } else if (event.key === 'Escape') {
    event.preventDefault()
    cancelEdit()
  }
}

function handleSendNow(itemId: string): void {
  void sessionStore.sendQueuedNow(itemId).catch(() => {
    // 错误已写入 sessionStore.error
  })
}
</script>

<template>
  <Collapsible
    v-if="sessionStore.activePendingQueue.length > 0"
    v-model:open="isOpen"
    class="mx-auto w-full max-w-3xl overflow-hidden rounded-[20px] border border-border/75 bg-background shadow-[0_2px_12px_-4px_rgba(0,0,0,0.05)]"
  >
    <CollapsibleTrigger
      class="flex w-full cursor-pointer items-center justify-between gap-2 px-4 py-3 text-left transition-colors hover:bg-muted/25"
    >
      <div class="flex min-w-0 items-center gap-2">
        <span class="shrink-0 text-sm font-medium text-foreground">待发送消息</span>
        <span
          class="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-muted px-1.5 text-xs font-medium text-muted-foreground tabular-nums"
        >
          {{ sessionStore.activePendingQueue.length }}
        </span>
        <span class="truncate text-xs text-muted-foreground">
          {{
            sessionStore.isActiveSessionBusy
              ? '将在 Agent 完成当前工作后发送'
              : '点击右侧箭头立即发送'
          }}
        </span>
      </div>

      <ChevronDownIcon
        class="size-4 shrink-0 text-muted-foreground transition-transform duration-200"
        :class="isOpen ? 'rotate-0' : '-rotate-90'"
      />
    </CollapsibleTrigger>

    <CollapsibleContent>
      <div class="divide-y divide-border/50 pb-1.5">
        <div
          v-for="item in sessionStore.activePendingQueue"
          :key="item.id"
          class="flex items-center justify-between gap-3 px-4 py-2"
        >
          <template v-if="editingId === item.id">
            <Input
              v-model="editingText"
              data-queue-edit-input
              type="text"
              class="h-8 min-w-0 flex-1 rounded-lg border-border/80 bg-background px-2.5 text-sm shadow-none focus-visible:border-foreground/30 focus-visible:ring-0"
              @keydown="handleEditKeydown($event, item.id)"
            />
            <div class="flex shrink-0 items-center gap-0.5">
              <Tooltip>
                <TooltipTrigger as-child>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    type="button"
                    class="size-7 rounded-md text-muted-foreground hover:text-foreground"
                    aria-label="保存修改"
                    @click="saveEdit(item.id)"
                  >
                    <CheckIcon class="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>保存</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger as-child>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    type="button"
                    class="size-7 rounded-md text-muted-foreground hover:text-foreground"
                    aria-label="取消编辑"
                    @click="cancelEdit"
                  >
                    <XIcon class="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>取消</TooltipContent>
              </Tooltip>
            </div>
          </template>

          <template v-else>
            <p class="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm text-foreground line-clamp-3">
              {{ item.text }}
            </p>
            <div class="flex shrink-0 items-center gap-0.5">
              <Tooltip>
                <TooltipTrigger as-child>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    type="button"
                    class="size-7 rounded-md text-muted-foreground hover:text-foreground"
                    :aria-label="sessionStore.isActiveSessionBusy ? '立即插话发送' : '立即发送'"
                    @click="handleSendNow(item.id)"
                  >
                    <ArrowRightIcon class="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {{ sessionStore.isActiveSessionBusy ? '立即插话发送' : '立即发送' }}
                </TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger as-child>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    type="button"
                    class="size-7 rounded-md text-muted-foreground hover:text-foreground"
                    aria-label="编辑"
                    @click="startEdit(item)"
                  >
                    <PencilIcon class="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>编辑</TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger as-child>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    type="button"
                    class="size-7 rounded-md text-muted-foreground hover:text-destructive"
                    aria-label="删除"
                    @click="sessionStore.removeQueuedMessage(item.id)"
                  >
                    <Trash2Icon class="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>删除</TooltipContent>
              </Tooltip>
            </div>
          </template>
        </div>
      </div>
    </CollapsibleContent>
  </Collapsible>
</template>
