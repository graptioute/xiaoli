<script lang="ts" setup>
import { ArchiveIcon, FolderIcon, PanelRightCloseIcon, PanelRightIcon, WifiOffIcon } from '@lucide/vue'
import type { SseConnectionState } from '@/composables/realtime'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { SidebarTrigger } from '@/components/ui/sidebar'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useSessionCatalogStore, useUiStore, useWorkspaceStore } from '@/stores'

defineProps<{
	connectionState: SseConnectionState
}>()

const emit = defineEmits<{
	(e: 'reconnect'): void
}>()

const workspaceStore = useWorkspaceStore()
const catalogStore = useSessionCatalogStore()
const uiStore = useUiStore()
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
					aria-label="展开侧边栏"
					class="-ml-1 shrink-0 text-muted-foreground hover:text-foreground"
				/>
				<Separator class="h-3.5 shrink-0" orientation="vertical"/>
			</div>

			<h1 class="truncate text-sm font-semibold text-foreground">
				{{ catalogStore.activeSession?.title || '小荔工作台' }}
			</h1>

			<span
				v-if="workspaceStore.activeWorkspace"
				class="hidden shrink-0 items-center gap-1.5 text-xs text-muted-foreground/80 sm:inline-flex"
			>
        <FolderIcon class="size-3.5 shrink-0"/>
        <span class="max-w-36 truncate">{{ workspaceStore.activeWorkspace.name }}</span>
      </span>

			<span
				v-if="catalogStore.activeSession?.archivedAt"
				class="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground/80"
			>
        <ArchiveIcon class="size-3 shrink-0"/>
        <span>已归档</span>
      </span>
		</div>

		<div class="flex shrink-0 items-center gap-1">
			<template
				v-if="
					catalogStore.activeSession &&
					(connectionState === 'connecting' ||
						connectionState === 'reconnecting' ||
						connectionState === 'error')
				"
			>
				<Tooltip v-if="connectionState === 'connecting' || connectionState === 'reconnecting'">
					<TooltipTrigger as-child>
						<span
							:aria-label="connectionState === 'connecting' ? '连接中' : '重连中'"
							class="inline-flex size-7 items-center justify-center text-muted-foreground"
							role="status"
						>
							<Spinner class="size-3.5"/>
						</span>
					</TooltipTrigger>
					<TooltipContent>
						{{ connectionState === 'connecting' ? '正在连接实时流…' : '连接断开，正在重连…' }}
					</TooltipContent>
				</Tooltip>

				<Button
					v-else-if="connectionState === 'error'"
					class="h-7 gap-1.5 text-destructive hover:bg-destructive/10 hover:text-destructive"
					size="xs"
					type="button"
					variant="ghost"
					@click="emit('reconnect')"
				>
					<WifiOffIcon class="size-3.5"/>
					<span>重连</span>
				</Button>
			</template>

			<Tooltip v-if="workspaceStore.activeWorkspace">
				<TooltipTrigger as-child>
					<Button
						:aria-label="uiStore.sidePanelOpen ? '收起工作区文件' : '展开工作区文件'"
						:class="uiStore.sidePanelOpen ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground'"
						class="size-7 shrink-0"
						size="icon-xs"
						type="button"
						variant="ghost"
						@click="uiStore.toggleSidePanel()"
					>
						<PanelRightCloseIcon v-if="uiStore.sidePanelOpen" class="size-4"/>
						<PanelRightIcon v-else class="size-4"/>
					</Button>
				</TooltipTrigger>
				<TooltipContent side="bottom">
					{{ uiStore.sidePanelOpen ? '收起工作区文件' : '展开工作区文件' }}
				</TooltipContent>
			</Tooltip>
		</div>
	</header>
</template>
