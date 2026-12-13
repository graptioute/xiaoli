<script setup lang="ts">
import type { HTMLAttributes } from 'vue'
import { AvatarFallback } from 'reka-ui'
import { cn } from '@/lib/utils.ts'

const props = defineProps<{ class?: HTMLAttributes['class'] }>()
</script>

<template>
  <AvatarFallback
    :class="cn('bg-muted flex size-full items-center justify-center rounded-full text-xs font-semibold', props.class)"
  >
    <slot />
  </AvatarFallback>
</template>
