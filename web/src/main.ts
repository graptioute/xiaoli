import { createApp } from 'vue'
import App from './App.vue'
import { setUnauthorizedHandler } from './api/http.ts'
import { router } from '@/router'
import { pinia, resetAllStores, useAuthStore } from '@/stores'
import './styles/main.css'

const app = createApp(App)
app.use(pinia)

const authStore = useAuthStore(pinia)

setUnauthorizedHandler(() => {
  authStore.clearUser()
  resetAllStores()
  if (router.currentRoute.value.name !== 'login') {
    void router.push({ name: 'login' })
  }
})

app.use(router).mount('#app')
