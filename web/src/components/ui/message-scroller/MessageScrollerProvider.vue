<script lang="ts" setup>
import type {MessageScrollerProviderProps} from './useMessageScroller'
import {provideMessageScroller} from './useMessageScroller'

const props = withDefaults(defineProps<MessageScrollerProviderProps>(), {
	anchorNewMessages: true,
})

provideMessageScroller(props)
</script>

<template>
	<slot/>
</template>
