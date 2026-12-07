import { createApp } from 'vue'
import { createPinia } from 'pinia'

import App from './App.vue'
import router from './router'
import './styles/index.css'

const app = createApp(App)

// 注意顺序：pinia 必须在 router 之前，否则路由守卫里 useUserStore() 会报错
app.use(createPinia())
app.use(router)

app.mount('#app')
