<script lang="ts" setup>
import { computed, nextTick, ref } from 'vue'
import { ArrowRightIcon, PaperclipIcon, PlusIcon, UploadIcon } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

const draft = defineModel<string>({ default: '' })

const props = withDefaults(
	defineProps<{
		placeholder?: string
		disabled?: boolean
		submitting?: boolean
		canSubmit?: boolean
		submitLabel?: string
		hideSubmit?: boolean
	}>(),
	{
		placeholder: '输入消息…',
		disabled: false,
		submitting: false,
		canSubmit: undefined,
		submitLabel: '发送消息',
		hideSubmit: false
	}
)

const emit = defineEmits<{
	(e: 'submit'): void
	(e: 'files-selected', files: File[]): void
}>()

const formRef = ref<HTMLFormElement | null>(null)
const fileInputRef = ref<HTMLInputElement | null>(null)
const isDragging = ref(false)
let dragDepth = 0

const effectiveCanSubmit = computed(() =>
	props.canSubmit !== undefined
		? props.canSubmit
		: Boolean(draft.value.trim() && !props.submitting)
)

function focus(): void {
	void nextTick(() => {
		formRef.value?.querySelector<HTMLTextAreaElement>('textarea')?.focus()
	})
}

function openFilePicker(): void {
	if (props.disabled) return
	fileInputRef.value?.click()
}

function handleFileInputChange(event: Event): void {
	const input = event.target as HTMLInputElement
	const files = input.files ? Array.from(input.files) : []
	if (files.length > 0) {
		emit('files-selected', files)
	}
	input.value = ''
}

function handlePaste(event: ClipboardEvent): void {
	if (props.disabled) return
	const files = event.clipboardData?.files ? Array.from(event.clipboardData.files) : []
	if (files.length > 0) {
		event.preventDefault()
		emit('files-selected', files)
	}
}

function hasDraggedFiles(event: DragEvent): boolean {
	return Boolean(event.dataTransfer?.types?.includes('Files'))
}

function handleDragEnter(event: DragEvent): void {
	if (props.disabled || !hasDraggedFiles(event)) return
	event.preventDefault()
	dragDepth += 1
	isDragging.value = true
}

function handleDragOver(event: DragEvent): void {
	if (props.disabled || !hasDraggedFiles(event)) return
	event.preventDefault()
	if (event.dataTransfer) {
		event.dataTransfer.dropEffect = 'copy'
	}
}

function handleDragLeave(event: DragEvent): void {
	if (!hasDraggedFiles(event)) return
	event.preventDefault()
	dragDepth = Math.max(0, dragDepth - 1)
	if (dragDepth === 0) {
		isDragging.value = false
	}
}

function handleDrop(event: DragEvent): void {
	if (!hasDraggedFiles(event)) return
	event.preventDefault()
	dragDepth = 0
	isDragging.value = false
	if (props.disabled) return
	const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : []
	if (files.length > 0) {
		emit('files-selected', files)
	}
}

function handleKeydown(event: KeyboardEvent): void {
	if (event.isComposing || event.keyCode === 229) {
		return
	}
	if (event.key === 'Enter' && !event.shiftKey) {
		event.preventDefault()
		if (effectiveCanSubmit.value) {
			emit('submit')
		}
	}
}

function handleFormSubmit(): void {
	if (!effectiveCanSubmit.value) return
	emit('submit')
}

defineExpose({ focus, openFilePicker })
</script>

<template>
	<div
		class="mx-auto w-full max-w-[var(--chat-max-width,56rem)] rounded-[20px] border border-border/75 bg-muted/45 p-1.5 shadow-[0_-4px_18px_-6px_rgba(0,0,0,0.07),0_2px_12px_-4px_rgba(0,0,0,0.05)]"
		@dragenter="handleDragEnter"
		@dragleave="handleDragLeave"
		@dragover="handleDragOver"
		@drop="handleDrop"
	>
		<div v-if="$slots.header" class="flex items-center justify-between gap-2 px-2 pb-1.5 pt-0.5">
			<slot name="header"/>
		</div>

		<div
			:class="[
				'relative rounded-[14px] border bg-background shadow-2xs transition-colors',
				isDragging ? 'border-primary/70 ring-2 ring-primary/20' : 'border-border/75'
			]"
		>
			<div
				v-if="isDragging"
				class="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-[14px] border border-dashed border-primary/70 bg-background/90 text-sm font-medium text-primary"
			>
				<UploadIcon class="size-4"/>
				<span>释放以上传文件到当前工作区</span>
			</div>

			<input
				ref="fileInputRef"
				class="hidden"
				multiple
				type="file"
				@change="handleFileInputChange"
			/>

			<form ref="formRef" @submit.prevent="handleFormSubmit">
				<slot name="attachments"/>

				<Textarea
					v-model="draft"
					:disabled="disabled"
					:placeholder="placeholder"
					class="min-h-12 max-h-48 resize-none border-0 bg-transparent px-3.5 pt-3 pb-1.5 text-sm shadow-none focus-visible:border-transparent focus-visible:ring-0 dark:bg-transparent"
					rows="1"
					@keydown="handleKeydown"
					@paste="handlePaste"
				/>

				<div class="flex items-center justify-between gap-2 px-2.5 pb-2.5 pt-1">
					<div class="flex min-w-0 items-center gap-1.5">
						<DropdownMenu>
							<Tooltip>
								<TooltipTrigger as-child>
									<DropdownMenuTrigger as-child>
										<Button
											aria-label="快捷操作"
											class="size-8 shrink-0 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
											size="icon-sm"
											type="button"
											variant="ghost"
										>
											<PlusIcon class="size-4"/>
										</Button>
									</DropdownMenuTrigger>
								</TooltipTrigger>
								<TooltipContent>快捷操作</TooltipContent>
							</Tooltip>
							<DropdownMenuContent align="start" class="w-48" side="top">
								<DropdownMenuLabel class="text-xs font-medium text-muted-foreground">
									快捷操作
								</DropdownMenuLabel>
								<DropdownMenuItem :disabled="disabled" @select="openFilePicker">
									<PaperclipIcon class="size-3.5 shrink-0"/>
									<span>上传文件 / 图片</span>
								</DropdownMenuItem>
							</DropdownMenuContent>
						</DropdownMenu>

						<slot name="toolbar-left"/>
					</div>

					<div class="flex shrink-0 items-center gap-1.5">
						<slot name="actions-before"/>

						<Tooltip v-if="!hideSubmit">
							<TooltipTrigger as-child>
								<Button
									:aria-label="submitLabel"
									:disabled="!effectiveCanSubmit"
									class="size-8 rounded-full"
									size="icon-sm"
									type="submit"
									variant="default"
								>
									<Spinner v-if="submitting"/>
									<ArrowRightIcon v-else class="size-4"/>
								</Button>
							</TooltipTrigger>
							<TooltipContent>{{ submitLabel }}</TooltipContent>
						</Tooltip>

						<slot name="actions-after"/>
					</div>
				</div>
			</form>
		</div>
	</div>
</template>
