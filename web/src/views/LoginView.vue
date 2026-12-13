<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { AlertCircle, Loader2 } from 'lucide-vue-next'
import { ApiError } from '@/api/http.ts'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useAuth } from '@/composables/useAuth.ts'

const router = useRouter()
const auth = useAuth()

const username = ref('')
const password = ref('')
const submitting = ref(false)
const errorMessage = ref<string | null>(null)

async function onSubmit(): Promise<void> {
  if (!username.value.trim() || !password.value) {
    errorMessage.value = '请输入用户名和密码'
    return
  }

  errorMessage.value = null
  submitting.value = true

  try {
    await auth.login(username.value.trim(), password.value)
    await router.push('/')
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 429) {
        errorMessage.value = err.message || '登录尝试过于频繁，请稍后再试'
      } else if (err.status === 401) {
        errorMessage.value = '用户名或密码错误'
      } else {
        errorMessage.value = err.message
      }
    } else {
      errorMessage.value = '无法连接到服务器，请稍后重试'
    }
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div
    class="min-h-full flex items-center justify-center p-6 bg-[radial-gradient(circle_at_top,oklch(0.96_0.025_16.5),var(--background)_52%)]"
  >
    <Card class="w-full max-w-sm shadow-md">
      <CardHeader class="pb-2">
        <div class="flex items-center gap-3">
          <div
            class="size-10 rounded-lg bg-primary text-primary-foreground flex items-center justify-center text-lg font-bold shrink-0 shadow-xs"
          >
            荔
          </div>
          <div>
            <CardTitle class="text-xl">小荔 Xiaoli</CardTitle>
            <CardDescription class="mt-0.5">内部 AI 编码助手工作台</CardDescription>
          </div>
        </div>
      </CardHeader>

      <CardContent>
        <form class="flex flex-col gap-4" @submit.prevent="onSubmit">
          <Alert v-if="errorMessage" variant="destructive">
            <AlertCircle />
            <AlertDescription>{{ errorMessage }}</AlertDescription>
          </Alert>

          <div class="flex flex-col gap-2">
            <Label for="login-username">用户名</Label>
            <Input
              id="login-username"
              v-model="username"
              type="text"
              autocomplete="username"
              placeholder="请输入用户名"
              :disabled="submitting"
              autofocus
            />
          </div>

          <div class="flex flex-col gap-2">
            <Label for="login-password">密码</Label>
            <Input
              id="login-password"
              v-model="password"
              type="password"
              autocomplete="current-password"
              placeholder="请输入密码"
              :disabled="submitting"
            />
          </div>

          <Button class="w-full mt-1" type="submit" :disabled="submitting">
            <Loader2 v-if="submitting" class="animate-spin" />
            <span>{{ submitting ? '登录中…' : '登录' }}</span>
          </Button>
        </form>
      </CardContent>
    </Card>
  </div>
</template>
