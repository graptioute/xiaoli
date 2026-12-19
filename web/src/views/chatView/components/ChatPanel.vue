<script setup lang="ts">
import {
  AlertCircleIcon,
  FolderPlusIcon,
  MessageSquarePlusIcon,
  SparklesIcon,
  XIcon,
} from '@lucide/vue'
import type { SseConnectionState } from '@/composables/useSessionEvents.ts'
import ChatComposer from './ChatComposer.vue'
import ChatHeader from './ChatHeader.vue'
import MessageItem from './MessageItem.vue'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@/components/ui/message-scroller'
import { Spinner } from '@/components/ui/spinner'
import { useSessionStore, useUiStore, useWorkspaceStore } from '@/stores'

defineProps<{
  connectionState: SseConnectionState
}>()

const emit = defineEmits<{
  (e: 'reconnect'): void
}>()

const STARTER_PROMPTS = [
  '查看当前工作区目录结构并总结这个项目',
  '帮我检查最近改动的代码有没有潜在问题',
  '运行测试并分析任何失败原因',
]

const workspaceStore = useWorkspaceStore()
const sessionStore = useSessionStore()
const uiStore = useUiStore()

async function handleCreateSession(): Promise<void> {
  try {
    await sessionStore.createSession()
  } catch {
    // 错误状态已由 sessionStore.error 记录
  }
}

function handleStarterPrompt(prompt: string): void {
  void sessionStore.sendMessage(prompt, 'new').catch(() => {
    // 错误状态已由 sessionStore.error 记录
  })
}
</script>

<template>
  <div class="flex flex-1 min-w-0 min-h-0 flex-col overflow-hidden">
    <ChatHeader :connection-state="connectionState" @reconnect="emit('reconnect')" />

    <div v-if="sessionStore.error" class="px-4 md:px-5 pt-3 shrink-0">
      <Alert variant="destructive" class="pr-10">
        <AlertCircleIcon />
        <AlertDescription>{{ sessionStore.error }}</AlertDescription>
        <Button
          variant="ghost"
          size="icon-xs"
          class="absolute top-2.5 right-2.5 text-destructive hover:bg-destructive/10 hover:text-destructive"
          type="button"
          aria-label="关闭提示"
          @click="sessionStore.clearError()"
        >
          <XIcon />
        </Button>
      </Alert>
    </div>

    <div class="flex-1 min-h-0">
      <MessageScrollerProvider
        :key="`${sessionStore.activeSessionId ?? 'no-session'}:${sessionStore.isActiveSessionLoaded ? 'ready' : 'loading'}`"
        auto-scroll
        default-scroll-position="end"
      >
        <MessageScroller>
          <MessageScrollerViewport class="px-3.5 md:px-5 py-5">
            <MessageScrollerContent class="mx-auto w-full max-w-3xl gap-6">
              <div
                v-if="
                  !workspaceStore.loadingWorkspaces && workspaceStore.workspaces.length === 0
                "
                class="max-w-lg mx-auto mt-12 w-full"
              >
                <Empty class="border bg-card shadow-xs">
                  <EmptyHeader>
                    <EmptyMedia variant="icon" class="bg-primary/10 text-primary">
                      <FolderPlusIcon />
                    </EmptyMedia>
                    <EmptyTitle>欢迎使用小荔</EmptyTitle>
                    <EmptyDescription>
                      请先创建一个工作区，用来管理项目代码目录与对话会话。
                    </EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button type="button" @click="uiStore.openCreateWorkspace()">
                      <FolderPlusIcon />
                      <span>新建工作区</span>
                    </Button>
                  </EmptyContent>
                </Empty>
              </div>

              <div
                v-else-if="
                  workspaceStore.activeWorkspaceId &&
                  !sessionStore.activeSession &&
                  !sessionStore.loadingSessions
                "
                class="max-w-lg mx-auto mt-12 w-full"
              >
                <Empty class="border bg-card shadow-xs">
                  <EmptyHeader>
                    <EmptyMedia variant="icon" class="bg-primary/10 text-primary">
                      <MessageSquarePlusIcon />
                    </EmptyMedia>
                    <EmptyTitle>当前工作区还没有会话</EmptyTitle>
                    <EmptyDescription>
                      新建一个会话即可开始向 Agent 提问或下达编码任务。
                    </EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button type="button" @click="handleCreateSession">
                      <MessageSquarePlusIcon />
                      <span>新建会话</span>
                    </Button>
                  </EmptyContent>
                </Empty>
              </div>

              <div
                v-else-if="
                  sessionStore.activeSession &&
                  sessionStore.loadingMessages &&
                  !sessionStore.isActiveSessionLoaded
                "
                class="max-w-xl mx-auto mt-16 flex items-center justify-center gap-2 text-sm text-muted-foreground"
              >
                <Spinner class="text-primary" />
                <span>正在加载历史对话…</span>
              </div>

              <div
                v-else-if="
                  sessionStore.activeSession &&
                  sessionStore.isActiveSessionLoaded &&
                  sessionStore.activeMessages.length === 0
                "
                class="max-w-xl mx-auto mt-12 w-full"
              >
                <Empty class="border bg-card shadow-xs">
                  <EmptyHeader>
                    <EmptyMedia variant="icon" class="bg-primary/10 text-primary">
                      <SparklesIcon />
                    </EmptyMedia>
                    <EmptyTitle>开始新对话</EmptyTitle>
                    <EmptyDescription>
                      你可以直接输入指令，或点击下方示例快速开始：
                    </EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent class="max-w-md w-full">
                    <div class="flex w-full flex-col gap-2">
                      <Button
                        v-for="prompt in STARTER_PROMPTS"
                        :key="prompt"
                        variant="outline"
                        class="justify-start h-auto py-2.5 px-3.5 text-left whitespace-normal font-normal hover:border-primary/40 hover:bg-primary/5"
                        type="button"
                        @click="handleStarterPrompt(prompt)"
                      >
                        {{ prompt }}
                      </Button>
                    </div>
                  </EmptyContent>
                </Empty>
              </div>

              <template v-else>
                <div v-if="sessionStore.activeHasMore" class="flex justify-center">
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    :disabled="sessionStore.loadingOlderMessages"
                    @click="sessionStore.loadOlderMessages()"
                  >
                    <Spinner v-if="sessionStore.loadingOlderMessages" />
                    <span>{{
                      sessionStore.loadingOlderMessages ? '加载中…' : '加载更早消息'
                    }}</span>
                  </Button>
                </div>

                <MessageScrollerItem
                  v-for="msg in sessionStore.activeMessages"
                  :key="msg.id"
                  :message-id="msg.id"
                  :scroll-anchor="msg.role === 'user'"
                >
                  <MessageItem :message="msg" />
                </MessageScrollerItem>
              </template>
            </MessageScrollerContent>
          </MessageScrollerViewport>

          <MessageScrollerButton />
        </MessageScroller>
      </MessageScrollerProvider>
    </div>

    <ChatComposer />
  </div>
</template>
