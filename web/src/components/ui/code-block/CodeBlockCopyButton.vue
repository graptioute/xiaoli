<script lang="ts" setup>
import type {PrimitiveProps} from 'reka-ui'

import type {HTMLAttributes} from 'vue'
import type {ButtonVariants} from '@/components/ui/button'
import {Button} from '@/components/ui/button'
import {CheckIcon, CopyIcon} from '@lucide/vue'
import {useClipboard} from '@vueuse/core'
import {cn} from 'cn'

defineOptions({ inheritAttrs: false })

const props = withDefaults(defineProps<PrimitiveProps & {
	value: string
	variant?: ButtonVariants['variant']
	size?: ButtonVariants['size']
	class?: HTMLAttributes['class']
}>(), {
	as: 'button',
	variant: 'ghost',
	size: 'icon-xs',
})

const { copy, copied } = useClipboard({ copiedDuring: 2000, legacy: true })
</script>

<template>
	<Button
		:aria-label="copied ? 'Copied' : 'Copy'"
		:as="as"
		:as-child="asChild"
		:class="cn('', props.class)"
		:data-copied="copied || undefined"
		:size="size"
		:variant="variant"
		data-slot="code-block-copy-button"
		v-bind="$attrs"
		@click="copy(props.value)"
	>
		<CheckIcon v-if="copied"/>
		<CopyIcon v-else/>
	</Button>
	<span aria-live="polite" class="sr-only">{{ copied ? 'Copied' : '' }}</span>
</template>
