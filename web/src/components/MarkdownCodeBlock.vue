<script setup lang="ts">
import { computed } from 'vue'
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
  CodeBlockToken,
  useHighlightedCode,
} from '@/components/ui/code-block'

const props = defineProps<{
  code: string
  lang?: string
}>()

const language = computed(() => props.lang?.trim() || '')
const highlightedLines = useHighlightedCode(
  () => props.code,
  () => language.value,
)
</script>

<template>
  <CodeBlock size="sm" class="my-2">
    <CodeBlockHeader>
      <CodeBlockTitle>{{ language || 'text' }}</CodeBlockTitle>
      <CodeBlockActions>
        <CodeBlockCopyButton :value="code" />
      </CodeBlockActions>
    </CodeBlockHeader>
    <CodeBlockContent>
      <CodeBlockLine v-for="(line, lineIdx) in highlightedLines" :key="lineIdx">
        <CodeBlockToken
          v-for="(token, tokenIdx) in line"
          :key="tokenIdx"
          :token="token"
        />
      </CodeBlockLine>
    </CodeBlockContent>
  </CodeBlock>
</template>
