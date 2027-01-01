<script lang="ts" setup>
import { computed, onMounted, ref, watch } from 'vue'
import { CheckIcon, ChevronDownIcon, FolderIcon, FolderPlusIcon, PanelRightIcon } from '@lucide/vue'
import type { PermissionPreset, ThinkingLevel } from '@/api/types.ts'
import BrandLogo from '@/components/BrandLogo.vue'
import { Button } from '@/components/ui/button'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { SidebarTrigger } from '@/components/ui/sidebar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useComposerAttachments } from '@/composables/useComposerAttachments.ts'
import {
	useAuthStore,
	useModelStore,
	useSessionCatalogStore,
	useSessionChatStore,
	useUiStore,
	useWorkspaceStore
} from '@/stores'
import ComposerAttachmentStrip from './ComposerAttachmentStrip.vue'
import MessageComposerBox from './MessageComposerBox.vue'
import ModelSelector from './ModelSelector.vue'
import PermissionSelector from './PermissionSelector.vue'

const authStore = useAuthStore()
const modelStore = useModelStore()
const workspaceStore = useWorkspaceStore()
const catalogStore = useSessionCatalogStore()
const chatStore = useSessionChatStore()
const uiStore = useUiStore()

const draftText = ref('')
const composerRef = ref<InstanceType<typeof MessageComposerBox> | null>(null)
const activeWorkspaceId = computed(() => workspaceStore.activeWorkspaceId)
const composerAttachments = useComposerAttachments(activeWorkspaceId)

watch(activeWorkspaceId, (next, prev) => {
	if (prev && next !== prev) {
		composerAttachments.clearAll({ deleteRemote: true })
	}
})

const showImageUnsupportedHint = computed(() =>
	Boolean(
		composerAttachments.hasImageAttachment.value &&
			modelStore.activeDraftModel &&
			!modelStore.activeDraftModel.inputModalities.includes('image')
	)
)

const isSubmitting = computed(() => catalogStore.creatingSession)
const canSubmit = computed(() =>
	Boolean(
		(draftText.value.trim() || composerAttachments.readyAttachments.value.length > 0) &&
			!composerAttachments.hasUploading.value &&
			!composerAttachments.hasError.value &&
			workspaceStore.activeWorkspaceId &&
			!isSubmitting.value
	)
)
const greetingName = computed(() => authStore.user?.displayName || authStore.user?.username || '朋友')

function focusInput(): void {
	composerRef.value?.focus()
}

onMounted(() => {
	focusInput()
})

watch(
	() => catalogStore.newSessionFocusTick,
	() => {
		focusInput()
	}
)

function handleSelectWorkspace(workspaceId: string): void {
	workspaceStore.setActiveWorkspace(workspaceId)
	focusInput()
}

function handleSelectModel(payload: { modelId: string; thinking: ThinkingLevel | null }): void {
	modelStore.setDraftSelection(payload.modelId, payload.thinking)
}

function handleSelectPermission(preset: PermissionPreset): void {
	catalogStore.setDraftPermissionPreset(preset)
}

async function handleSubmit(): Promise<void> {
	if (!canSubmit.value) return
	const text = draftText.value.trim()
	const attachments = composerAttachments.readyAttachments.value.slice()
	try {
		const created = await chatStore.createSessionAndSend(text, {
			modelId: modelStore.draftModelId ?? undefined,
			thinking: modelStore.draftThinking,
			permissionPreset: catalogStore.draftPermissionPreset,
			attachments
		})
		if (created) {
			draftText.value = ''
			composerAttachments.consumeReadyAttachments()
		}
	} catch {
		// 错误已写入 catalogStore.error，保留输入内容与附件方便重试
	}
}
</script>

<template>
	<div class="relative flex flex-1 min-w-0 min-h-0 flex-col bg-background">
		<div
			class="absolute top-2.5 left-3 z-10 flex items-center md:group-has-[[data-slot=sidebar][data-state=expanded]]/sidebar-wrapper:hidden"
		>
			<SidebarTrigger
				aria-label="展开侧边栏"
				class="text-muted-foreground hover:text-foreground"
			/>
		</div>

		<div v-if="workspaceStore.activeWorkspace && !uiStore.sidePanelOpen" class="absolute top-2.5 right-3 z-10 flex items-center">
			<Tooltip>
				<TooltipTrigger as-child>
					<Button
						aria-label="展开工作区文件"
						class="size-7 shrink-0 text-muted-foreground hover:text-foreground"
						size="icon-xs"
						type="button"
						variant="ghost"
						@click="uiStore.openSidePanel()"
					>
						<PanelRightIcon class="size-4"/>
					</Button>
				</TooltipTrigger>
				<TooltipContent side="bottom">展开工作区文件</TooltipContent>
			</Tooltip>
		</div>

		<div class="flex flex-1 min-h-0 flex-col items-center justify-center px-4 pb-8 pt-10">
			<BrandLogo class="size-16"/>
			<h1
				class="mt-5 text-center text-2xl font-medium tracking-tight text-foreground sm:text-[26px]"
			>
				很高兴见到你，{{ greetingName }}。接下来做什么？
			</h1>
		</div>

		<div class="w-full shrink-0 px-3.5 pb-6 pt-2 md:px-6">
			<MessageComposerBox
				ref="composerRef"
				v-model="draftText"
				:can-submit="canSubmit"
				:disabled="isSubmitting"
				:submitting="isSubmitting"
				placeholder="输入任务或问题，开始新会话…"
				submit-label="发送并开始会话"
				@files-selected="composerAttachments.addFiles"
				@submit="handleSubmit"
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

				<template #header>
					<DropdownMenu>
						<DropdownMenuTrigger as-child>
							<Button
								class="h-6 max-w-60 gap-1.5 rounded-md px-2 text-xs font-normal text-muted-foreground hover:bg-background/70 hover:text-foreground"
								size="xs"
								type="button"
								variant="ghost"
							>
								<FolderIcon class="size-3.5 shrink-0"/>
								<span class="truncate">{{ workspaceStore.activeWorkspace?.name ?? '选择工作区' }}</span>
								<ChevronDownIcon class="size-3 shrink-0 opacity-70"/>
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="start" class="w-56" side="top">
							<DropdownMenuLabel class="text-xs font-medium text-muted-foreground">
								选择工作区
							</DropdownMenuLabel>
							<DropdownMenuItem
								v-for="ws in workspaceStore.workspaces"
								:key="ws.id"
								@select="handleSelectWorkspace(ws.id)"
							>
								<CheckIcon
									:class="ws.id === workspaceStore.activeWorkspaceId ? 'opacity-100' : 'opacity-0'"
									class="size-3.5 shrink-0"
								/>
								<span class="truncate">{{ ws.name }}</span>
							</DropdownMenuItem>
							<DropdownMenuSeparator/>
							<DropdownMenuItem @select="uiStore.openCreateWorkspace()">
								<FolderPlusIcon class="size-3.5 shrink-0"/>
								<span>新建工作区</span>
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</template>

				<template #toolbar-left>
					<ModelSelector
						:disabled="isSubmitting"
						:model-id="modelStore.draftModelId"
						:thinking="modelStore.draftThinking"
						disabled-reason="正在创建会话…"
						@select="handleSelectModel"
					/>
					<PermissionSelector
						:disabled="isSubmitting"
						:preset="catalogStore.draftPermissionPreset"
						disabled-reason="正在创建会话…"
						@select="handleSelectPermission"
					/>
				</template>
			</MessageComposerBox>
		</div>
	</div>
</template>
