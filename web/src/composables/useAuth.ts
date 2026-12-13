import { computed, ref } from 'vue'
import * as authApi from '../api/auth.ts'
import type { PublicUser } from '../api/types.ts'

const user = ref<PublicUser | null>(null)
const initialized = ref(false)
const loading = ref(false)

let initPromise: Promise<void> | null = null

export function useAuth() {
  const isAuthenticated = computed(() => user.value !== null)

  async function init(): Promise<void> {
    if (initialized.value) {
      return
    }
    if (initPromise) {
      return initPromise
    }

    initPromise = (async () => {
      loading.value = true
      try {
        user.value = await authApi.getMe()
      } catch {
        user.value = null
      } finally {
        loading.value = false
        initialized.value = true
        initPromise = null
      }
    })()

    return initPromise
  }

  async function login(username: string, password: string): Promise<PublicUser> {
    loading.value = true
    try {
      const loggedIn = await authApi.login(username, password)
      user.value = loggedIn
      initialized.value = true
      return loggedIn
    } finally {
      loading.value = false
    }
  }

  async function logout(): Promise<void> {
    try {
      await authApi.logout()
    } finally {
      user.value = null
      initialized.value = true
    }
  }

  async function changePassword(currentPassword: string, newPassword: string): Promise<PublicUser> {
    const updated = await authApi.changePassword(currentPassword, newPassword)
    user.value = updated
    return updated
  }

  function clearUser(): void {
    user.value = null
  }

  return {
    user,
    initialized,
    loading,
    isAuthenticated,
    init,
    login,
    logout,
    changePassword,
    clearUser,
  }
}
