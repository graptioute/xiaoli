import { createApp } from 'vue'
import App from './App.vue'
import { setUnauthorizedHandler } from './api/http.ts'
import { useAuth } from './composables/useAuth.ts'
import { useChatStore } from './composables/useChatStore.ts'
import { router } from './router/index.ts'
import './styles/main.css'

const auth = useAuth()
const chatStore = useChatStore()

setUnauthorizedHandler(() => {
  auth.clearUser()
  chatStore.resetAll()
  if (router.currentRoute.value.name !== 'login') {
    void router.push({ name: 'login' })
  }
})

createApp(App).use(router).mount('#app')
