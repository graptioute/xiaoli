<script lang='ts' setup>
import type {PrimitiveProps} from 'reka-ui'
import {Primitive} from 'reka-ui'
import type {HTMLAttributes} from 'vue'
import type {BubbleVariants} from '.'
import {bubbleVariants} from '.'
import {cn} from 'cn'

interface Props extends PrimitiveProps {
	variant?: BubbleVariants['variant']
	align?: 'start' | 'end'
	class?: HTMLAttributes['class']
}

const props = withDefaults(defineProps<Props>(), {
	variant: 'default',
	align: 'start',
	as: 'div',
})
</script>

<template>
	<Primitive
		:as="as"
		:as-child="asChild"
		:class="cn(bubbleVariants({ variant }), props.class)"
		:data-align="align"
		:data-variant="variant"
		data-slot="bubble"
	>
		<slot/>
	</Primitive>
</template>
