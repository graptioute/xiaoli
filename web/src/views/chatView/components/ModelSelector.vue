<script lang="ts" setup>
import { computed, ref } from 'vue'
import {
	CheckIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	InfoIcon,
	RotateCwIcon
} from '@lucide/vue'
import type { PublicModelView, ThinkingLevel } from '@/api/types.ts'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useModelStore } from '@/stores'

const props = withDefaults(
	defineProps<{
		modelId: string | null
		modelFallbackLabel?: string | null
		thinking: ThinkingLevel | string | null
		disabled?: boolean
		disabledReason?: string
		loading?: boolean
	}>(),
	{
		modelFallbackLabel: null,
		disabled: false,
		disabledReason: '回复生成中，完成后可切换模型',
		loading: false
	}
)

const emit = defineEmits<{
	(e: 'select', payload: { modelId: string; thinking: ThinkingLevel | null }): void
}>()

const modelStore = useModelStore()
const open = ref(false)

const THINKING_OPTIONS: readonly { value: ThinkingLevel; label: string }[] = [
	{ value: 'off', label: '关闭' },
	{ value: 'low', label: '低' },
	{ value: 'medium', label: '中' },
	{ value: 'high', label: '高' },
	{ value: 'max', label: '极高' }
]

const selectedModel = computed<PublicModelView | null>(() => {
	return modelStore.findById(props.modelId) ?? null
})

const isUnavailableSelected = computed(() =>
	Boolean(props.modelId && modelStore.loaded && !selectedModel.value)
)

const triggerLabel = computed(() => {
	if (selectedModel.value) {
		return selectedModel.value.displayName
	}
	if (props.modelFallbackLabel) {
		return props.modelFallbackLabel
	}
	if (modelStore.loading || props.loading) {
		return '加载模型…'
	}
	if (modelStore.models.length === 0) {
		return '未配置模型'
	}
	return '选择模型'
})

const triggerThinkingLabel = computed(() => {
	if (!selectedModel.value?.reasoning) return null
	const level = resolveModelThinking(selectedModel.value)
	if (level === 'off') return null
	return formatThinkingLabel(level)
})

const isModelDisabled = computed(
	() => props.disabled || props.loading || modelStore.models.length === 0
)

function formatThinkingLabel(level: ThinkingLevel | string | null | undefined): string {
	return THINKING_OPTIONS.find((opt) => opt.value === level)?.label ?? (level || '中')
}

function resolveModelThinking(item: PublicModelView): ThinkingLevel {
	if (item.id === props.modelId && props.thinking) {
		return props.thinking as ThinkingLevel
	}
	return item.defaultThinking ?? 'medium'
}

function formatContextWindow(tokens: number): string {
	if (tokens >= 1_000_000) {
		return `${Math.round(tokens / 100_000) / 10}M`
	}
	if (tokens >= 1_000) {
		return `${Math.round(tokens / 1_000)}K`
	}
	return String(tokens)
}

function formatModelModalities(item: PublicModelView): string {
	return item.inputModalities.map((m) => (m === 'image' ? '图片' : '文本')).join(' / ')
}

function selectModelAndThinking(item: PublicModelView, thinking: ThinkingLevel | null): void {
	if (isModelDisabled.value) return
	open.value = false
	emit('select', {
		modelId: item.id,
		thinking: item.reasoning ? (thinking ?? resolveModelThinking(item)) : null
	})
}

function handleSubTriggerClick(item: PublicModelView): void {
	selectModelAndThinking(item, resolveModelThinking(item))
}

function handleRefresh(): void {
	if (modelStore.loading) return
	void modelStore.loadModels(true)
}
</script>

<template>
	<div class="flex min-w-0 items-center">
		<DropdownMenu v-model:open="open">
			<Tooltip>
				<TooltipTrigger as-child>
					<span class="inline-flex min-w-0">
						<DropdownMenuTrigger as-child :disabled="isModelDisabled">
							<Button
								:disabled="isModelDisabled"
								class="h-7 max-w-64 gap-1.5 rounded-full px-2.5 text-xs font-normal text-muted-foreground hover:bg-muted hover:text-foreground"
								size="xs"
								type="button"
								variant="ghost"
							>
								<span class="truncate font-medium text-foreground/85">{{ triggerLabel }}</span>
								<span
									v-if="triggerThinkingLabel"
									class="shrink-0 text-muted-foreground"
								>
									{{ triggerThinkingLabel }}
								</span>
								<Badge
									v-if="isUnavailableSelected"
									class="h-4 border-amber-300 bg-amber-50 px-1 text-[10px] font-normal text-amber-700 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-400"
									variant="outline"
								>
									已停用
								</Badge>
								<ChevronDownIcon class="size-3 shrink-0 opacity-65"/>
							</Button>
						</DropdownMenuTrigger>
					</span>
				</TooltipTrigger>
				<TooltipContent v-if="disabled && disabledReason">
					{{ disabledReason }}
				</TooltipContent>
				<TooltipContent v-else>
					切换对话模型
				</TooltipContent>
			</Tooltip>

			<DropdownMenuContent align="start" class="w-80 rounded-2xl p-1.5 shadow-lg" side="top">
				<div class="flex items-center justify-between px-2.5 pt-1.5 pb-1">
					<span class="text-xs font-medium text-muted-foreground">模型</span>
					<Tooltip>
						<TooltipTrigger as-child>
							<button
								:disabled="modelStore.loading"
								aria-label="刷新模型列表"
								class="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
								type="button"
								@click.stop="handleRefresh"
							>
								<RotateCwIcon :class="modelStore.loading ? 'animate-spin' : ''" class="size-3.5"/>
							</button>
						</TooltipTrigger>
						<TooltipContent>刷新模型列表</TooltipContent>
					</Tooltip>
				</div>

				<template v-if="modelStore.models.length > 0">
					<template v-for="item in modelStore.models" :key="item.id">
						<DropdownMenuSub v-if="item.reasoning">
							<DropdownMenuSubTrigger
								class="gap-2.5 rounded-lg px-2.5 py-2 text-[13px]"
								hide-chevron
								@click.prevent="handleSubTriggerClick(item)"
							>
								<div class="flex min-w-0 flex-1 items-center gap-1.5">
									<span class="truncate font-medium text-foreground">{{ item.displayName }}</span>
									<span class="shrink-0 text-muted-foreground">
										{{ formatThinkingLabel(resolveModelThinking(item)) }}
									</span>

									<Tooltip>
										<TooltipTrigger as-child>
											<span
												v-if="item.isDefault"
												class="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-normal text-muted-foreground"
												@click.stop
											>
												<span>默认</span>
												<InfoIcon class="size-3 text-muted-foreground/80"/>
											</span>
											<span
												v-else
												class="inline-flex shrink-0 items-center text-muted-foreground/70 hover:text-foreground"
												@click.stop
											>
												<InfoIcon class="size-3.5"/>
											</span>
										</TooltipTrigger>
										<TooltipContent class="max-w-60 space-y-1 text-xs" side="top">
											<div class="font-medium">{{ item.providerName }} · {{ item.modelId }}</div>
											<div v-if="item.description" class="opacity-85">{{ item.description }}</div>
											<div class="opacity-75">
												上下文 {{ formatContextWindow(item.contextWindow) }} · 最大输出 {{ formatContextWindow(item.maxTokens) }} · {{ formatModelModalities(item) }}
											</div>
										</TooltipContent>
									</Tooltip>
								</div>

								<div class="ml-1 flex shrink-0 items-center">
									<CheckIcon
										v-if="item.id === modelId"
										class="size-3.5 text-foreground"
									/>
									<ChevronRightIcon v-else class="size-3.5 text-muted-foreground/75"/>
								</div>
							</DropdownMenuSubTrigger>

							<DropdownMenuSubContent :side-offset="6" class="w-40 rounded-xl p-1.5 shadow-lg">
								<div class="px-2 py-1 text-[11px] font-medium text-muted-foreground">
									思考强度
								</div>
								<DropdownMenuItem
									v-for="opt in THINKING_OPTIONS"
									:key="opt.value"
									class="justify-between rounded-lg px-2.5 py-1.5 text-[13px]"
									@select="selectModelAndThinking(item, opt.value)"
								>
									<span>{{ opt.label }}</span>
									<CheckIcon
										v-if="item.id === modelId && resolveModelThinking(item) === opt.value"
										class="size-3.5 text-foreground"
									/>
								</DropdownMenuItem>
							</DropdownMenuSubContent>
						</DropdownMenuSub>

						<DropdownMenuItem
							v-else
							class="gap-2.5 rounded-lg px-2.5 py-2 text-[13px]"
							@select="selectModelAndThinking(item, null)"
						>
							<div class="flex min-w-0 flex-1 items-center gap-1.5">
								<span class="truncate font-medium text-foreground">{{ item.displayName }}</span>

								<Tooltip>
									<TooltipTrigger as-child>
										<span
											v-if="item.isDefault"
											class="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-normal text-muted-foreground"
											@click.stop
										>
											<span>默认</span>
											<InfoIcon class="size-3 text-muted-foreground/80"/>
										</span>
										<span
											v-else
											class="inline-flex shrink-0 items-center text-muted-foreground/70 hover:text-foreground"
											@click.stop
										>
											<InfoIcon class="size-3.5"/>
										</span>
									</TooltipTrigger>
									<TooltipContent class="max-w-60 space-y-1 text-xs" side="top">
										<div class="font-medium">{{ item.providerName }} · {{ item.modelId }}</div>
										<div v-if="item.description" class="opacity-85">{{ item.description }}</div>
										<div class="opacity-75">
											上下文 {{ formatContextWindow(item.contextWindow) }} · 最大输出 {{ formatContextWindow(item.maxTokens) }} · {{ formatModelModalities(item) }}
										</div>
									</TooltipContent>
								</Tooltip>
							</div>

							<CheckIcon
								v-if="item.id === modelId"
								class="ml-1 size-3.5 shrink-0 text-foreground"
							/>
						</DropdownMenuItem>
					</template>
				</template>

				<DropdownMenuItem v-else disabled class="rounded-lg px-2.5 py-2 text-[13px]">
					<span>暂无可用模型</span>
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	</div>
</template>
