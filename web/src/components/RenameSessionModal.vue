<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { AlertCircleIcon, PencilIcon } from '@lucide/vue'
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
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { useSessionStore, useUiStore } from '@/stores'

const sessionStore = useSessionStore()
const uiStore = useUiStore()

const isOpen = computed(() => uiStore.renamingSession !== null)

const title = ref('')
const submitting = ref(false)
const errorMessage = ref<string | null>(null)

watch(
  () => uiStore.renamingSession,
  (target) => {
    if (!target) return
    title.value = target.title
    submitting.value = false
    errorMessage.value = null
    void nextTick(() => {
      requestAnimationFrame(() => {
        const input = document.querySelector<HTMLInputElement>('#rename-session-title')
        input?.focus()
        input?.select()
      })
    })
  },
)

watch(title, () => {
  if (errorMessage.value) {
    errorMessage.value = null
  }
})

function handleOpenChange(nextOpen: boolean): void {
  if (!nextOpen && !submitting.value) {
    uiStore.closeRenameSession()
  }
}

async function handleSubmit(): Promise<void> {
  const target = uiStore.renamingSession
  if (!target) return

  const trimmed = title.value.trim()
  if (!trimmed) {
    errorMessage.value = '会话名称不能为空'
    return
  }

  if (trimmed === target.title) {
    uiStore.closeRenameSession()
    return
  }

  errorMessage.value = null
  submitting.value = true

  try {
    const ok = await sessionStore.renameSession(target.id, trimmed)
    if (ok) {
      uiStore.closeRenameSession()
    } else {
      errorMessage.value = sessionStore.error || '重命名会话失败'
      sessionStore.clearError()
    }
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <Dialog :open="isOpen" @update:open="handleOpenChange">
    <DialogContent class="gap-0 overflow-hidden p-0 sm:max-w-[440px]">
      <DialogHeader class="border-b px-6 pt-5 pb-4 pr-12 text-left">
        <div class="flex items-center gap-3.5">
          <div
            class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"
          >
            <PencilIcon class="size-5" />
          </div>
          <div class="min-w-0 space-y-0.5">
            <DialogTitle class="text-base font-semibold leading-snug">重命名会话</DialogTitle>
            <DialogDescription class="text-xs leading-relaxed">
              为当前会话设置一个更清晰的名称。
            </DialogDescription>
          </div>
        </div>
      </DialogHeader>

      <form @submit.prevent="handleSubmit">
        <div class="px-6 py-5">
          <FieldGroup class="gap-4">
            <Alert v-if="errorMessage" variant="destructive">
              <AlertCircleIcon />
              <AlertDescription>{{ errorMessage }}</AlertDescription>
            </Alert>

            <Field class="gap-2">
              <div class="flex items-center justify-between gap-2">
                <FieldLabel for="rename-session-title" class="gap-1 text-xs font-medium">
                  <span>会话名称</span>
                  <span class="text-destructive">*</span>
                </FieldLabel>
                <span class="text-[11px] tabular-nums text-muted-foreground">
                  {{ title.length }}/255
                </span>
              </div>
              <Input
                id="rename-session-title"
                v-model="title"
                type="text"
                maxlength="255"
                class="h-9"
                placeholder="请输入会话名称"
                :disabled="submitting"
                autofocus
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
            @click="uiStore.closeRenameSession()"
          >
            取消
          </Button>
          <Button size="sm" type="submit" :disabled="submitting || !title.trim()">
            <Spinner v-if="submitting" />
            <span>{{ submitting ? '保存中…' : '保存' }}</span>
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>
