<script setup lang="ts">
import { ref, watch } from 'vue'
import { AlertCircle, Loader2 } from 'lucide-vue-next'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useAuth } from '@/composables/useAuth.ts'

const props = defineProps<{
  open: boolean
  forced: boolean
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'changed'): void
}>()

const auth = useAuth()

const currentPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const errorMessage = ref<string | null>(null)
const submitting = ref(false)

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      currentPassword.value = ''
      newPassword.value = ''
      confirmPassword.value = ''
      errorMessage.value = null
      submitting.value = false
    }
  },
)

function handleOpenChange(nextOpen: boolean): void {
  if (!nextOpen && !props.forced && !submitting.value) {
    emit('close')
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
    await auth.changePassword(currentPassword.value, newPassword.value)
    emit('changed')
    emit('close')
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
  <Dialog :open="open" @update:open="handleOpenChange">
    <DialogContent
      class="sm:max-w-md"
      :hide-close="forced"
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

      <form class="flex flex-col gap-3.5" @submit.prevent="handleSubmit">
        <Alert v-if="errorMessage" variant="destructive">
          <AlertCircle />
          <AlertDescription>{{ errorMessage }}</AlertDescription>
        </Alert>

        <div class="flex flex-col gap-1.5">
          <Label for="pwd-current">当前密码</Label>
          <Input
            id="pwd-current"
            v-model="currentPassword"
            type="password"
            autocomplete="current-password"
            :disabled="submitting"
          />
        </div>

        <div class="flex flex-col gap-1.5">
          <Label for="pwd-new">新密码（至少 12 位）</Label>
          <Input
            id="pwd-new"
            v-model="newPassword"
            type="password"
            autocomplete="new-password"
            :disabled="submitting"
          />
        </div>

        <div class="flex flex-col gap-1.5">
          <Label for="pwd-confirm">确认新密码</Label>
          <Input
            id="pwd-confirm"
            v-model="confirmPassword"
            type="password"
            autocomplete="new-password"
            :disabled="submitting"
          />
        </div>

        <DialogFooter class="mt-2">
          <Button
            v-if="!forced"
            variant="outline"
            type="button"
            :disabled="submitting"
            @click="emit('close')"
          >
            取消
          </Button>
          <Button type="submit" :disabled="submitting">
            <Loader2 v-if="submitting" class="animate-spin" />
            <span>{{ submitting ? '保存中…' : '确认修改' }}</span>
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>
