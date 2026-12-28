<script lang="ts" setup>
import { computed, onUnmounted, ref, watch } from 'vue'
import {
	AlertCircleIcon,
	CheckIcon,
	CodeIcon,
	CopyIcon,
	DownloadIcon,
	EyeIcon,
	FileWarningIcon,
	RefreshCwIcon
} from '@lucide/vue'
import { buildWorkspaceFileRawUrl } from '@/api/workspaceFiles.ts'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useWorkspaceFilesStore, type WorkspaceFileTab } from '@/stores/files/workspaceFilesStore.ts'
import { formatFileSize, isMarkdownFile } from '@/stores/files/utils.ts'
import type { WorkspaceFileLinkTarget } from '@/utils/fileLinks.ts'
import CodeFileViewer from './CodeFileViewer.vue'
import ImageFileViewer from './ImageFileViewer.vue'
import MarkdownFileViewer from './MarkdownFileViewer.vue'

const props = defineProps<{
	workspaceId: string
	tab: WorkspaceFileTab
}>()

const emit = defineEmits<{
	(e: 'refresh'): void
}>()

const filesStore = useWorkspaceFilesStore()
const markdownMode = ref<'preview' | 'source'>(props.tab.highlight ? 'source' : 'preview')
const copied = ref(false)
let copyTimer: ReturnType<typeof setTimeout> | null = null

const downloadUrl = computed(() =>
	buildWorkspaceFileRawUrl(props.workspaceId, props.tab.path, { download: true })
)

const isReadyText = computed(
	() => props.tab.state.status === 'ready' && props.tab.state.file.kind === 'text'
)

const showMarkdownToggle = computed(
	() => isReadyText.value && isMarkdownFile(props.tab.name)
)

watch(
	[() => props.tab.id, () => props.tab.highlight?.nonce],
	([nextId, nextNonce], [prevId]) => {
		if (nextNonce && props.tab.highlight) {
			markdownMode.value = 'source'
		} else if (nextId !== prevId) {
			markdownMode.value = 'preview'
		}
		if (nextId !== prevId) {
			copied.value = false
		}
	}
)

function handleOpenFile(target: WorkspaceFileLinkTarget): void {
	void filesStore.openFileTab(props.workspaceId, target.path, {
		lineStart: target.lineStart,
		lineEnd: target.lineEnd
	})
}

onUnmounted(() => {
	if (copyTimer) {
		clearTimeout(copyTimer)
		copyTimer = null
	}
})

async function handleCopy(): Promise<void> {
	if (props.tab.state.status !== 'ready' || props.tab.state.file.kind !== 'text') return
	try {
		await navigator.clipboard.writeText(props.tab.state.file.content)
		copied.value = true
		if (copyTimer) clearTimeout(copyTimer)
		copyTimer = setTimeout(() => {
			copied.value = false
		}, 1500)
	} catch {
		// ignore clipboard permission errors
	}
}
</script>

<template>
	<div class="flex min-h-0 flex-1 flex-col">
		<div class="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/50 px-3">
			<div class="flex min-w-0 items-center gap-2">
				<span :title="tab.path" class="truncate font-mono text-xs text-muted-foreground">
					{{ tab.path }}
				</span>
				<span
					v-if="tab.state.status === 'ready'"
					class="shrink-0 text-[11px] tabular-nums text-muted-foreground/70"
				>
					{{ formatFileSize(tab.state.file.size) }}
				</span>
			</div>

			<div class="flex shrink-0 items-center gap-0.5">
				<Button
					v-if="showMarkdownToggle"
					class="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
					size="xs"
					type="button"
					variant="ghost"
					@click="markdownMode = markdownMode === 'preview' ? 'source' : 'preview'"
				>
					<CodeIcon v-if="markdownMode === 'preview'" class="size-3.5"/>
					<EyeIcon v-else class="size-3.5"/>
					<span>{{ markdownMode === 'preview' ? '源码' : '预览' }}</span>
				</Button>

				<Tooltip v-if="isReadyText">
					<TooltipTrigger as-child>
						<Button
							:aria-label="copied ? '已复制' : '复制内容'"
							class="size-7 text-muted-foreground hover:text-foreground"
							size="icon-xs"
							type="button"
							variant="ghost"
							@click="handleCopy"
						>
							<CheckIcon v-if="copied" class="size-3.5 text-emerald-600"/>
							<CopyIcon v-else class="size-3.5"/>
						</Button>
					</TooltipTrigger>
					<TooltipContent side="bottom">{{ copied ? '已复制' : '复制内容' }}</TooltipContent>
				</Tooltip>

				<Tooltip>
					<TooltipTrigger as-child>
						<Button
							aria-label="刷新文件"
							class="size-7 text-muted-foreground hover:text-foreground"
							size="icon-xs"
							type="button"
							variant="ghost"
							@click="emit('refresh')"
						>
							<RefreshCwIcon :class="['size-3.5', tab.state.status === 'loading' && 'animate-spin']"/>
						</Button>
					</TooltipTrigger>
					<TooltipContent side="bottom">刷新</TooltipContent>
				</Tooltip>

				<Tooltip>
					<TooltipTrigger as-child>
						<Button
							aria-label="下载文件"
							as-child
							class="size-7 text-muted-foreground hover:text-foreground"
							size="icon-xs"
							variant="ghost"
						>
							<a :download="tab.name" :href="downloadUrl">
								<DownloadIcon class="size-3.5"/>
							</a>
						</Button>
					</TooltipTrigger>
					<TooltipContent side="bottom">下载</TooltipContent>
				</Tooltip>
			</div>
		</div>

		<div
			v-if="tab.state.status === 'loading'"
			class="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground"
		>
			<Spinner class="size-4"/>
			<span>正在读取文件…</span>
		</div>

		<div
			v-else-if="tab.state.status === 'error'"
			class="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center"
		>
			<AlertCircleIcon class="size-6 text-destructive"/>
			<p class="text-xs text-destructive">{{ tab.state.message }}</p>
			<Button size="xs" type="button" variant="outline" @click="emit('refresh')">
				重试
			</Button>
		</div>

		<template v-else-if="tab.state.status === 'ready'">
			<MarkdownFileViewer
				v-if="tab.state.file.kind === 'text' && isMarkdownFile(tab.name) && markdownMode === 'preview'"
				:content="tab.state.file.content"
				@open-file="handleOpenFile"
			/>
			<CodeFileViewer
				v-else-if="tab.state.file.kind === 'text'"
				:content="tab.state.file.content"
				:file-name="tab.name"
				:highlight="tab.highlight"
				:truncated="tab.state.file.truncated"
			/>
			<ImageFileViewer
				v-else-if="tab.state.file.kind === 'image'"
				:mime="tab.state.file.mime"
				:mtime-ms="tab.state.file.mtimeMs"
				:name="tab.state.file.name"
				:path="tab.state.file.path"
				:size="tab.state.file.size"
				:workspace-id="workspaceId"
			/>
			<div
				v-else
				class="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-muted-foreground"
			>
				<FileWarningIcon class="size-8 opacity-50"/>
				<div class="space-y-1">
					<p class="text-sm font-medium text-foreground">
						{{ tab.state.file.kind === 'too_large' ? '文件过大，暂不支持在线预览' : '二进制文件暂不支持在线预览' }}
					</p>
					<p class="text-xs">
						大小：{{ formatFileSize(tab.state.file.size) }}
					</p>
				</div>
				<Button as-child size="sm" variant="outline">
					<a :download="tab.name" :href="downloadUrl">
						<DownloadIcon class="size-3.5"/>
						<span>下载文件</span>
					</a>
				</Button>
			</div>
		</template>
	</div>
</template>
