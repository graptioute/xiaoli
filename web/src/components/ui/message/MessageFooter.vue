<script lang='ts' setup>
import type {PrimitiveProps} from 'reka-ui'
import {Primitive} from 'reka-ui'
import type {HTMLAttributes} from 'vue'
import {cn} from 'cn'

interface Props extends PrimitiveProps {
	class?: HTMLAttributes['class']
}

const props = withDefaults(defineProps<Props>(), {
	as: 'div',
})
</script>

<template>
	<Primitive
		:as="as"
		:as-child="asChild"
		:class="cn(
      'text-xs font-medium text-muted-foreground px-3 group-has-data-[variant=ghost]/message:px-0 flex max-w-full min-w-0 items-center group-data-[align=end]/message:justify-end',
      props.class,
    )"
		data-slot="message-footer"
	>
		<slot/>
	</Primitive>
</template>
