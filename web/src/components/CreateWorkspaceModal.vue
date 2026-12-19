<script setup lang="ts">
import { ref, watch } from 'vue'
import { AlertCircleIcon, FolderPlusIcon } from '@lucide/vue'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { useSessionStore, useUiStore, useWorkspaceStore } from '@/stores'

const workspaceStore = useWorkspaceStore()
const sessionStore = useSessionStore()
const uiStore = useUiStore()

const name = ref('')
const description = ref('')
const submitting = ref(false)
const errorMessage = ref<string | null>(null)

watch(
  () => uiStore.createWorkspaceOpen,
  (isOpen) => {
    if (isOpen) {
      name.value = ''
      description.value = ''
      submitting.value = false
      errorMessage.value = null
    }
  },
)

watch(name, () => {
  if (errorMessage.value) {
    errorMessage.value = null
  }
})

function handleOpenChange(nextOpen: boolean): void {
  if (!nextOpen && !submitting.value) {
    uiStore.closeCreateWorkspace()
  }
}

async function handleSubmit(): Promise<void> {
  const trimmedName = name.value.trim()
  if (!trimmedName) {
    errorMessage.value = '工作区名称不能为空'
    return
  }

  errorMessage.value = null
  submitting.value = true

  try {
    const ws = await workspaceStore.createWorkspace({
      name: trimmedName,
      description: description.value.trim() || undefined,
    })
    await sessionStore.selectWorkspace(ws.id)
    uiStore.closeCreateWorkspace()
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : '创建工作区失败'
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <Dialog :open="uiStore.createWorkspaceOpen" @update:open="handleOpenChange">
    <DialogContent class="gap-0 overflow-hidden p-0 sm:max-w-[440px]">
      <DialogHeader class="border-b px-6 pt-5 pb-4 pr-12 text-left">
        <div class="flex items-center gap-3.5">
          <div
            class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"
          >
            <FolderPlusIcon class="size-5" />
          </div>
          <div class="min-w-0 space-y-0.5">
            <DialogTitle class="text-base font-semibold leading-snug">新建工作区</DialogTitle>
            <DialogDescription class="text-xs leading-relaxed">
              为项目创建一个独立的工作目录与会话空间。
            </DialogDescription>
          </div>
        </div>
      </DialogHeader>

      <form @submit.prevent="handleSubmit">
        <div class="px-6 py-5">
          <FieldGroup class="gap-5">
            <Alert v-if="errorMessage" variant="destructive">
              <AlertCircleIcon />
              <AlertDescription>{{ errorMessage }}</AlertDescription>
            </Alert>

            <Field class="gap-2">
              <div class="flex items-center justify-between gap-2">
                <FieldLabel for="ws-name" class="gap-1 text-xs font-medium">
                  <span>工作区名称</span>
                  <span class="text-destructive">*</span>
                </FieldLabel>
                <span class="text-[11px] tabular-nums text-muted-foreground">
                  {{ name.length }}/128
                </span>
              </div>
              <Input
                id="ws-name"
                v-model="name"
                type="text"
                maxlength="128"
                class="h-9"
                placeholder="例如：订单服务重构"
                :disabled="submitting"
                autofocus
              />
            </Field>

            <Field class="gap-2">
              <div class="flex items-center justify-between gap-2">
                <FieldLabel for="ws-desc" class="gap-1.5 text-xs font-medium">
                  <span>工作区描述</span>
                  <Badge
                    variant="secondary"
                    class="px-1.5 py-0 text-[10px] font-normal text-muted-foreground"
                  >
                    可选
                  </Badge>
                </FieldLabel>
                <span class="text-[11px] tabular-nums text-muted-foreground">
                  {{ description.length }}/512
                </span>
              </div>
              <Textarea
                id="ws-desc"
                v-model="description"
                rows="3"
                maxlength="512"
                class="min-h-24 resize-none leading-relaxed"
                placeholder="简要说明该工作区的项目背景或用途"
                :disabled="submitting"
              />
            </Field>
          </FieldGroup>
        </div>

        <DialogFooter class="border-t bg-muted/40 px-6 py-3.5">
          <Button
            variant="outline"
            size="sm"
            type="button"
            :disabled="submitting"
            @click="uiStore.closeCreateWorkspace()"
          >
            取消
          </Button>
          <Button size="sm" type="submit" :disabled="submitting || !name.trim()">
            <Spinner v-if="submitting" />
            <span>{{ submitting ? '创建中…' : '创建工作区' }}</span>
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>
