<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { AlertCircleIcon } from '@lucide/vue'
import { ApiError } from '@/api/http.ts'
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
import { useAuthStore, useUiStore } from '@/stores'

const authStore = useAuthStore()
const uiStore = useUiStore()

const forced = computed(() => authStore.mustChangePassword)
const visible = computed(() => forced.value || uiStore.changePasswordOpen)

const currentPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const errorMessage = ref<string | null>(null)
const submitting = ref(false)

watch(visible, (isOpen) => {
  if (isOpen) {
    currentPassword.value = ''
    newPassword.value = ''
    confirmPassword.value = ''
    errorMessage.value = null
    submitting.value = false
  }
})

function handleOpenChange(nextOpen: boolean): void {
  if (!nextOpen && !forced.value && !submitting.value) {
    uiStore.closeChangePassword()
  }
}

async function handleSubmit(): Promise<void> {
  if (!currentPassword.value) {
    errorMessage.value = '请输入当前密码'
    return
  }
  if (newPassword.value.length < 12) {
    errorMessage.value = '新密码长度至少 12 位'
    return
  }
  if (newPassword.value !== confirmPassword.value) {
    errorMessage.value = '两次输入的新密码不一致'
    return
  }

  errorMessage.value = null
  submitting.value = true

  try {
    await authStore.changePassword(currentPassword.value, newPassword.value)
    uiStore.closeChangePassword()
  } catch (err) {
    if (err instanceof ApiError) {
      errorMessage.value = err.message
    } else {
      errorMessage.value = '修改密码失败，请稍后重试'
    }
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <Dialog :open="visible" @update:open="handleOpenChange">
    <DialogContent
      class="sm:max-w-md"
      :show-close-button="!forced"
      @escape-key-down="(e) => forced && e.preventDefault()"
      @pointer-down-outside="(e) => forced && e.preventDefault()"
      @interact-outside="(e) => forced && e.preventDefault()"
    >
      <DialogHeader>
        <DialogTitle>修改密码</DialogTitle>
        <DialogDescription>
          <template v-if="forced">
            为了账号安全，首次登录或管理员重置后需要先修改初始密码（至少 12 位）。
          </template>
          <template v-else>
            更新登录密码后，系统会自动刷新当前会话凭证。
          </template>
        </DialogDescription>
      </DialogHeader>

      <form @submit.prevent="handleSubmit">
        <FieldGroup class="gap-3.5">
          <Alert v-if="errorMessage" variant="destructive">
            <AlertCircleIcon />
            <AlertDescription>{{ errorMessage }}</AlertDescription>
          </Alert>

          <Field class="gap-1.5">
            <FieldLabel for="pwd-current">当前密码</FieldLabel>
            <Input
              id="pwd-current"
              v-model="currentPassword"
              type="password"
              autocomplete="current-password"
              :disabled="submitting"
            />
          </Field>

          <Field class="gap-1.5">
            <FieldLabel for="pwd-new">新密码（至少 12 位）</FieldLabel>
            <Input
              id="pwd-new"
              v-model="newPassword"
              type="password"
              autocomplete="new-password"
              :disabled="submitting"
            />
          </Field>

          <Field class="gap-1.5">
            <FieldLabel for="pwd-confirm">确认新密码</FieldLabel>
            <Input
              id="pwd-confirm"
              v-model="confirmPassword"
              type="password"
              autocomplete="new-password"
              :disabled="submitting"
            />
          </Field>

          <DialogFooter class="mt-2">
            <Button
              v-if="!forced"
              variant="outline"
              type="button"
              :disabled="submitting"
              @click="uiStore.closeChangePassword()"
            >
              取消
            </Button>
            <Button type="submit" :disabled="submitting">
              <Spinner v-if="submitting" />
              <span>{{ submitting ? '保存中…' : '确认修改' }}</span>
            </Button>
          </DialogFooter>
        </FieldGroup>
      </form>
    </DialogContent>
  </Dialog>
</template>
