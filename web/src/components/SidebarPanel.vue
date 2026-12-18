<script setup lang="ts">
import { createReusableTemplate } from '@vueuse/core'
import { FolderPlus, KeyRound, LogOut, MessageSquarePlus } from 'lucide-vue-next'
import type { PublicUser, SessionView, WorkspaceView } from '@/api/types.ts'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { Sheet, SheetContent } from '@/components/ui/sheet'
import { cn } from '@/lib/utils.ts'

defineProps<{
  user: PublicUser | null
  workspaces: WorkspaceView[]
  activeWorkspaceId: string | null
  sessions: SessionView[]
  activeSessionId: string | null
  loadingWorkspaces: boolean
  loadingSessions: boolean
  mobileOpen: boolean
}>()

const emit = defineEmits<{
  (e: 'select-workspace', id: string): void
  (e: 'create-workspace'): void
  (e: 'select-session', id: string): void
  (e: 'create-session'): void
  (e: 'change-password'): void
  (e: 'logout'): void
  (e: 'close-mobile'): void
}>()

const [DefineSidebarBody, ReuseSidebarBody] = createReusableTemplate()

function onWorkspaceValueChange(value: unknown): void {
  if (typeof value === 'string' && value) {
    emit('select-workspace', value)
  }
}

function formatRelativeTime(iso: string): string {
  const time = new Date(iso).getTime()
  if (Number.isNaN(time)) return ''
  const diffSec = Math.max(0, Math.floor((Date.now() - time) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour} 小时前`
  const diffDay = Math.floor(diffHour / 24)
  if (diffDay < 7) return `${diffDay} 天前`
  return new Date(iso).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
}

function statusDotClass(status: string): string {
  if (status === 'running' || status === 'starting') {
    return 'bg-primary animate-pulse'
  }
  if (status === 'failed' || status === 'interrupted') {
    return 'bg-destructive'
  }
  return 'bg-emerald-500'
}

function userInitial(u: PublicUser | null): string {
  const name = u?.displayName || u?.username || '?'
  return name.slice(0, 1).toUpperCase()
}
</script>

<template>
  <DefineSidebarBody>
    <div class="flex h-full flex-col bg-card text-card-foreground">
      <div class="flex items-center gap-2.5 px-4 py-3.5 border-b">
<!--        <span-->
<!--          class="size-7 rounded-md bg-primary text-primary-foreground inline-flex items-center justify-center text-sm font-bold shrink-0"-->
<!--        >-->
<!--          荔-->
<!--        </span>-->
<!--        <span class="text-sm font-bold tracking-tight">小荔 Xiaoli</span>-->
      </div>

      <div class="px-3.5 py-3 border-b space-y-2">
        <div class="flex items-center justify-between">
          <span class="text-xs font-semibold text-muted-foreground">工作区</span>
          <Button
            variant="ghost"
            size="sm"
            class="h-7 px-2 text-xs"
            type="button"
            @click="emit('create-workspace')"
          >
            <FolderPlus class="size-3.5" />
            <span>新建工作区</span>
          </Button>
        </div>

        <Select
          :model-value="activeWorkspaceId ?? undefined"
          :disabled="loadingWorkspaces || workspaces.length === 0"
          @update:model-value="onWorkspaceValueChange"
        >
          <SelectTrigger class="h-8 text-xs" aria-label="选择工作区">
            <SelectValue :placeholder="loadingWorkspaces ? '加载中…' : '暂无工作区'" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem v-for="ws in workspaces" :key="ws.id" :value="ws.id">
              {{ ws.name }}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div class="flex-1 min-h-0 flex flex-col px-2.5 py-3">
        <div class="flex items-center justify-between px-1.5 pb-2.5">
          <span class="text-xs font-semibold text-muted-foreground">会话</span>
          <Button
            size="sm"
            class="h-7 px-2.5 text-xs"
            type="button"
            :disabled="!activeWorkspaceId"
            @click="emit('create-session')"
          >
            <MessageSquarePlus class="size-3.5" />
            <span>新建会话</span>
          </Button>
        </div>

        <div class="flex-1 min-h-0 overflow-y-auto space-y-1">
          <div v-if="loadingSessions" class="py-6 text-center text-xs text-muted-foreground">
            加载会话中…
          </div>
          <div
            v-else-if="!activeWorkspaceId"
            class="py-6 text-center text-xs text-muted-foreground"
          >
            请先创建或选择工作区
          </div>
          <div
            v-else-if="sessions.length === 0"
            class="py-6 text-center text-xs text-muted-foreground"
          >
            暂无会话，点击上方新建
          </div>

          <button
            v-for="session in sessions"
            :key="session.id"
            type="button"
            :class="
              cn(
                'w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md border text-left transition-colors cursor-pointer',
                session.id === activeSessionId
                  ? 'bg-primary/10 border-primary/25 text-foreground'
                  : 'border-transparent hover:bg-accent text-foreground',
              )
            "
            @click="
              emit('select-session', session.id);
              emit('close-mobile')
            "
          >
            <span class="size-2 rounded-full shrink-0" :class="statusDotClass(session.status)" />
            <div class="min-w-0 flex-1">
              <div class="text-xs font-medium truncate">{{ session.title }}</div>
              <div class="text-[11px] text-muted-foreground mt-0.5">
                {{ formatRelativeTime(session.updatedAt) }}
              </div>
            </div>
          </button>
        </div>
      </div>

      <Separator />

      <div class="p-3.5 bg-background/60 space-y-2.5">
        <div class="flex items-center gap-2.5">
          <Avatar class="size-8">
            <AvatarFallback>{{ userInitial(user) }}</AvatarFallback>
          </Avatar>
          <div class="min-w-0 flex-1">
            <div class="text-xs font-semibold truncate">
              {{ user?.displayName || user?.username || '未登录' }}
            </div>
            <Badge variant="outline" class="mt-0.5 text-[10px] px-1.5 py-0">
              {{ user?.role === 'admin' ? 'admin' : 'member' }}
            </Badge>
          </div>
        </div>

        <div class="grid grid-cols-2 gap-2">
          <Button variant="outline" size="sm" type="button" @click="emit('change-password')">
            <KeyRound class="size-3.5" />
            <span>改密</span>
          </Button>
          <Button variant="ghost" size="sm" type="button" @click="emit('logout')">
            <LogOut class="size-3.5" />
            <span>退出</span>
          </Button>
        </div>
      </div>
    </div>
  </DefineSidebarBody>

  <aside class="hidden md:flex w-72 shrink-0 h-full flex-col border-r bg-card">
    <ReuseSidebarBody />
  </aside>

  <Sheet :open="mobileOpen" @update:open="(open) => !open && emit('close-mobile')">
    <SheetContent side="left" class="p-0 md:hidden">
      <ReuseSidebarBody />
    </SheetContent>
  </Sheet>
</template>
