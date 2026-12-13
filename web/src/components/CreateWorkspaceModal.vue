<script setup lang="ts">
import { ref, watch } from 'vue'
import { AlertCircle, Loader2 } from 'lucide-vue-next'
import type { CreateWorkspaceInput } from '@/api/workspaces.ts'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

const DEFAULT_THINKING_SENTINEL = '__default__'

const props = defineProps<{
  open: boolean
  loading?: boolean
  error?: string | null
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'submit', input: CreateWorkspaceInput): void
}>()

const name = ref('')
const description = ref('')
const defaultModel = ref('')
const defaultThinking = ref<string>(DEFAULT_THINKING_SENTINEL)
const localError = ref<string | null>(null)

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      name.value = ''
      description.value = ''
      defaultModel.value = ''
      defaultThinking.value = DEFAULT_THINKING_SENTINEL
      localError.value = null
    }
  },
)

function onThinkingChange(val: unknown): void {
  if (typeof val === 'string') {
    defaultThinking.value = val
  }
}

function handleSubmit(): void {
  const trimmedName = name.value.trim()
  if (!trimmedName) {
    localError.value = '工作区名称不能为空'
    return
  }

  localError.value = null
  emit('submit', {
    name: trimmedName,
    description: description.value.trim() || undefined,
    defaultModel: defaultModel.value.trim() || undefined,
    defaultThinking:
      defaultThinking.value === DEFAULT_THINKING_SENTINEL ? undefined : defaultThinking.value,
  })
}
</script>

<template>
  <Dialog :open="open" @update:open="(val) => !val && !loading && emit('close')">
    <DialogContent class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>新建工作区</DialogTitle>
        <DialogDescription>每个工作区拥有独立的项目目录与会话列表。</DialogDescription>
      </DialogHeader>

      <form class="flex flex-col gap-3.5" @submit.prevent="handleSubmit">
        <Alert v-if="localError || error" variant="destructive">
          <AlertCircle />
          <AlertDescription>{{ localError || error }}</AlertDescription>
        </Alert>

        <div class="flex flex-col gap-1.5">
          <Label for="ws-name">名称 *</Label>
          <Input
            id="ws-name"
            v-model="name"
            type="text"
            maxlength="128"
            placeholder="例如：订单服务重构"
            :disabled="loading"
            autofocus
          />
        </div>

        <div class="flex flex-col gap-1.5">
          <Label for="ws-desc">描述（可选）</Label>
          <Input
            id="ws-desc"
            v-model="description"
            type="text"
            maxlength="512"
            placeholder="简要说明该工作区用途"
            :disabled="loading"
          />
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div class="flex flex-col gap-1.5">
            <Label for="ws-model">默认模型（可选）</Label>
            <Input
              id="ws-model"
              v-model="defaultModel"
              type="text"
              maxlength="128"
              placeholder="留空跟随 Worker"
              :disabled="loading"
            />
          </div>

          <div class="flex flex-col gap-1.5">
            <Label for="ws-thinking">默认思考深度</Label>
            <Select
              :model-value="defaultThinking"
              :disabled="loading"
              @update:model-value="onThinkingChange"
            >
              <SelectTrigger id="ws-thinking">
                <SelectValue placeholder="默认" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem :value="DEFAULT_THINKING_SENTINEL">默认</SelectItem>
                <SelectItem value="minimal">minimal</SelectItem>
                <SelectItem value="low">low</SelectItem>
                <SelectItem value="medium">medium</SelectItem>
                <SelectItem value="high">high</SelectItem>
                <SelectItem value="max">max</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <DialogFooter class="mt-2">
          <Button variant="outline" type="button" :disabled="loading" @click="emit('close')">
            取消
          </Button>
          <Button type="submit" :disabled="loading">
            <Loader2 v-if="loading" class="animate-spin" />
            <span>{{ loading ? '创建中…' : '创建工作区' }}</span>
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>
