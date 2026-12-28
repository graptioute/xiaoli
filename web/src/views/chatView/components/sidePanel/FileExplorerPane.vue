<script lang="ts" setup>
import type { ComponentPublicInstance } from 'vue'
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import {
	AlertCircleIcon,
	ChevronRightIcon,
	EyeIcon,
	EyeOffIcon,
	FolderOpenIcon,
	RefreshCwIcon,
	SearchIcon,
	XIcon
} from '@lucide/vue'
import type { WorkspaceFileEntry } from '@/api/types.ts'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { DirLoadStatus } from '@/stores/files/workspaceFilesStore.ts'
import { formatFileSize, splitBreadcrumbs } from '@/stores/files/utils.ts'
import FileTypeIcon from './FileTypeIcon.vue'

const props = defineProps<{
	workspaceName: string
	currentPath: string
	showHidden: boolean
	dirStatus: DirLoadStatus
	dirExists: boolean
	dirError: string | null
	entries: WorkspaceFileEntry[]
}>()

const emit = defineEmits<{
	(e: 'navigate', path: string): void
	(e: 'openFile', path: string): void
	(e: 'refresh'): void
	(e: 'toggleHidden'): void
}>()

const searchOpen = ref(false)
const filterQuery = ref('')
const filterInputRef = useTemplateRef<ComponentPublicInstance>('filterInput')

const breadcrumbs = computed(() => splitBreadcrumbs(props.currentPath))

const filteredEntries = computed(() => {
	const query = filterQuery.value.trim().toLowerCase()
	if (!query) return props.entries
	return props.entries.filter((entry) => entry.name.toLowerCase().includes(query))
})

watch(
	() => props.currentPath,
	() => {
		filterQuery.value = ''
	}
)

async function toggleSearch(): Promise<void> {
	searchOpen.value = !searchOpen.value
	if (!searchOpen.value) {
		filterQuery.value = ''
		return
	}
	await nextTick()
	const el = filterInputRef.value?.$el
	if (el instanceof HTMLElement) {
		el.focus()
	}
}

function handleEntryClick(entry: WorkspaceFileEntry): void {
	if (entry.kind === 'dir') {
		emit('navigate', entry.path)
		return
	}
	emit('openFile', entry.path)
}
</script>

<template>
	<div class="flex min-h-0 flex-1 flex-col">
		<div class="flex min-h-10 shrink-0 items-center justify-between gap-2 border-b border-border/50 px-3 py-1.5">
			<nav aria-label="目录路径" class="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto text-xs [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
				<button
					:class="[
						'shrink-0 rounded px-1 py-0.5 transition-colors',
						breadcrumbs.length === 0
							? 'font-medium text-foreground'
							: 'text-muted-foreground hover:bg-muted hover:text-foreground'
					]"
					type="button"
					@click="emit('navigate', '')"
				>
					{{ workspaceName }}
				</button>
				<template v-for="(segment, idx) in breadcrumbs" :key="segment.path">
					<ChevronRightIcon class="size-3 shrink-0 text-muted-foreground/60"/>
					<button
						:class="[
							'max-w-32 shrink-0 truncate rounded px-1 py-0.5 transition-colors',
							idx === breadcrumbs.length - 1
								? 'font-medium text-foreground'
								: 'text-muted-foreground hover:bg-muted hover:text-foreground'
						]"
						:title="segment.path"
						type="button"
						@click="emit('navigate', segment.path)"
					>
						{{ segment.name }}
					</button>
				</template>
			</nav>

			<div class="flex shrink-0 items-center gap-0.5">
				<Tooltip>
					<TooltipTrigger as-child>
						<Button
							:aria-label="showHidden ? '隐藏点文件' : '显示隐藏文件'"
							:class="showHidden ? 'bg-muted text-foreground' : 'text-muted-foreground'"
							class="size-7"
							size="icon-xs"
							type="button"
							variant="ghost"
							@click="emit('toggleHidden')"
						>
							<EyeIcon v-if="showHidden" class="size-3.5"/>
							<EyeOffIcon v-else class="size-3.5"/>
						</Button>
					</TooltipTrigger>
					<TooltipContent side="bottom">{{ showHidden ? '隐藏点文件' : '显示隐藏文件' }}</TooltipContent>
				</Tooltip>

				<Tooltip>
					<TooltipTrigger as-child>
						<Button
							aria-label="刷新目录"
							class="size-7 text-muted-foreground hover:text-foreground"
							size="icon-xs"
							type="button"
							variant="ghost"
							@click="emit('refresh')"
						>
							<RefreshCwIcon :class="['size-3.5', dirStatus === 'loading' && 'animate-spin']"/>
						</Button>
					</TooltipTrigger>
					<TooltipContent side="bottom">刷新</TooltipContent>
				</Tooltip>

				<Tooltip>
					<TooltipTrigger as-child>
						<Button
							:aria-label="searchOpen ? '关闭筛选' : '筛选当前目录'"
							:class="searchOpen ? 'bg-muted text-foreground' : 'text-muted-foreground'"
							class="size-7"
							size="icon-xs"
							type="button"
							variant="ghost"
							@click="toggleSearch"
						>
							<SearchIcon class="size-3.5"/>
						</Button>
					</TooltipTrigger>
					<TooltipContent side="bottom">筛选当前目录</TooltipContent>
				</Tooltip>
			</div>
		</div>

		<div v-if="searchOpen" class="shrink-0 border-b border-border/50 px-3 py-2">
			<div class="relative">
				<SearchIcon class="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"/>
				<Input
					ref="filterInput"
					v-model="filterQuery"
					class="h-7 pl-8 pr-7 text-xs"
					placeholder="筛选当前目录文件…"
					type="text"
				/>
				<button
					v-if="filterQuery"
					aria-label="清空筛选"
					class="absolute right-1.5 top-1/2 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
					type="button"
					@click="filterQuery = ''"
				>
					<XIcon class="size-3"/>
				</button>
			</div>
		</div>

		<div class="min-h-0 flex-1 overflow-y-auto px-2 py-1.5">
			<div
				v-if="dirStatus === 'loading' && entries.length === 0"
				class="flex items-center justify-center gap-2 py-16 text-xs text-muted-foreground"
			>
				<Spinner class="size-4"/>
				<span>正在加载目录…</span>
			</div>

			<div
				v-else-if="dirStatus === 'error'"
				class="mx-2 my-8 flex flex-col items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-6 text-center"
			>
				<AlertCircleIcon class="size-5 text-destructive"/>
				<p class="text-xs text-destructive">{{ dirError || '加载目录失败' }}</p>
				<Button size="xs" type="button" variant="outline" @click="emit('refresh')">
					重试
				</Button>
			</div>

			<div
				v-else-if="!dirExists"
				class="flex flex-col items-center gap-2 px-6 py-16 text-center text-muted-foreground"
			>
				<FolderOpenIcon class="size-8 opacity-40"/>
				<p class="text-xs font-medium text-foreground/80">工作区目录尚未初始化</p>
				<p class="text-xs leading-relaxed">
					开始对话或创建文件后，点击右上角刷新即可查看目录内容。
				</p>
			</div>

			<div
				v-else-if="entries.length === 0"
				class="flex flex-col items-center gap-2 px-6 py-16 text-center text-xs text-muted-foreground"
			>
				<FolderOpenIcon class="size-7 opacity-40"/>
				<span>当前目录为空</span>
			</div>

			<div
				v-else-if="filteredEntries.length === 0"
				class="px-4 py-12 text-center text-xs text-muted-foreground"
			>
				未找到匹配 “{{ filterQuery }}” 的文件或目录
			</div>

			<ul v-else class="flex flex-col gap-0.5">
				<li v-for="entry in filteredEntries" :key="entry.path">
					<button
						:title="entry.path"
						class="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] transition-colors hover:bg-muted/80"
						type="button"
						@click="handleEntryClick(entry)"
					>
						<FileTypeIcon :kind="entry.kind" :name="entry.name" class="size-4 shrink-0 text-muted-foreground"/>
						<span class="min-w-0 flex-1 truncate text-foreground">{{ entry.name }}</span>
						<span
							v-if="entry.kind === 'file'"
							class="shrink-0 text-[11px] tabular-nums text-muted-foreground/70"
						>
							{{ formatFileSize(entry.size) }}
						</span>
					</button>
				</li>
			</ul>
		</div>
	</div>
</template>
