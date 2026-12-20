<script setup lang="ts">
import { ArchiveIcon, FolderIcon, WifiOffIcon } from '@lucide/vue'
import type { SseConnectionState } from '@/composables/useSessionEvents.ts'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { SidebarTrigger } from '@/components/ui/sidebar'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useSessionStore, useWorkspaceStore } from '@/stores'

defineProps<{
  connectionState: SseConnectionState
}>()

const emit = defineEmits<{
  (e: 'reconnect'): void
}>()

const workspaceStore = useWorkspaceStore()
const sessionStore = useSessionStore()
</script>

<template>
  <header
    class="relative z-10 flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border/60 bg-background px-4 shadow-[0_4px_16px_-8px_rgba(0,0,0,0.06)] md:px-5"
  >
    <div class="flex min-w-0 items-center gap-2.5">
      <div
        class="flex shrink-0 items-center gap-2 md:group-has-[[data-slot=sidebar][data-state=expanded]]/sidebar-wrapper:hidden"
      >
        <SidebarTrigger
          class="-ml-1 shrink-0 text-muted-foreground hover:text-foreground"
          aria-label="展开侧边栏"
        />
        <Separator orientation="vertical" class="h-3.5 shrink-0" />
      </div>

      <h1 class="truncate text-sm font-semibold text-foreground">
        {{ sessionStore.activeSession?.title || '小荔工作台' }}
      </h1>

      <span
        v-if="workspaceStore.activeWorkspace"
        class="hidden shrink-0 items-center gap-1.5 text-xs text-muted-foreground/80 sm:inline-flex"
      >
        <FolderIcon class="size-3.5 shrink-0" />
        <span class="max-w-36 truncate">{{ workspaceStore.activeWorkspace.name }}</span>
      </span>

      <span
        v-if="sessionStore.activeSession?.archivedAt"
        class="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground/80"
      >
        <ArchiveIcon class="size-3 shrink-0" />
        <span>已归档</span>
      </span>
    </div>

    <div
      v-if="
        sessionStore.activeSession &&
        (connectionState === 'connecting' ||
          connectionState === 'reconnecting' ||
          connectionState === 'error')
      "
      class="flex shrink-0 items-center gap-1"
    >
      <Tooltip v-if="connectionState === 'connecting' || connectionState === 'reconnecting'">
        <TooltipTrigger as-child>
          <span
            class="inline-flex size-7 items-center justify-center text-muted-foreground"
            role="status"
            :aria-label="connectionState === 'connecting' ? '连接中' : '重连中'"
          >
            <Spinner class="size-3.5" />
          </span>
        </TooltipTrigger>
        <TooltipContent>
          {{ connectionState === 'connecting' ? '正在连接实时流…' : '连接断开，正在重连…' }}
        </TooltipContent>
      </Tooltip>

      <Button
        v-else-if="connectionState === 'error'"
        variant="ghost"
        size="xs"
        type="button"
        class="h-7 gap-1.5 text-destructive hover:bg-destructive/10 hover:text-destructive"
        @click="emit('reconnect')"
      >
        <WifiOffIcon class="size-3.5" />
        <span>重连</span>
      </Button>
    </div>
  </header>
</template>
