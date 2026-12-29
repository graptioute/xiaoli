<script lang="ts" setup>
import { computed, ref } from 'vue'
import {
	CheckIcon,
	ChevronDownIcon,
	ShieldAlertIcon,
	ShieldCheckIcon,
	ShieldIcon,
	SlidersHorizontalIcon
} from '@lucide/vue'
import type { EffectivePermissionPreset, PermissionPreset } from '@/api/types.ts'
import { Button } from '@/components/ui/button'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

const props = withDefaults(
	defineProps<{
		preset: EffectivePermissionPreset | string | null | undefined
		allowedPresets?: readonly PermissionPreset[]
		defaultPreset?: PermissionPreset
		disabled?: boolean
		disabledReason?: string
		loading?: boolean
	}>(),
	{
		allowedPresets: undefined,
		defaultPreset: 'workspace-write',
		disabled: false,
		disabledReason: '回复生成中，完成后可切换权限模式',
		loading: false
	}
)

const emit = defineEmits<{
	(e: 'select', preset: PermissionPreset): void
}>()

const open = ref(false)

type PresetOption = {
	value: PermissionPreset
	label: string
	description: string
	icon: typeof ShieldIcon
	accentClass: string
}

const PRESET_OPTIONS: readonly PresetOption[] = [
	{
		value: 'read-only',
		label: '只读模式',
		description: '仅允许读取，修改文件与执行命令前需审批',
		icon: ShieldIcon,
		accentClass: 'text-sky-600 dark:text-sky-400'
	},
	{
		value: 'workspace-write',
		label: '工作区读写',
		description: '工作区内自动放行，越界写操作需审批',
		icon: ShieldCheckIcon,
		accentClass: 'text-emerald-600 dark:text-emerald-400'
	},
	{
		value: 'danger-full-access',
		label: '完全放行',
		description: '不做工具级拦截与弹窗，受系统账号隔离保护',
		icon: ShieldAlertIcon,
		accentClass: 'text-amber-600 dark:text-amber-400'
	}
]

const currentOption = computed<PresetOption | null>(() => {
	return PRESET_OPTIONS.find((item) => item.value === props.preset) ?? null
})

const triggerLabel = computed(() => {
	if (currentOption.value) return currentOption.value.label
	if (props.preset === 'custom') return '自定义'
	return '工作区读写'
})

const triggerIcon = computed(() => {
	if (currentOption.value) return currentOption.value.icon
	if (props.preset === 'custom') return SlidersHorizontalIcon
	return ShieldCheckIcon
})

const triggerIconClass = computed(() => {
	if (currentOption.value) return currentOption.value.accentClass
	return 'text-muted-foreground'
})

const isTriggerDisabled = computed(() => props.disabled || props.loading)

function isOptionAllowed(value: PermissionPreset): boolean {
	if (!props.allowedPresets) return true
	return props.allowedPresets.includes(value)
}

function handleSelect(value: PermissionPreset): void {
	if (isTriggerDisabled.value || !isOptionAllowed(value)) return
	open.value = false
	emit('select', value)
}
</script>

<template>
	<div class="flex min-w-0 items-center">
		<DropdownMenu v-model:open="open">
			<Tooltip>
				<TooltipTrigger as-child>
					<span class="inline-flex min-w-0">
						<DropdownMenuTrigger as-child :disabled="isTriggerDisabled">
							<Button
								:class="[
									'h-7 max-w-44 gap-1.5 rounded-full px-2.5 text-xs font-normal hover:bg-muted',
									preset === 'danger-full-access'
										? 'text-amber-700 hover:text-amber-800 dark:text-amber-400 dark:hover:text-amber-300'
										: 'text-muted-foreground hover:text-foreground'
								]"
								:disabled="isTriggerDisabled"
								size="xs"
								type="button"
								variant="ghost"
							>
								<component :is="triggerIcon" :class="triggerIconClass" class="size-3.5 shrink-0"/>
								<span class="truncate font-medium">{{ triggerLabel }}</span>
								<ChevronDownIcon class="size-3 shrink-0 opacity-65"/>
							</Button>
						</DropdownMenuTrigger>
					</span>
				</TooltipTrigger>
				<TooltipContent v-if="disabled && disabledReason">
					{{ disabledReason }}
				</TooltipContent>
				<TooltipContent v-else>
					切换权限模式
				</TooltipContent>
			</Tooltip>

			<DropdownMenuContent align="start" class="w-72 rounded-2xl p-1.5 shadow-lg" side="top">
				<DropdownMenuLabel class="px-2.5 pt-1.5 pb-1 text-xs font-medium text-muted-foreground">
					权限模式
				</DropdownMenuLabel>

				<DropdownMenuItem
					v-for="item in PRESET_OPTIONS"
					:key="item.value"
					:disabled="!isOptionAllowed(item.value)"
					class="items-start gap-2.5 rounded-lg px-2.5 py-2"
					@select="handleSelect(item.value)"
				>
					<component :is="item.icon" :class="item.accentClass" class="mt-0.5 size-4 shrink-0"/>
					<div class="min-w-0 flex-1 space-y-0.5">
						<div class="flex items-center gap-1.5">
							<span
								:class="item.value === 'danger-full-access' ? 'text-amber-700 dark:text-amber-400' : 'text-foreground'"
								class="text-[13px] font-medium"
							>
								{{ item.label }}
							</span>
							<span
								v-if="!isOptionAllowed(item.value)"
								class="rounded-full bg-destructive/10 px-1.5 py-0 text-[10px] font-normal text-destructive"
							>
								已限制
							</span>
							<span
								v-else-if="item.value === props.defaultPreset"
								class="rounded-full bg-muted px-1.5 py-0 text-[10px] font-normal text-muted-foreground"
							>
								默认
							</span>
						</div>
						<p class="text-xs leading-snug text-muted-foreground">
							{{ item.description }}
						</p>
					</div>
					<CheckIcon
						v-if="item.value === preset"
						class="mt-0.5 size-3.5 shrink-0 text-foreground"
					/>
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	</div>
</template>
