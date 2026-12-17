<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  AlertCircleIcon,
  ArrowUpIcon,
  FolderPlusIcon,
  Loader2Icon,
  MenuIcon,
  MessageSquarePlusIcon,
  RefreshCwIcon,
  SparklesIcon,
  SquareIcon,
  WifiIcon,
  WifiOffIcon,
  XIcon,
} from '@lucide/vue'
import type { MessageBehavior } from '@/api/types.ts'
import type { CreateWorkspaceInput } from '@/api/workspaces.ts'
import ChangePasswordModal from '@/components/ChangePasswordModal.vue'
import CreateWorkspaceModal from '@/components/CreateWorkspaceModal.vue'
import MessageItem from '@/components/MessageItem.vue'
import SidebarPanel from '@/components/SidebarPanel.vue'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from '@/components/ui/input-group'
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@/components/ui/message-scroller'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useAuth } from '@/composables/useAuth.ts'
import { useChatStore } from '@/composables/useChatStore.ts'
import { useSessionEvents } from '@/composables/useSessionEvents.ts'

const STARTER_PROMPTS = [
  '查看当前工作区目录结构并总结这个项目',
  '帮我检查最近改动的代码有没有潜在问题',
  '运行测试并分析任何失败原因',
]

const router = useRouter()
const auth = useAuth()
const store = useChatStore()

const mobileSidebarOpen = ref(false)
const createWorkspaceOpen = ref(false)
const creatingWorkspace = ref(false)
const createWorkspaceError = ref<string | null>(null)
const changePasswordOpen = ref(false)

const draftText = ref('')
const busyBehavior = ref<'steer' | 'follow_up'>('steer')

const forcedPasswordChange = computed(() => Boolean(auth.user.value?.mustChangePassword))
const passwordModalVisible = computed(
  () => forcedPasswordChange.value || changePasswordOpen.value,
)

const isSessionBusy = computed(() => {
  const status = store.activeSession.value?.status
  return status === 'running' || status === 'starting'
})

const hasQueue = computed(
  () => store.activeQueue.value.steering.length > 0 || store.activeQueue.value.followUp.length > 0,
)

const { connectionState, reconnect } = useSessionEvents(store.activeSessionId, {
  onSnapshot: store.handleSnapshot,
  onStatus: store.handleStatus,
  onAssistantDelta: store.handleAssistantDelta,
  onThinkingDelta: store.handleThinkingDelta,
  onToolStart: store.handleToolStart,
  onToolUpdate: store.handleToolUpdate,
  onToolEnd: store.handleToolEnd,
  onQueue: store.handleQueue,
  onTitle: store.handleTitle,
  onError: store.handleError,
  onDone: store.handleDone,
})

const connectionLabel = computed(() => {
  switch (connectionState.value) {
    case 'open':
      return '实时连接'
    case 'connecting':
      return '连接中'
    case 'reconnecting':
      return '重连中'
    case 'error':
      return '连接中断'
    default:
      return '未连接'
  }
})

const connectionVariant = computed(() => {
  switch (connectionState.value) {
    case 'open':
      return 'success' as const
    case 'reconnecting':
      return 'warning' as const
    case 'error':
      return 'destructive' as const
    default:
      return 'outline' as const
  }
})

const sessionStatusLabel = computed(() => {
  switch (store.activeSession.value?.status) {
    case 'starting':
      return '启动中'
    case 'running':
      return '运行中'
    case 'failed':
      return '异常'
    case 'interrupted':
      return '已中断'
    case 'idle':
      return '就绪'
    default:
      return store.activeSession.value?.status ?? ''
  }
})

function statusDotClass(status: string | undefined): string {
  if (status === 'running' || status === 'starting') return 'bg-primary animate-pulse'
  if (status === 'failed' || status === 'interrupted') return 'bg-destructive'
  return 'bg-emerald-500'
}

function onBehaviorChange(val: unknown): void {
  if (val === 'steer' || val === 'follow_up') {
    busyBehavior.value = val
  }
}

onMounted(async () => {
  if (auth.user.value) {
    store.setUserContext(auth.user.value.id)
    await store.loadWorkspaces()
  }
})

function openCreateWorkspace(): void {
  createWorkspaceError.value = null
  createWorkspaceOpen.value = true
}

async function handleCreateWorkspace(input: CreateWorkspaceInput): Promise<void> {
  creatingWorkspace.value = true
  createWorkspaceError.value = null
  try {
    await store.createWorkspace(input)
    createWorkspaceOpen.value = false
  } catch (err) {
    createWorkspaceError.value = err instanceof Error ? err.message : '创建工作区失败'
  } finally {
    creatingWorkspace.value = false
  }
}

async function handleCreateSession(): Promise<void> {
  try {
    await store.createSession()
  } catch (err) {
    store.chatError.value = err instanceof Error ? err.message : '创建会话失败'
  }
}

async function handleSend(textOverride?: string): Promise<void> {
  const text = (textOverride ?? draftText.value).trim()
  if (!text || !store.activeSession.value) return

  const behavior: MessageBehavior = isSessionBusy.value ? busyBehavior.value : 'new'

  if (!textOverride) {
    draftText.value = ''
  }

  try {
    await store.sendMessage(text, behavior)
  } catch {
    // 错误状态已由 store 写入 chatError / assistant error part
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

async function handleLogout(): Promise<void> {
  await auth.logout()
  store.resetAll()
  await router.push('/login')
}
</script>

<template>
  <div class="flex h-full w-full overflow-hidden bg-background">
    <SidebarPanel
      :user="auth.user.value"
      :workspaces="store.workspaces.value"
      :active-workspace-id="store.activeWorkspaceId.value"
      :sessions="store.activeSessions.value"
      :active-session-id="store.activeSessionId.value"
      :loading-workspaces="store.loadingWorkspaces.value"
      :loading-sessions="store.loadingSessions.value"
      :mobile-open="mobileSidebarOpen"
      @select-workspace="store.selectWorkspace"
      @create-workspace="openCreateWorkspace"
      @select-session="store.selectSession"
      @create-session="handleCreateSession"
      @change-password="changePasswordOpen = true"
      @logout="handleLogout"
      @close-mobile="mobileSidebarOpen = false"
    />

    <main class="flex-1 min-w-0 h-full flex flex-col">
      <header
        class="flex items-center justify-between gap-3 px-4 md:px-5 py-3 bg-card border-b shrink-0"
      >
        <div class="flex items-center gap-2.5 min-w-0">
          <Button
            variant="ghost"
            size="icon"
            class="md:hidden size-8"
            type="button"
            aria-label="打开侧边栏"
            @click="mobileSidebarOpen = true"
          >
            <MenuIcon class="size-4" />
          </Button>

          <div class="min-w-0">
            <h1 class="text-sm md:text-base font-semibold truncate">
              {{ store.activeSession.value?.title || '小荔工作台' }}
            </h1>
            <div
              v-if="store.activeWorkspace.value"
              class="mt-0.5 flex items-center flex-wrap gap-1.5 text-xs text-muted-foreground"
            >
              <span>{{ store.activeWorkspace.value.name }}</span>
              <Badge
                v-if="store.activeSession.value?.model"
                variant="secondary"
                class="font-mono text-[11px] py-0"
              >
                {{ store.activeSession.value.model }}
              </Badge>
              <Badge
                v-if="store.activeSession.value?.thinking"
                variant="outline"
                class="font-mono text-[11px] py-0"
              >
                thinking: {{ store.activeSession.value.thinking }}
              </Badge>
            </div>
          </div>
        </div>

        <div v-if="store.activeSession.value" class="flex items-center gap-2 shrink-0">
          <Badge variant="outline" class="gap-1.5">
            <span
              class="size-2 rounded-full"
              :class="statusDotClass(store.activeSession.value.status)"
            />
            <span>{{ sessionStatusLabel }}</span>
          </Badge>

          <Badge :variant="connectionVariant" class="gap-1">
            <WifiIcon v-if="connectionState === 'open'" />
            <RefreshCwIcon
              v-else-if="connectionState === 'connecting' || connectionState === 'reconnecting'"
              class="animate-spin"
            />
            <WifiOffIcon v-else />
            <span>{{ connectionLabel }}</span>
          </Badge>

          <Button
            v-if="connectionState === 'error'"
            variant="outline"
            size="sm"
            type="button"
            @click="reconnect"
          >
            重连
          </Button>
        </div>
      </header>

      <div v-if="store.chatError.value" class="px-4 md:px-5 pt-3 shrink-0">
        <Alert variant="destructive" class="flex items-center justify-between py-2.5">
          <div class="flex items-center gap-2">
            <AlertCircleIcon class="size-4 shrink-0" />
            <AlertDescription>{{ store.chatError.value }}</AlertDescription>
          </div>
          <Button
            variant="ghost"
            size="icon"
            class="size-6 shrink-0"
            type="button"
            aria-label="关闭提示"
            @click="store.chatError.value = null"
          >
            <XIcon class="size-3.5" />
          </Button>
        </Alert>
      </div>

      <div class="flex-1 min-h-0">
        <MessageScrollerProvider
          :key="`${store.activeSessionId.value ?? 'no-session'}:${store.isActiveSessionLoaded.value ? 'ready' : 'loading'}`"
          auto-scroll
          default-scroll-position="end"
        >
          <MessageScroller>
            <MessageScrollerViewport class="px-3.5 md:px-5 py-5">
              <MessageScrollerContent class="mx-auto w-full max-w-3xl gap-6">
                <div
                  v-if="!store.loadingWorkspaces.value && store.workspaces.value.length === 0"
                  class="max-w-lg mx-auto mt-12 w-full"
                >
                  <Card class="text-center">
                    <CardHeader>
                      <div class="mx-auto mb-1 size-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center">
                        <FolderPlusIcon class="size-5" />
                      </div>
                      <CardTitle>欢迎使用小荔</CardTitle>
                      <CardDescription>
                        请先创建一个工作区，用来管理项目代码目录与对话会话。
                      </CardDescription>
                    </CardHeader>
                    <CardContent class="flex justify-center">
                      <Button type="button" @click="openCreateWorkspace">
                        <FolderPlusIcon />
                        <span>新建工作区</span>
                      </Button>
                    </CardContent>
                  </Card>
                </div>

                <div
                  v-else-if="
                    store.activeWorkspaceId.value &&
                    !store.activeSession.value &&
                    !store.loadingSessions.value
                  "
                  class="max-w-lg mx-auto mt-12 w-full"
                >
                  <Card class="text-center">
                    <CardHeader>
                      <div class="mx-auto mb-1 size-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center">
                        <MessageSquarePlusIcon class="size-5" />
                      </div>
                      <CardTitle>当前工作区还没有会话</CardTitle>
                      <CardDescription>
                        新建一个会话即可开始向 Agent 提问或下达编码任务。
                      </CardDescription>
                    </CardHeader>
                    <CardContent class="flex justify-center">
                      <Button type="button" @click="handleCreateSession">
                        <MessageSquarePlusIcon />
                        <span>新建会话</span>
                      </Button>
                    </CardContent>
                  </Card>
                </div>

                <div
                  v-else-if="
                    store.activeSession.value &&
                    store.loadingMessages.value &&
                    !store.isActiveSessionLoaded.value
                  "
                  class="max-w-xl mx-auto mt-16 flex items-center justify-center gap-2 text-sm text-muted-foreground"
                >
                  <Loader2Icon class="size-4 animate-spin text-primary" />
                  <span>正在加载历史对话…</span>
                </div>

                <div
                  v-else-if="
                    store.activeSession.value &&
                    store.isActiveSessionLoaded.value &&
                    store.activeMessages.value.length === 0
                  "
                  class="max-w-xl mx-auto mt-12 w-full"
                >
                  <Card>
                    <CardHeader class="text-center">
                      <div class="mx-auto mb-1 size-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center">
                        <SparklesIcon class="size-4" />
                      </div>
                      <CardTitle>开始新对话</CardTitle>
                      <CardDescription>你可以直接输入指令，或点击下方示例快速开始：</CardDescription>
                    </CardHeader>
                    <CardContent class="flex flex-col gap-2">
                      <Button
                        v-for="prompt in STARTER_PROMPTS"
                        :key="prompt"
                        variant="outline"
                        class="justify-start h-auto py-2.5 px-3.5 text-left whitespace-normal font-normal hover:border-primary/40 hover:bg-primary/5"
                        type="button"
                        @click="handleSend(prompt)"
                      >
                        {{ prompt }}
                      </Button>
                    </CardContent>
                  </Card>
                </div>

                <template v-else>
                  <div v-if="store.activeHasMore.value" class="flex justify-center">
                    <Button
                      variant="outline"
                      size="sm"
                      type="button"
                      :disabled="store.loadingOlderMessages.value"
                      @click="store.loadOlderMessages()"
                    >
                      <Loader2Icon v-if="store.loadingOlderMessages.value" class="animate-spin" />
                      <span>{{ store.loadingOlderMessages.value ? '加载中…' : '加载更早消息' }}</span>
                    </Button>
                  </div>

                  <MessageScrollerItem
                    v-for="msg in store.activeMessages.value"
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

      <footer
        v-if="store.activeSession.value"
        class="px-3.5 md:px-5 pb-4 pt-2 bg-background shrink-0"
      >
        <div class="mx-auto max-w-3xl space-y-2">
          <div v-if="hasQueue" class="flex gap-2">
            <Badge v-if="store.activeQueue.value.steering.length > 0" variant="warning">
              待插话（{{ store.activeQueue.value.steering.length }}）
            </Badge>
            <Badge v-if="store.activeQueue.value.followUp.length > 0" variant="warning">
              排队中（{{ store.activeQueue.value.followUp.length }}）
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
                  <template v-if="isSessionBusy">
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
                      @click="store.abortActiveSession"
                    >
                      <SquareIcon class="size-3 fill-current" />
                      <span>停止</span>
                    </InputGroupButton>
                  </template>
                  <span v-else class="text-xs text-muted-foreground">
                    Enter 发送 · Shift + Enter 换行
                  </span>
                </div>

                <InputGroupButton
                  v-if="isSessionBusy && !draftText.trim() && !store.sendingMessage.value"
                  variant="destructive"
                  size="icon-sm"
                  type="button"
                  class="ml-auto rounded-lg"
                  aria-label="停止生成"
                  title="停止生成"
                  @click="store.abortActiveSession"
                >
                  <SquareIcon class="size-3.5 fill-current" />
                </InputGroupButton>

                <InputGroupButton
                  v-else
                  variant="default"
                  size="icon-sm"
                  type="submit"
                  class="ml-auto rounded-lg"
                  :disabled="store.sendingMessage.value || !draftText.trim()"
                  aria-label="发送消息"
                  title="发送消息"
                >
                  <Loader2Icon v-if="store.sendingMessage.value" class="animate-spin" />
                  <ArrowUpIcon v-else />
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
          </form>
        </div>
      </footer>
    </main>

    <CreateWorkspaceModal
      :open="createWorkspaceOpen"
      :loading="creatingWorkspace"
      :error="createWorkspaceError"
      @close="createWorkspaceOpen = false"
      @submit="handleCreateWorkspace"
    />

    <ChangePasswordModal
      :open="passwordModalVisible"
      :forced="forcedPasswordChange"
      @close="changePasswordOpen = false"
    />
  </div>
</template>
