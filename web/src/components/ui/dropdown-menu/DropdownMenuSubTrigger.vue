<script lang="ts" setup>
import type { DropdownMenuSubTriggerProps } from 'reka-ui'
import { DropdownMenuSubTrigger, useForwardProps } from 'reka-ui'
import type { HTMLAttributes } from 'vue'
import { reactiveOmit } from '@vueuse/core'
import { ChevronRightIcon } from '@lucide/vue'
import { cn } from 'cn'

const props = defineProps<DropdownMenuSubTriggerProps & {
	class?: HTMLAttributes['class']
	inset?: boolean
	hideChevron?: boolean
}>()

const delegatedProps = reactiveOmit(props, 'inset', 'hideChevron', 'class')
const forwardedProps = useForwardProps(delegatedProps)
</script>

<template>
	<DropdownMenuSubTrigger
		:class="cn(`focus:bg-accent focus:text-accent-foreground data-[state=open]:bg-accent data-[state=open]:text-accent-foreground [&_svg:not([class*='text-'])]:text-muted-foreground relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[inset]:pl-8 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4`, props.class)"
		:data-inset="inset ? '' : undefined"
		data-slot="dropdown-menu-sub-trigger"
		v-bind="forwardedProps"
	>
		<slot/>
		<ChevronRightIcon v-if="!hideChevron" class="ml-auto size-4"/>
	</DropdownMenuSubTrigger>
</template>
