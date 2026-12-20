<script lang="ts" setup>
import type {HTMLAttributes, VNode} from 'vue'
import {Comment, Fragment, Text, useSlots} from 'vue'
import type {CodeBlockLineVariants} from '.'
import {codeBlockLineVariants} from '.'
import {cn} from 'cn'

const props = withDefaults(defineProps<{
	variant?: CodeBlockLineVariants['variant']
	class?: HTMLAttributes['class']
}>(), {
	variant: 'default',
})

const slots = useSlots()

function hasContent(nodes: VNode[]): boolean {
	return nodes.some((node) => {
		if (node.type === Comment)
			return false
		if (node.type === Text)
			return node.children !== ''
		if (node.type === Fragment)
			return Array.isArray(node.children) && hasContent(node.children as VNode[])
		return true
	})
}

// An empty line holds a newline so copying a selection keeps blank lines.
function isEmpty() {
	return !hasContent(slots.default?.() ?? [])
}
</script>

<template>
  <span
		:class="cn(codeBlockLineVariants({ variant }), props.class)"
		:data-variant="variant"
		data-slot="code-block-line"
	><span class="min-w-0" data-slot="code-block-line-content"><template v-if="isEmpty()">{{ '\n' }}</template><slot
	  v-else/></span></span>
</template>
