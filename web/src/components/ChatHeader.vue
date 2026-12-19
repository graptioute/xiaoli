<script setup lang="ts">
import { computed } from 'vue'
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  PinIcon,
  RefreshCwIcon,
  WifiIcon,
  WifiOffIcon,
} from '@lucide/vue'
import type { SseConnectionState } from '@/composables/useSessionEvents.ts'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { SidebarTrigger } from '@/components/ui/sidebar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useSessionStore, useWorkspaceStore } from '@/stores'

const props = defineProps<{
  connectionState: SseConnectionState
}>()

const emit = defineEmits<{
  (e: 'reconnect'): void
}>()

const workspaceStore = useWorkspaceStore()
const sessionStore = useSessionStore()

const connectionLabel = computed(() => {
  switch (props.connectionState) {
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

const connectionVariant = computed(() =>
  props.connectionState === 'error' ? ('destructive' as const) : ('outline' as const),
)

const connectionClass = computed(() => {
  switch (props.connectionState) {
    case 'open':
      return 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-400'
    case 'reconnecting':
      return 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-400'
    default:
      return ''
  }
})

const sessionStatusLabel = computed(() => {
  switch (sessionStore.activeSession?.status) {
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
      return sessionStore.activeSession?.status ?? ''
  }
})

function statusDotClass(status: string | undefined): string {
  if (status === 'running' || status === 'starting') return 'bg-primary animate-pulse'
  if (status === 'failed' || status === 'interrupted') return 'bg-destructive'
  return 'bg-emerald-500'
}
</script>

<template>
  <header
    class="flex items-center justify-between gap-3 px-4 md:px-5 py-3 bg-card border-b shrink-0"
  >
    <div class="flex items-center gap-2.5 min-w-0">
      <div
        class="flex items-center gap-2.5 shrink-0 md:group-has-[[data-slot=sidebar][data-state=expanded]]/sidebar-wrapper:hidden"
      >
        <SidebarTrigger class="-ml-1 shrink-0" aria-label="展开侧边栏" />
        <Separator orientation="vertical" class="h-4 shrink-0" />
      </div>

      <div class="min-w-0">
        <h1 class="text-sm md:text-base font-semibold truncate">
          {{ sessionStore.activeSession?.title || '小荔工作台' }}
        </h1>
        <div
          v-if="workspaceStore.activeWorkspace"
          class="mt-0.5 flex items-center flex-wrap gap-1.5 text-xs text-muted-foreground"
        >
          <span>{{ workspaceStore.activeWorkspace.name }}</span>
          <Badge
            v-if="sessionStore.activeSession?.model"
            variant="secondary"
            class="font-mono text-[11px] py-0"
          >
            {{ sessionStore.activeSession.model }}
          </Badge>
          <Badge
            v-if="sessionStore.activeSession?.archivedAt"
            variant="secondary"
            class="text-[11px] py-0"
          >
            已归档
          </Badge>
          <Badge
            v-if="sessionStore.activeSession?.thinking"
            variant="outline"
            class="font-mono text-[11px] py-0"
          >
            thinking: {{ sessionStore.activeSession.thinking }}
          </Badge>
        </div>
      </div>
    </div>

    <div v-if="sessionStore.activeSession" class="flex items-center gap-2 shrink-0">
      <div class="flex items-center gap-1">
        <template v-if="!sessionStore.activeSession.archivedAt">
          <Tooltip>
            <TooltipTrigger as-child>
              <Button
                variant="ghost"
                size="icon-xs"
                type="button"
                class="size-7"
                :class="
                  sessionStore.activeSession.pinnedAt
                    ? 'text-primary hover:text-primary'
                    : 'text-muted-foreground hover:text-foreground'
                "
                :aria-label="sessionStore.activeSession.pinnedAt ? '取消置顶' : '置顶会话'"
                @click="sessionStore.togglePinSession(sessionStore.activeSession.id)"
              >
                <PinIcon
                  class="size-3.5"
                  :class="sessionStore.activeSession.pinnedAt ? 'fill-current' : ''"
                />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {{ sessionStore.activeSession.pinnedAt ? '取消置顶' : '置顶会话' }}
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger as-child>
              <Button
                variant="ghost"
                size="icon-xs"
                type="button"
                class="size-7 text-muted-foreground hover:text-foreground"
                :disabled="sessionStore.isActiveSessionBusy"
                aria-label="归档会话"
                @click="sessionStore.archiveSession(sessionStore.activeSession.id)"
              >
                <ArchiveIcon class="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {{ sessionStore.isActiveSessionBusy ? '运行中无法归档' : '归档会话' }}
            </TooltipContent>
          </Tooltip>
        </template>

        <Button
          v-else
          variant="outline"
          size="sm"
          type="button"
          class="h-7 gap-1 px-2.5 text-xs"
          @click="sessionStore.unarchiveSession(sessionStore.activeSession.id)"
        >
          <ArchiveRestoreIcon class="size-3.5" />
          <span>取消归档</span>
        </Button>
      </div>

      <Separator orientation="vertical" class="h-4 shrink-0" />

      <Badge variant="outline" class="gap-1.5">
        <span
          class="size-2 rounded-full"
          :class="statusDotClass(sessionStore.activeSession.status)"
        />
        <span>{{ sessionStatusLabel }}</span>
      </Badge>

      <Badge :variant="connectionVariant" :class="['gap-1', connectionClass]">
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
        @click="emit('reconnect')"
      >
        重连
      </Button>
    </div>
  </header>
</template>
