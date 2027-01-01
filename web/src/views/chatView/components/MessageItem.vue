<script lang="ts" setup>
import { computed, onUnmounted, ref } from 'vue'
import { AlertCircleIcon, CheckIcon, CopyIcon, FileIcon } from '@lucide/vue'
import type { AssistantPart, ChatMessage, MessageAttachment } from '@/api/types.ts'
import { buildWorkspaceFileRawUrl } from '@/api/workspaceFiles.ts'
import StreamingMarkdown from '@/components/StreamingMarkdown.vue'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { Button } from '@/components/ui/button'
import { Message, MessageAvatar, MessageContent, MessageFooter } from '@/components/ui/message'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatAttachmentSize } from '@/composables/useComposerAttachments.ts'
import { useModelStore, useUiStore, useWorkspaceFilesStore, useWorkspaceStore } from '@/stores'
import { resolveFileIconUrl } from '@/stores/files/fileIcons.ts'
import type { WorkspaceFileLinkTarget } from '@/utils/fileLinks.ts'
import AssistantActivityGroup, { type ActivityPart } from './AssistantActivityGroup.vue'

const props = defineProps<{
	message: ChatMessage
}>()

const modelStore = useModelStore()
const uiStore = useUiStore()
const workspaceStore = useWorkspaceStore()
const workspaceFilesStore = useWorkspaceFilesStore()

function handleOpenWorkspaceFile(target: WorkspaceFileLinkTarget): void {
	const workspaceId = workspaceStore.activeWorkspaceId
	if (!workspaceId) return
	uiStore.openSidePanel()
	void workspaceFilesStore.openFileTab(workspaceId, target.path, {
		lineStart: target.lineStart,
		lineEnd: target.lineEnd
	})
}

const userImageAttachments = computed<MessageAttachment[]>(() =>
	(props.message.attachments ?? []).filter((item) => item.kind === 'image')
)

const userFileAttachments = computed<MessageAttachment[]>(() =>
	(props.message.attachments ?? []).filter((item) => item.kind !== 'image')
)

function getAttachmentImageUrl(path: string): string | null {
	const workspaceId = workspaceStore.activeWorkspaceId
	if (!workspaceId) return null
	return buildWorkspaceFileRawUrl(workspaceId, path)
}

function getAttachmentIconUrl(name: string): string | null {
	return resolveFileIconUrl(name)
}

const copied = ref(false)
let copyTimer: ReturnType<typeof setTimeout> | null = null

onUnmounted(() => {
	if (copyTimer !== null) {
		clearTimeout(copyTimer)
	}
})

type DisplayBlock =
	| { type: 'activity'; key: string; parts: ActivityPart[] }
	| { type: 'text'; key: string; part: Extract<AssistantPart, { type: 'text' }> }
	| { type: 'error'; key: string; part: Extract<AssistantPart, { type: 'error' }> }

function hasRunningTool(parts: ActivityPart[]): boolean {
	return parts.some((p) => p.type === 'tool' && p.status === 'running')
}

const displayBlocks = computed<DisplayBlock[]>(() => {
	const blocks: DisplayBlock[] = []
	const rawParts = props.message.parts ?? []

	for (let i = 0; i < rawParts.length; i++) {
		const part = rawParts[i]
		if (!part) continue

		if (part.type === 'thinking' || part.type === 'tool') {
			const prev = blocks[blocks.length - 1]
			if (prev && prev.type === 'activity') {
				prev.parts.push(part)
			} else {
				blocks.push({
					type: 'activity',
					key: `activity-${i}`,
					parts: [part]
				})
			}
		} else if (part.type === 'text') {
			blocks.push({
				type: 'text',
				key: `text-${i}`,
				part
			})
		} else if (part.type === 'error') {
			blocks.push({
				type: 'error',
				key: `error-${i}`,
				part
			})
		}
	}

	return blocks
})

const showStreamingTextCursor = computed(() => {
	if (!props.message.streaming || displayBlocks.value.length === 0) return false
	const last = displayBlocks.value[displayBlocks.value.length - 1]
	return last?.type === 'text'
})

const assistantModelLabel = computed(() =>
	modelStore.resolveDisplayName(props.message.provider, props.message.model)
)

const fullAssistantText = computed(() =>
	(props.message.parts ?? [])
		.filter((p): p is { type: 'text'; text: string } => p.type === 'text')
		.map((p) => p.text)
		.join('\n\n')
		.trim()
)

function copyAssistantText(): void {
	if (!fullAssistantText.value) return
	void navigator.clipboard?.writeText(fullAssistantText.value).then(() => {
		copied.value = true
		if (copyTimer !== null) clearTimeout(copyTimer)
		copyTimer = setTimeout(() => {
			copied.value = false
			copyTimer = null
		}, 1500)
	})
}

</script>

<template>
	<Message :align="message.role === 'user' ? 'end' : 'start'">
		<template v-if="message.role === 'user'">
			<MessageContent>
				<div
					v-if="userImageAttachments.length > 0 || userFileAttachments.length > 0"
					class="mb-1.5 flex max-w-full flex-col items-end gap-1.5"
				>
					<div
						v-if="userImageAttachments.length > 0"
						class="flex flex-wrap justify-end gap-1.5"
					>
						<button
							v-for="att in userImageAttachments"
							:key="att.id"
							:title="`点击预览 ${att.name}`"
							class="group relative size-24 overflow-hidden rounded-xl border border-border/75 bg-muted/40 transition hover:border-foreground/30"
							type="button"
							@click="handleOpenWorkspaceFile({ path: att.path })"
						>
							<img
								v-if="getAttachmentImageUrl(att.path)"
								:alt="att.name"
								:src="getAttachmentImageUrl(att.path)!"
								class="size-full object-cover"
								loading="lazy"
							/>
						</button>
					</div>

					<div
						v-if="userFileAttachments.length > 0"
						class="flex flex-wrap justify-end gap-1.5"
					>
						<button
							v-for="att in userFileAttachments"
							:key="att.id"
							:title="`点击打开 ${att.name}`"
							class="flex max-w-60 items-center gap-2 rounded-xl border border-border/75 bg-muted/45 px-2.5 py-1.5 text-left transition hover:bg-muted/80"
							type="button"
							@click="handleOpenWorkspaceFile({ path: att.path })"
						>
							<div class="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-background">
								<img
									v-if="getAttachmentIconUrl(att.name)"
									:alt="att.name"
									:src="getAttachmentIconUrl(att.name)!"
									class="size-4 object-contain"
								/>
								<FileIcon v-else class="size-4 text-muted-foreground"/>
							</div>
							<div class="min-w-0 flex-1">
								<div class="truncate text-xs font-medium text-foreground">{{ att.name }}</div>
								<div class="text-[10px] text-muted-foreground tabular-nums">
									{{ formatAttachmentSize(att.size) }}
								</div>
							</div>
						</button>
					</div>
				</div>

				<Bubble v-if="message.text" align="end" variant="tinted">
					<BubbleContent>
						<div class="whitespace-pre-wrap break-words">{{ message.text }}</div>
					</BubbleContent>
				</Bubble>
			</MessageContent>
		</template>

		<template v-else>
			<MessageAvatar class="size-7 self-start mt-0.5 border bg-secondary">
				<Avatar class="size-7">
					<AvatarFallback class="bg-secondary text-primary font-bold">荔</AvatarFallback>
				</Avatar>
			</MessageAvatar>

			<MessageContent>
				<Bubble class="w-full max-w-full" variant="ghost">
					<BubbleContent class="w-full space-y-2.5">
						<template v-for="(block, blockIdx) in displayBlocks" :key="block.key">
							<AssistantActivityGroup
								v-if="block.type === 'activity'"
								:active="hasRunningTool(block.parts) || (Boolean(message.streaming) && blockIdx === displayBlocks.length - 1)"
								:has-following-content="blockIdx < displayBlocks.length - 1"
								:parts="block.parts"
							/>

							<StreamingMarkdown
								v-else-if="block.type === 'text'"
								:content="block.part.text"
								:streaming="Boolean(message.streaming) && blockIdx === displayBlocks.length - 1"
								@open-file="handleOpenWorkspaceFile"
							/>

							<Alert v-else-if="block.type === 'error'" variant="destructive">
								<AlertCircleIcon/>
								<AlertDescription>{{ block.part.message }}</AlertDescription>
							</Alert>
						</template>

						<div
							v-if="message.streaming && (!message.parts || message.parts.length === 0)"
							class="flex items-center gap-1.5 pt-0.5 text-[13px] text-muted-foreground"
						>
							<Spinner class="size-3.5 text-muted-foreground"/>
							<span class="shimmer">正在思考…</span>
						</div>

						<div v-else-if="showStreamingTextCursor" class="pt-0.5">
							<span class="streaming-cursor"/>
						</div>
					</BubbleContent>
				</Bubble>

				<MessageFooter
					v-if="message.aborted || (!message.streaming && (fullAssistantText || assistantModelLabel))"
					class="px-0 gap-2"
				>
					<Badge
						v-if="message.aborted"
						class="border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-400"
						variant="outline"
					>
						已停止生成
					</Badge>

					<Tooltip v-if="!message.streaming && fullAssistantText">
						<TooltipTrigger as-child>
							<Button
								:aria-label="copied ? '已复制' : '复制回复'"
								size="icon-xs"
								type="button"
								variant="ghost"
								@click="copyAssistantText"
							>
								<CheckIcon v-if="copied" class="text-emerald-600"/>
								<CopyIcon v-else/>
							</Button>
						</TooltipTrigger>
						<TooltipContent>{{ copied ? '已复制' : '复制完整回复' }}</TooltipContent>
					</Tooltip>

					<span
						v-if="!message.streaming && assistantModelLabel"
						class="text-[11px] text-muted-foreground/80"
					>
						{{ assistantModelLabel }}
					</span>
				</MessageFooter>
			</MessageContent>
		</template>
	</Message>
</template>
