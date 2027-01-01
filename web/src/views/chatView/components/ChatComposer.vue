<script lang="ts" setup>
import { computed, ref, watch } from 'vue'
import { ArchiveRestoreIcon, SquareIcon } from '@lucide/vue'
import type { PermissionPreset, ThinkingLevel } from '@/api/types.ts'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useComposerAttachments } from '@/composables/useComposerAttachments.ts'
import { useModelStore, useSessionCatalogStore, useSessionChatStore } from '@/stores'
import ApprovalPromptCard from './ApprovalPromptCard.vue'
import ComposerAttachmentStrip from './ComposerAttachmentStrip.vue'
import MessageComposerBox from './MessageComposerBox.vue'
import ModelSelector from './ModelSelector.vue'
import PermissionSelector from './PermissionSelector.vue'
import QueuedMessagesCard from './QueuedMessagesCard.vue'

const modelStore = useModelStore()
const catalogStore = useSessionCatalogStore()
const chatStore = useSessionChatStore()

const draftText = ref('')
const switchingModel = ref(false)
const switchingPermission = ref(false)

const activeWorkspaceId = computed(() => catalogStore.activeSession?.workspaceId ?? null)
const composerAttachments = useComposerAttachments(activeWorkspaceId)

watch(
	() => catalogStore.activeSessionId,
	() => {
		composerAttachments.clearAll({ deleteRemote: true })
	}
)

const activeModelId = computed(() => catalogStore.activeSession?.modelId ?? null)
const activeModel = computed(() => modelStore.findById(activeModelId.value))
const isCurrentModelUnavailable = computed(() => {
	const session = catalogStore.activeSession
	if (!session?.modelId || !modelStore.loaded) return false
	return !activeModel.value
})
const showImageUnsupportedHint = computed(() =>
	Boolean(
		composerAttachments.hasImageAttachment.value &&
			activeModel.value &&
			!activeModel.value.inputModalities.includes('image')
	)
)

const isModelSelectorDisabled = computed(
	() =>
		catalogStore.isActiveSessionBusy ||
		chatStore.sendingMessage ||
		switchingModel.value ||
		switchingPermission.value
)

const isPermissionSelectorDisabled = computed(
	() =>
		catalogStore.isActiveSessionBusy ||
		chatStore.sendingMessage ||
		switchingPermission.value ||
		switchingModel.value
)

const permissionDisabledReason = computed(() => {
	if (switchingPermission.value) return '正在切换权限模式…'
	if (catalogStore.isActiveSessionBusy || chatStore.sendingMessage) {
		return '回复生成中，完成后可切换权限模式'
	}
	return ''
})

const modelDisabledReason = computed(() => {
	if (switchingModel.value) return '正在切换模型…'
	if (catalogStore.isActiveSessionBusy || chatStore.sendingMessage) {
		return '回复生成中，完成后可切换模型'
	}
	return ''
})

const hasDraftContent = computed(() =>
	Boolean(draftText.value.trim() || composerAttachments.items.value.length > 0)
)

const canSend = computed(() =>
	Boolean(
		(draftText.value.trim() || composerAttachments.readyAttachments.value.length > 0) &&
			!composerAttachments.hasUploading.value &&
			!composerAttachments.hasError.value &&
			!chatStore.sendingMessage &&
			!switchingModel.value &&
			!switchingPermission.value
	)
)

const showStopOnly = computed(
	() => catalogStore.isActiveSessionBusy && !hasDraftContent.value && !chatStore.sendingMessage
)

const submitLabel = computed(() =>
	catalogStore.isActiveSessionBusy ? '加入待发送队列' : '发送消息'
)

async function handleSelectModel(payload: {
	modelId: string
	thinking: ThinkingLevel | null
}): Promise<void> {
	const session = catalogStore.activeSession
	if (!session || isModelSelectorDisabled.value) return
	if (payload.modelId === session.modelId && payload.thinking === (session.thinking ?? null)) {
		return
	}

	switchingModel.value = true
	try {
		await catalogStore.updateSessionModel(session.id, payload.modelId, payload.thinking)
		modelStore.rememberModelSelection(payload.modelId, payload.thinking)
	} catch {
		// 错误已写入 catalogStore.error
	} finally {
		switchingModel.value = false
	}
}

async function handleSelectPermission(preset: PermissionPreset): Promise<void> {
	const session = catalogStore.activeSession
	if (!session || isPermissionSelectorDisabled.value) return
	if (preset === session.effectivePermissionPreset) {
		return
	}

	switchingPermission.value = true
	try {
		await catalogStore.updateSessionPermission(session.id, preset)
		catalogStore.rememberPermissionPreset(preset)
	} catch {
		// 错误已写入 catalogStore.error
	} finally {
		switchingPermission.value = false
	}
}

async function handleSend(): Promise<void> {
	if (!canSend.value || !catalogStore.activeSession) return
	const text = draftText.value.trim()
	const attachments = composerAttachments.consumeReadyAttachments()

	if (catalogStore.isActiveSessionBusy) {
		chatStore.enqueueMessage(text, undefined, attachments)
		draftText.value = ''
		return
	}

	draftText.value = ''
	try {
		await chatStore.sendMessage(text, 'new', undefined, attachments)
	} catch {
		// 错误状态已由 store 写入 error / assistant error part
	}
}
</script>

<template>
	<footer
		v-if="catalogStore.activeSession"
		class="w-full shrink-0 bg-background px-3.5 pb-6 pt-1 md:px-6"
	>
		<div
			v-if="catalogStore.activeSession.archivedAt"
			class="mx-auto flex max-w-[var(--chat-max-width,56rem)] items-center justify-between gap-3 rounded-[20px] border border-border/75 bg-muted/45 px-4 py-3"
		>
      <span class="text-xs text-muted-foreground">
        该会话已归档，取消归档后可继续发送消息。
      </span>
			<Button
				size="sm"
				type="button"
				variant="outline"
				@click="catalogStore.unarchiveSession(catalogStore.activeSession.id)"
			>
				<ArchiveRestoreIcon/>
				<span>取消归档</span>
			</Button>
		</div>

		<div v-else class="space-y-2.5">
			<ApprovalPromptCard/>
			<QueuedMessagesCard/>

			<div
				v-if="isCurrentModelUnavailable && modelStore.models.length > 0"
				class="mx-auto max-w-[var(--chat-max-width,56rem)] rounded-lg border border-amber-300/70 bg-amber-50/70 px-3 py-1.5 text-xs text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-300"
			>
				当前会话使用的模型已停用，请在发送消息前切换到其他可用模型。
			</div>

			<MessageComposerBox
				v-model="draftText"
				:can-submit="canSend"
				:hide-submit="showStopOnly"
				:submit-label="submitLabel"
				:submitting="chatStore.sendingMessage"
				placeholder="输入消息…"
				@files-selected="composerAttachments.addFiles"
				@submit="handleSend"
			>
				<template #attachments>
					<ComposerAttachmentStrip
						:items="composerAttachments.items.value"
						:show-image-unsupported-hint="showImageUnsupportedHint"
						:validation-error="composerAttachments.validationError.value"
						@remove="composerAttachments.removeAttachment"
						@retry="composerAttachments.retryAttachment"
					/>
				</template>

				<template #toolbar-left>
					<ModelSelector
						:disabled="isModelSelectorDisabled"
						:disabled-reason="modelDisabledReason"
						:loading="switchingModel"
						:model-fallback-label="catalogStore.activeSession.model"
						:model-id="activeModelId"
						:thinking="catalogStore.activeSession.thinking"
						@select="handleSelectModel"
					/>
					<PermissionSelector
						:disabled="isPermissionSelectorDisabled"
						:disabled-reason="permissionDisabledReason"
						:loading="switchingPermission"
						:preset="catalogStore.activeSession.effectivePermissionPreset"
						@select="handleSelectPermission"
					/>
				</template>

				<template #actions-after>
					<Tooltip v-if="catalogStore.isActiveSessionBusy && !chatStore.sendingMessage">
						<TooltipTrigger as-child>
							<Button
								aria-label="停止生成"
								class="size-8 rounded-full bg-muted text-destructive hover:bg-muted/80 hover:text-destructive"
								size="icon-sm"
								type="button"
								variant="ghost"
								@click="chatStore.abortActiveSession"
							>
								<SquareIcon class="size-3.5 fill-current"/>
							</Button>
						</TooltipTrigger>
						<TooltipContent>停止生成</TooltipContent>
					</Tooltip>
				</template>
			</MessageComposerBox>
		</div>
	</footer>
</template>
