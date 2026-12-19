<script setup lang="ts">
import { useEventListener } from '@vueuse/core'
import { computed, nextTick, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  CheckIcon,
  ChevronsUpDownIcon,
  EllipsisIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  KeyRoundIcon,
  LogOutIcon,
  MessageCirclePlusIcon,
  PencilIcon,
  PinIcon,
  PlayIcon,
  PlusCircleIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  XIcon,
} from '@lucide/vue'
import type { PublicUser, SessionView } from '@/api/types.ts'
import MarqueeText from '@/components/MarqueeText.vue'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Empty, EmptyDescription, EmptyHeader } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import {
  InputGroup,
  InputGroupButton,
} from '@/components/ui/input-group'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  resetAllStores,
  useAuthStore,
  useSessionStore,
  useUiStore,
  useWorkspaceStore,
} from '@/stores'

const DEFAULT_VISIBLE_SESSIONS = 5

const router = useRouter()
const authStore = useAuthStore()
const workspaceStore = useWorkspaceStore()
const sessionStore = useSessionStore()
const uiStore = useUiStore()
const { isMobile, open, setOpen, setOpenMobile } = useSidebar()

const searchOpen = ref(false)
const searchQuery = ref('')
const searchContainerRef = ref<HTMLElement | null>(null)
const sortBy = ref<'recent' | 'title'>('recent')
const collapsedWorkspaces = ref<Record<string, boolean>>({})
const expandedSessionLists = ref<Record<string, boolean>>({})
const hoveredSessionId = ref<string | null>(null)

function clearHoveredSession(sessionId: string): void {
  if (hoveredSessionId.value === sessionId) {
    hoveredSessionId.value = null
  }
}

function handleRenameSession(session: SessionView): void {
  setOpenMobile(false)
  uiStore.openRenameSession({ id: session.id, title: session.title })
}

const normalizedQuery = computed(() => searchQuery.value.trim().toLowerCase())

function openSearch(): void {
  searchOpen.value = true
  void nextTick(() => {
    requestAnimationFrame(() => {
      searchContainerRef.value?.querySelector('input')?.focus()
    })
  })
}

function closeSearch(): void {
  searchContainerRef.value?.querySelector('input')?.blur()
  searchOpen.value = false
  searchQuery.value = ''
}

useEventListener('keydown', (event: KeyboardEvent) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    if (isMobile.value) {
      setOpenMobile(true)
    } else if (!open.value) {
      setOpen(true)
    }
    openSearch()
  }
})

function setSortBy(mode: 'recent' | 'title'): void {
  sortBy.value = mode
}

function getSortedSessions(workspaceId: string): SessionView[] {
  const raw = sessionStore.sessionsByWorkspace[workspaceId] ?? []
  const copy = [...raw]
  copy.sort((a, b) => {
    const aArchived = a.archivedAt !== null
    const bArchived = b.archivedAt !== null
    if (aArchived !== bArchived) {
      return aArchived ? 1 : -1
    }

    if (!aArchived) {
      const aPinned = a.pinnedAt !== null
      const bPinned = b.pinnedAt !== null
      if (aPinned !== bPinned) {
        return aPinned ? -1 : 1
      }
      if (aPinned && bPinned) {
        return new Date(b.pinnedAt!).getTime() - new Date(a.pinnedAt!).getTime()
      }
    }

    if (sortBy.value === 'title') {
      return a.title.localeCompare(b.title, 'zh-CN')
    }
    return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  })
  return copy
}

const filteredWorkspaces = computed(() => {
  const q = normalizedQuery.value
  if (!q) {
    return workspaceStore.workspaces.map((ws) => ({
      workspace: ws,
      sessions: getSortedSessions(ws.id),
    }))
  }

  return workspaceStore.workspaces.flatMap((ws) => {
    const allSessions = getSortedSessions(ws.id)
    const wsMatches = ws.name.toLowerCase().includes(q)
    const matchedSessions = wsMatches
      ? allSessions
      : allSessions.filter((s) => s.title.toLowerCase().includes(q))

    if (!wsMatches && matchedSessions.length === 0) {
      return []
    }
    return [{ workspace: ws, sessions: matchedSessions }]
  })
})

function isWorkspaceExpanded(workspaceId: string): boolean {
  if (normalizedQuery.value) return true
  return !collapsedWorkspaces.value[workspaceId]
}

function setWorkspaceExpanded(workspaceId: string, nextOpen: boolean): void {
  collapsedWorkspaces.value = {
    ...collapsedWorkspaces.value,
    [workspaceId]: !nextOpen,
  }
}

function isSessionListExpanded(workspaceId: string, sessions: SessionView[]): boolean {
  if (normalizedQuery.value || expandedSessionLists.value[workspaceId]) {
    return true
  }
  const activeIdx = sessions.findIndex((s) => s.id === sessionStore.activeSessionId)
  return activeIdx >= DEFAULT_VISIBLE_SESSIONS
}

function getDisplayedSessions(workspaceId: string, sessions: SessionView[]): SessionView[] {
  if (isSessionListExpanded(workspaceId, sessions)) {
    return sessions
  }
  return sessions.slice(0, DEFAULT_VISIBLE_SESSIONS)
}

function toggleExpandSessionList(workspaceId: string): void {
  expandedSessionLists.value = {
    ...expandedSessionLists.value,
    [workspaceId]: !expandedSessionLists.value[workspaceId],
  }
}

function handleSelectSession(sessionId: string, workspaceId: string): void {
  sessionStore.selectSession(sessionId, workspaceId)
  setOpenMobile(false)
}

function handleCreateWorkspace(): void {
  setOpenMobile(false)
  uiStore.openCreateWorkspace()
}

async function handleCreateSession(workspaceId?: string): Promise<void> {
  setOpenMobile(false)
  try {
    await sessionStore.createSession(undefined, workspaceId)
  } catch {
    // 错误已写入 sessionStore.error
  }
}

function handleChangePassword(): void {
  setOpenMobile(false)
  uiStore.openChangePassword()
}

async function handleLogout(): Promise<void> {
  setOpenMobile(false)
  await authStore.logout()
  resetAllStores()
  await router.push('/login')
}

function formatCompactTime(iso: string): string {
  const time = new Date(iso).getTime()
  if (Number.isNaN(time)) return ''
  const diffSec = Math.max(0, Math.floor((Date.now() - time) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour}h`
  const diffDay = Math.floor(diffHour / 24)
  if (diffDay < 30) return `${diffDay}d`
  const d = new Date(iso)
  return `${d.getMonth() + 1}/${d.getDate()}`
}

function isSessionRunning(status: string): boolean {
  return status === 'running' || status === 'starting'
}

function showErrorDot(status: string): boolean {
  return status === 'failed' || status === 'interrupted'
}

function userInitial(u: PublicUser | null): string {
  const name = u?.displayName || u?.username || '?'
  return name.slice(0, 1).toUpperCase()
}
</script>

<template>
  <Sidebar collapsible="offcanvas">
    <SidebarHeader class="gap-2.5 p-3 pb-2">
      <div class="flex items-center justify-between gap-2 px-0.5">
        <div class="flex items-center gap-2 min-w-0">
          <span
            class="size-5 rounded-md bg-primary text-primary-foreground inline-flex items-center justify-center text-xs font-bold shrink-0"
          >
            荔
          </span>
          <span class="text-sm font-semibold tracking-tight truncate">小荔</span>
          <Badge
            variant="outline"
            class="h-4 px-1.5 py-0 text-[9px] font-semibold tracking-wider uppercase border-foreground/20 text-foreground/80 rounded-sm"
          >
            HARNESS
          </Badge>
        </div>

        <SidebarTrigger
          class="size-7 text-muted-foreground hover:text-foreground shrink-0"
          aria-label="收起侧边栏"
        />
      </div>

      <Button
        variant="outline"
        class="group/new-session h-9 w-full cursor-pointer justify-center rounded-lg border-border/80 bg-background font-medium shadow-2xs transition-[background-color,border-color,box-shadow,transform] duration-150 hover:border-foreground/20 hover:bg-sidebar-accent/55 hover:shadow-xs active:scale-[0.985] active:bg-sidebar-accent/80 active:shadow-none disabled:cursor-not-allowed"
        type="button"
        :disabled="!workspaceStore.activeWorkspaceId"
        @click="handleCreateSession()"
      >
        <PlusCircleIcon class="text-muted-foreground transition-colors duration-150 group-hover/new-session:text-foreground" />
        <span>新建会话</span>
      </Button>

      <div class="mt-1 flex h-8 w-full items-center overflow-hidden px-0.5">
        <div
          :class="[
            'min-w-0 basis-0 overflow-hidden transition-[flex-grow,opacity,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]',
            searchOpen
              ? 'pointer-events-none grow-0 -translate-x-1 opacity-0'
              : 'grow translate-x-0 opacity-100',
          ]"
        >
          <SidebarGroupLabel class="h-8 px-1 text-xs font-medium whitespace-nowrap text-muted-foreground">
            工作区
          </SidebarGroupLabel>
        </div>

        <div
          ref="searchContainerRef"
          :class="[
            'min-w-7 basis-7 overflow-hidden transition-[flex-grow] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]',
            searchOpen ? 'grow' : 'grow-0',
          ]"
        >
          <InputGroup
            :class="[
              'h-8 w-full rounded-lg shadow-none outline-none transition-[border-color,background-color] duration-200',
              searchOpen
                ? 'border-border/90 bg-transparent'
                : 'cursor-pointer border-transparent bg-transparent hover:bg-sidebar-accent/80',
            ]"
            @click="!searchOpen && openSearch()"
          >
            <Tooltip :disabled="searchOpen">
              <TooltipTrigger as-child>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  type="button"
                  class="size-7 shrink-0 rounded-md text-muted-foreground hover:bg-transparent"
                  :tabindex="searchOpen ? -1 : 0"
                  aria-label="搜索会话"
                  @click.stop="openSearch"
                >
                  <SearchIcon class="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent class="flex items-center gap-1.5">
                <span>搜索</span>
                <kbd class="rounded bg-background/20 px-1 py-0.5 font-mono text-[10px] leading-none">
                  ⌘K
                </kbd>
              </TooltipContent>
            </Tooltip>

            <Input
              v-model="searchQuery"
              type="text"
              placeholder="搜索会话名称"
              :tabindex="searchOpen ? 0 : -1"
              :class="[
                'h-full min-w-0 flex-1 rounded-none border-0 bg-transparent px-1 text-xs shadow-none outline-none transition-opacity duration-150 focus-visible:border-transparent focus-visible:ring-0 focus-visible:outline-none dark:bg-transparent',
                searchOpen ? 'opacity-100' : 'pointer-events-none opacity-0',
              ]"
              @keydown.esc="closeSearch"
            />

            <div
              :class="[
                'flex shrink-0 items-center overflow-hidden transition-[width,opacity,margin] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]',
                searchOpen ? 'mr-1 w-6 opacity-100' : 'pointer-events-none mr-0 w-0 opacity-0',
              ]"
            >
              <InputGroupButton
                size="icon-xs"
                type="button"
                :tabindex="searchOpen ? 0 : -1"
                aria-label="关闭搜索"
                @click.stop="closeSearch"
              >
                <XIcon class="size-3.5" />
              </InputGroupButton>
            </div>
          </InputGroup>
        </div>

        <div
          :class="[
            'flex shrink-0 items-center justify-end gap-0.5 overflow-hidden transition-[width,opacity,margin] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]',
            searchOpen ? 'pointer-events-none ml-0 w-0 opacity-0' : 'ml-0.5 w-[54px] opacity-100',
          ]"
        >
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger as-child>
                <DropdownMenuTrigger as-child>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    type="button"
                    :tabindex="searchOpen ? -1 : 0"
                    :class="
                      sortBy === 'title' || sessionStore.showArchived
                        ? 'bg-sidebar-accent text-foreground'
                        : 'text-muted-foreground'
                    "
                    aria-label="视图与排序选项"
                  >
                    <SlidersHorizontalIcon />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>视图与排序</TooltipContent>
            </Tooltip>

            <DropdownMenuContent side="bottom" align="end" class="w-44">
              <DropdownMenuLabel class="text-xs font-medium text-muted-foreground">
                会话排序
              </DropdownMenuLabel>
              <DropdownMenuItem @select="setSortBy('recent')">
                <CheckIcon
                  class="size-3.5"
                  :class="sortBy === 'recent' ? 'opacity-100' : 'opacity-0'"
                />
                <span>按最近更新</span>
              </DropdownMenuItem>
              <DropdownMenuItem @select="setSortBy('title')">
                <CheckIcon
                  class="size-3.5"
                  :class="sortBy === 'title' ? 'opacity-100' : 'opacity-0'"
                />
                <span>按标题排序</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem @select="sessionStore.toggleShowArchived()">
                <CheckIcon
                  class="size-3.5"
                  :class="sessionStore.showArchived ? 'opacity-100' : 'opacity-0'"
                />
                <span>显示已归档会话</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <Tooltip>
            <TooltipTrigger as-child>
              <Button
                variant="ghost"
                size="icon-xs"
                type="button"
                :tabindex="searchOpen ? -1 : 0"
                class="text-muted-foreground"
                aria-label="新建工作区"
                @click="handleCreateWorkspace"
              >
                <FolderPlusIcon />
              </Button>
            </TooltipTrigger>
            <TooltipContent>新建工作区</TooltipContent>
          </Tooltip>
        </div>
      </div>
    </SidebarHeader>

    <SidebarContent class="px-2 pb-2">
      <SidebarGroup class="p-0">
        <SidebarGroupContent>
          <SidebarMenu v-if="workspaceStore.loadingWorkspaces" class="px-1">
            <SidebarMenuItem v-for="idx in 4" :key="idx">
              <SidebarMenuSkeleton />
            </SidebarMenuItem>
          </SidebarMenu>

          <Empty v-else-if="workspaceStore.workspaces.length === 0" class="border-0 p-4">
            <EmptyHeader>
              <EmptyDescription class="text-xs">暂无工作区</EmptyDescription>
            </EmptyHeader>
          </Empty>

          <Empty v-else-if="filteredWorkspaces.length === 0" class="border-0 p-4">
            <EmptyHeader>
              <EmptyDescription class="text-xs">没有匹配的工作区或会话</EmptyDescription>
            </EmptyHeader>
          </Empty>

          <div v-else class="space-y-1">
            <Collapsible
              v-for="{ workspace: ws, sessions } in filteredWorkspaces"
              :key="ws.id"
              :open="isWorkspaceExpanded(ws.id)"
              @update:open="(nextOpen) => setWorkspaceExpanded(ws.id, nextOpen)"
            >
              <div class="sticky top-0 z-10 bg-sidebar py-0.5">
                <div
                  class="group/ws flex items-center gap-1 rounded-lg px-1.5 py-0.5 transition-colors hover:bg-sidebar-accent/70"
                >
                  <CollapsibleTrigger as-child>
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      class="h-7 flex-1 min-w-0 justify-start gap-2 px-1 text-[13px] font-medium hover:bg-transparent"
                    >
                      <span class="relative inline-flex size-4 shrink-0 items-center justify-center">
                        <FolderOpenIcon
                          v-if="isWorkspaceExpanded(ws.id)"
                          class="size-4 transition-opacity group-hover/ws:opacity-0 group-has-[:focus-visible]/ws:opacity-0"
                          :class="
                            ws.id === workspaceStore.activeWorkspaceId
                              ? 'text-primary'
                              : 'text-muted-foreground'
                          "
                        />
                        <FolderIcon
                          v-else
                          class="size-4 transition-opacity group-hover/ws:opacity-0 group-has-[:focus-visible]/ws:opacity-0"
                          :class="
                            ws.id === workspaceStore.activeWorkspaceId
                              ? 'text-primary'
                              : 'text-muted-foreground'
                          "
                        />
                        <PlayIcon
                          class="absolute size-2.5 fill-current text-muted-foreground opacity-0 transition-[opacity,transform] duration-150 group-hover/ws:opacity-100 group-has-[:focus-visible]/ws:opacity-100"
                          :class="isWorkspaceExpanded(ws.id) ? 'rotate-90' : 'rotate-0'"
                        />
                      </span>
                      <span class="truncate">{{ ws.name }}</span>
                    </Button>
                  </CollapsibleTrigger>

                  <Tooltip>
                    <TooltipTrigger as-child>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        type="button"
                        class="shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/ws:opacity-100 focus-visible:opacity-100"
                        aria-label="在此工作区新建会话"
                        @click.stop="handleCreateSession(ws.id)"
                      >
                        <MessageCirclePlusIcon />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>在此工作区新建会话</TooltipContent>
                  </Tooltip>
                </div>
              </div>

              <CollapsibleContent>
                <div class="pl-4 pr-0.5 pt-0.5 pb-1">
                  <SidebarMenu v-if="sessionStore.loadingSessionsByWorkspace[ws.id]">
                    <SidebarMenuItem v-for="idx in 2" :key="idx">
                      <SidebarMenuSkeleton />
                    </SidebarMenuItem>
                  </SidebarMenu>

                  <div
                    v-else-if="sessions.length === 0"
                    class="px-2.5 py-1 text-xs text-muted-foreground/70"
                  >
                    暂无会话
                  </div>

                  <SidebarMenu v-else class="gap-0.5">
                    <SidebarMenuItem
                      v-for="session in getDisplayedSessions(ws.id, sessions)"
                      :key="session.id"
                      class="group/session relative"
                      @mouseenter="hoveredSessionId = session.id"
                      @mouseleave="clearHoveredSession(session.id)"
                    >
                      <SidebarMenuButton
                        :is-active="session.id === sessionStore.activeSessionId"
                        class="h-8 justify-between gap-2 rounded-lg px-2.5 text-[13px] font-normal transition-[padding,background-color] group-hover/session:gap-0 group-has-[[data-state=open]]/session:gap-0 group-has-[:focus-visible]/session:gap-0 data-[active=true]:font-medium"
                        :class="
                          !session.archivedAt
                            ? 'group-hover/session:pr-20 group-has-[[data-state=open]]/session:pr-20 group-has-[:focus-visible]/session:pr-20'
                            : 'group-hover/session:pr-14 group-has-[[data-state=open]]/session:pr-14 group-has-[:focus-visible]/session:pr-14'
                        "
                        @click="handleSelectSession(session.id, ws.id)"
                      >
                        <span class="flex min-w-0 flex-1 items-center gap-1.5">
                          <span
                            v-if="showErrorDot(session.status)"
                            class="size-1.5 rounded-full shrink-0 bg-destructive"
                          />
                          <ArchiveIcon
                            v-else-if="session.archivedAt"
                            class="size-3.5 shrink-0 text-muted-foreground/70"
                          />
                          <MarqueeText
                            :text="session.title"
                            :active="hoveredSessionId === session.id"
                            :leading-inset="!showErrorDot(session.status) && !session.archivedAt"
                            :class="session.archivedAt ? 'text-muted-foreground' : ''"
                          />
                        </span>
                        <span
                          class="flex max-w-16 shrink-0 items-center gap-1 overflow-hidden transition-[max-width,opacity] duration-150 group-hover/session:max-w-0 group-hover/session:opacity-0 group-has-[[data-state=open]]/session:max-w-0 group-has-[[data-state=open]]/session:opacity-0 group-has-[:focus-visible]/session:max-w-0 group-has-[:focus-visible]/session:opacity-0"
                        >
                          <span
                            v-if="isSessionRunning(session.status)"
                            class="grid grid-cols-2 gap-[2.5px] p-0.5"
                            role="status"
                            aria-label="运行中"
                          >
                            <span
                              class="running-dot size-[3.5px] rounded-full bg-foreground/80"
                              style="animation-delay: 0s"
                            />
                            <span
                              class="running-dot size-[3.5px] rounded-full bg-foreground/80"
                              style="animation-delay: -0.9s"
                            />
                            <span
                              class="running-dot size-[3.5px] rounded-full bg-foreground/80"
                              style="animation-delay: -0.3s"
                            />
                            <span
                              class="running-dot size-[3.5px] rounded-full bg-foreground/80"
                              style="animation-delay: -0.6s"
                            />
                          </span>
                          <template v-else>
                            <span class="text-[11px] tabular-nums text-muted-foreground/75">
                              {{ formatCompactTime(session.updatedAt) }}
                            </span>
                            <PinIcon
                              v-if="session.pinnedAt && !session.archivedAt"
                              class="size-3 fill-current text-muted-foreground/75"
                            />
                          </template>
                        </span>
                      </SidebarMenuButton>

                      <div
                        class="pointer-events-none absolute inset-y-0 right-1.5 flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover/session:pointer-events-auto group-hover/session:opacity-100 has-[[data-state=open]]:pointer-events-auto has-[[data-state=open]]:opacity-100 group-has-[:focus-visible]/session:pointer-events-auto group-has-[:focus-visible]/session:opacity-100"
                      >
                        <DropdownMenu>
                          <Tooltip>
                            <TooltipTrigger as-child>
                              <DropdownMenuTrigger as-child>
                                <Button
                                  variant="ghost"
                                  size="icon-xs"
                                  type="button"
                                  class="size-6 rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                                  aria-label="更多操作"
                                  @click.stop
                                >
                                  <EllipsisIcon class="size-3.5" />
                                </Button>
                              </DropdownMenuTrigger>
                            </TooltipTrigger>
                            <TooltipContent>更多操作</TooltipContent>
                          </Tooltip>

                          <DropdownMenuContent side="bottom" align="end" class="w-36">
                            <DropdownMenuItem @select="handleRenameSession(session)">
                              <PencilIcon />
                              <span>重命名</span>
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              v-if="!session.archivedAt"
                              @select="sessionStore.togglePinSession(session.id)"
                            >
                              <PinIcon :class="session.pinnedAt ? 'fill-current' : ''" />
                              <span>{{ session.pinnedAt ? '取消置顶' : '置顶' }}</span>
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              v-if="!session.archivedAt"
                              :disabled="
                                session.status === 'running' || session.status === 'starting'
                              "
                              @select="sessionStore.archiveSession(session.id)"
                            >
                              <ArchiveIcon />
                              <span>归档</span>
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              v-else
                              @select="sessionStore.unarchiveSession(session.id)"
                            >
                              <ArchiveRestoreIcon />
                              <span>取消归档</span>
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>

                        <template v-if="!session.archivedAt">
                          <Tooltip>
                            <TooltipTrigger as-child>
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                type="button"
                                class="size-6 rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                                :disabled="
                                  session.status === 'running' || session.status === 'starting'
                                "
                                aria-label="归档会话"
                                @click.stop="sessionStore.archiveSession(session.id)"
                              >
                                <ArchiveIcon class="size-3.5" />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>
                              {{
                                session.status === 'running' || session.status === 'starting'
                                  ? '运行中无法归档'
                                  : '归档'
                              }}
                            </TooltipContent>
                          </Tooltip>

                          <Tooltip>
                            <TooltipTrigger as-child>
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                type="button"
                                class="size-6 rounded-md hover:bg-sidebar-accent hover:text-foreground"
                                :class="
                                  session.pinnedAt ? 'text-foreground' : 'text-muted-foreground'
                                "
                                :aria-label="session.pinnedAt ? '取消置顶' : '置顶'"
                                @click.stop="sessionStore.togglePinSession(session.id)"
                              >
                                <PinIcon
                                  class="size-3.5"
                                  :class="session.pinnedAt ? 'fill-current' : ''"
                                />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>
                              {{ session.pinnedAt ? '取消置顶' : '置顶' }}
                            </TooltipContent>
                          </Tooltip>
                        </template>

                        <Tooltip v-else>
                          <TooltipTrigger as-child>
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              type="button"
                              class="size-6 rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                              aria-label="取消归档"
                              @click.stop="sessionStore.unarchiveSession(session.id)"
                            >
                              <ArchiveRestoreIcon class="size-3.5" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>取消归档</TooltipContent>
                        </Tooltip>
                      </div>
                    </SidebarMenuItem>

                    <SidebarMenuItem
                      v-if="!normalizedQuery && sessions.length > DEFAULT_VISIBLE_SESSIONS"
                    >
                      <Button
                        variant="ghost"
                        size="xs"
                        type="button"
                        class="h-7 w-full justify-start px-2.5 text-xs font-normal text-muted-foreground hover:bg-transparent hover:text-foreground"
                        @click="toggleExpandSessionList(ws.id)"
                      >
                        {{
                          isSessionListExpanded(ws.id, sessions)
                            ? '收起会话'
                            : `显示更多 ${sessions.length - DEFAULT_VISIBLE_SESSIONS} 个会话`
                        }}
                      </Button>
                    </SidebarMenuItem>
                  </SidebarMenu>
                </div>
              </CollapsibleContent>
            </Collapsible>
          </div>
        </SidebarGroupContent>
      </SidebarGroup>
    </SidebarContent>

    <SidebarFooter class="border-t border-sidebar-border/60 p-2">
      <SidebarMenu>
        <SidebarMenuItem>
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <SidebarMenuButton size="lg" class="h-10 rounded-lg px-2">
                <Avatar class="size-6">
                  <AvatarFallback class="bg-primary/15 text-primary text-xs font-semibold">
                    {{ userInitial(authStore.user) }}
                  </AvatarFallback>
                </Avatar>
                <span class="truncate text-sm font-medium">
                  {{ authStore.user?.displayName || authStore.user?.username || '未登录' }}
                </span>
                <ChevronsUpDownIcon class="ml-auto size-4 text-muted-foreground" />
              </SidebarMenuButton>
            </DropdownMenuTrigger>

            <DropdownMenuContent side="top" align="start" class="w-56">
              <DropdownMenuLabel class="flex items-center justify-between gap-2 font-normal">
                <span class="truncate text-xs text-muted-foreground">
                  @{{ authStore.user?.username || 'guest' }}
                </span>
                <Badge variant="outline" class="px-1.5 py-0 text-[10px]">
                  {{ authStore.user?.role === 'admin' ? 'admin' : 'member' }}
                </Badge>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem @select="handleChangePassword">
                <KeyRoundIcon />
                <span>修改密码</span>
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" @select="handleLogout">
                <LogOutIcon />
                <span>退出登录</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarFooter>

    <SidebarRail />
  </Sidebar>
</template>
