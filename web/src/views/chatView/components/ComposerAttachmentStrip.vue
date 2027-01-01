<script lang="ts" setup>
import { AlertCircleIcon, FileIcon, RotateCwIcon, XIcon } from '@lucide/vue'
import {
	type ComposerAttachmentItem,
	formatAttachmentSize
} from '@/composables/useComposerAttachments.ts'
import { resolveFileIconUrl } from '@/stores/files/fileIcons.ts'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

defineProps<{
	items: ComposerAttachmentItem[]
	validationError?: string | null
	showImageUnsupportedHint?: boolean
}>()

const emit = defineEmits<{
	(e: 'remove', localId: string): void
	(e: 'retry', localId: string): void
}>()

function getFileIcon(name: string): string | null {
	return resolveFileIconUrl(name)
}
</script>

<template>
	<div v-if="items.length > 0 || validationError" class="space-y-1.5 px-3 pt-2.5 pb-0.5">
		<div v-if="items.length > 0" class="flex flex-wrap items-center gap-2">
			<div
				v-for="item in items"
				:key="item.localId"
				:class="[
					'group relative flex items-center gap-2 rounded-xl border bg-muted/40 transition-colors',
					item.previewUrl ? 'size-16 justify-center overflow-hidden p-0' : 'max-w-56 px-2.5 py-1.5',
					item.state.status === 'error'
						? 'border-destructive/60 bg-destructive/5'
						: 'border-border/75'
				]"
			>
				<!-- 图片缩略图 -->
				<template v-if="item.previewUrl">
					<img
						:alt="item.name"
						:src="item.previewUrl"
						class="size-full object-cover"
					/>
					<div
						v-if="item.state.status === 'uploading'"
						class="absolute inset-0 flex items-center justify-center bg-background/70 text-[11px] font-medium tabular-nums text-foreground"
					>
						{{ item.state.progress }}%
					</div>
					<button
						v-else-if="item.state.status === 'error'"
						:title="item.state.message + '，点击重试'"
						class="absolute inset-0 flex flex-col items-center justify-center gap-0.5 bg-background/80 text-destructive"
						type="button"
						@click="emit('retry', item.localId)"
					>
						<RotateCwIcon class="size-4"/>
						<span class="text-[10px] font-medium">重试</span>
					</button>
				</template>

				<!-- 普通文件卡片 -->
				<template v-else>
					<div class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-background/90 border border-border/60">
						<img
							v-if="getFileIcon(item.name)"
							:alt="item.name"
							:src="getFileIcon(item.name)!"
							class="size-4 object-contain"
						/>
						<FileIcon v-else class="size-4 text-muted-foreground"/>
					</div>
					<div class="min-w-0 flex-1 pr-1">
						<div class="truncate text-xs font-medium text-foreground">{{ item.name }}</div>
						<div class="flex items-center gap-1 text-[10px] text-muted-foreground">
							<span v-if="item.state.status === 'uploading'" class="tabular-nums">
								上传中 {{ item.state.progress }}%
							</span>
							<span v-else-if="item.state.status === 'error'" class="truncate text-destructive">
								{{ item.state.message }}
							</span>
							<span v-else class="tabular-nums">{{ formatAttachmentSize(item.size) }}</span>
						</div>
					</div>
					<button
						v-if="item.state.status === 'error'"
						aria-label="重试上传"
						class="shrink-0 rounded-md p-1 text-destructive hover:bg-destructive/10"
						type="button"
						@click="emit('retry', item.localId)"
					>
						<RotateCwIcon class="size-3.5"/>
					</button>
				</template>

				<!-- 移除按钮 -->
				<Tooltip>
					<TooltipTrigger as-child>
						<button
							aria-label="移除附件"
							class="absolute top-1 right-1 flex size-4.5 items-center justify-center rounded-full bg-background/90 text-muted-foreground opacity-90 shadow-xs ring-1 ring-border/70 transition hover:text-foreground group-hover:opacity-100"
							type="button"
							@click="emit('remove', item.localId)"
						>
							<XIcon class="size-3"/>
						</button>
					</TooltipTrigger>
					<TooltipContent>移除附件</TooltipContent>
				</Tooltip>
			</div>
		</div>

		<p v-if="validationError" class="flex items-center gap-1.5 text-[11px] text-destructive">
			<AlertCircleIcon class="size-3.5 shrink-0"/>
			<span>{{ validationError }}</span>
		</p>
		<p
			v-else-if="showImageUnsupportedHint"
			class="flex items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-400"
		>
			<AlertCircleIcon class="size-3.5 shrink-0"/>
			<span>当前模型不支持直接看图，图片将作为工作区文件提供给助手。</span>
		</p>
	</div>
</template>
