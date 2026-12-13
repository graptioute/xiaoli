<script setup lang="ts">
import type { HTMLAttributes } from 'vue'
import type { SeparatorProps } from 'reka-ui'
import { Separator } from 'reka-ui'
import { cn } from '@/lib/utils.ts'

const props = withDefaults(defineProps<SeparatorProps & { class?: HTMLAttributes['class'] }>(), {
  orientation: 'horizontal',
  decorative: true,
})
</script>

<template>
  <Separator
    :orientation="props.orientation"
    :decorative="props.decorative"
    :class="
      cn(
        'bg-border shrink-0',
        props.orientation === 'horizontal' ? 'h-px w-full' : 'h-full w-px',
        props.class,
      )
    "
  />
</template>
