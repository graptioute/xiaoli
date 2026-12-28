<script lang="ts" setup>
import { computed } from 'vue'
import { XIcon } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { WorkspaceFileTab } from '@/stores/files/workspaceFilesStore.ts'
import { disambiguateTabLabels, FILES_TAB_ID } from '@/stores/files/utils.ts'
import FileTypeIcon from './FileTypeIcon.vue'

const props = defineProps<{
	openTabs: WorkspaceFileTab[]
	activeTabId: string
}>()

const emit = defineEmits<{
	(e: 'select', tabId: string): void
	(e: 'close', tabId: string): void
	(e: 'closePanel'): void
}>()

const tabLabels = computed(() => disambiguateTabLabels(props.openTabs))
</script>

<template>
	<div class="flex h-12 shrink-0 items-center justify-between gap-1 border-b border-border/60 bg-background px-2">
		<div
			aria-label="工作区面板标签页"
			class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
			role="tablist"
		>
			<button
				:aria-selected="activeTabId === FILES_TAB_ID"
				:class="[
					'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors',
					activeTabId === FILES_TAB_ID
						? 'bg-muted text-foreground'
						: 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
				]"
				role="tab"
				type="button"
				@click="emit('select', FILES_TAB_ID)"
			>
				<FileTypeIcon class="size-3.5 shrink-0 text-amber-500" kind="dir" name="" open/>
				<span>Files</span>
			</button>

			<Tooltip v-for="tab in openTabs" :key="tab.id">
				<TooltipTrigger as-child>
					<div
						:aria-selected="activeTabId === tab.id"
						:class="[
							'group/tab inline-flex h-8 max-w-44 shrink-0 cursor-pointer items-center gap-1.5 rounded-md pl-2.5 pr-1 text-xs font-medium transition-colors select-none',
							activeTabId === tab.id
								? 'bg-muted text-foreground'
								: 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
						]"
						role="tab"
						@auxclick.middle.prevent="emit('close', tab.id)"
						@click="emit('select', tab.id)"
					>
						<FileTypeIcon :name="tab.name" class="size-3.5 shrink-0 text-muted-foreground"/>
						<span class="truncate">{{ tabLabels[tab.id] || tab.name }}</span>
						<button
							:aria-label="`关闭 ${tab.name}`"
							class="inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground/80 opacity-60 transition-opacity hover:bg-background/80 hover:text-foreground hover:opacity-100 group-hover/tab:opacity-100"
							type="button"
							@click.stop="emit('close', tab.id)"
						>
							<XIcon class="size-3"/>
						</button>
					</div>
				</TooltipTrigger>
				<TooltipContent side="bottom">{{ tab.path }}</TooltipContent>
			</Tooltip>
		</div>

		<Tooltip>
			<TooltipTrigger as-child>
				<Button
					aria-label="关闭文件面板"
					class="size-7 shrink-0 text-muted-foreground hover:text-foreground"
					size="icon-xs"
					type="button"
					variant="ghost"
					@click="emit('closePanel')"
				>
					<XIcon class="size-4"/>
				</Button>
			</TooltipTrigger>
			<TooltipContent side="bottom">关闭面板</TooltipContent>
		</Tooltip>
	</div>
</template>
