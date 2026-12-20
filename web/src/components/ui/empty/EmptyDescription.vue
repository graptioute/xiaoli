<script lang="ts" setup>
import type {HTMLAttributes} from 'vue'
import {cn} from 'cn'

const props = defineProps<{
	class?: HTMLAttributes['class']
}>()
</script>

<template>
	<p
		:class="cn(
      'text-muted-foreground [&>a:hover]:text-primary text-sm/relaxed [&>a]:underline [&>a]:underline-offset-4',
      props.class,
    )"
		data-slot="empty-description"
	>
		<slot/>
	</p>
</template>
