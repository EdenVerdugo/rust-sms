import { createApp } from 'vue'
import editorWorker from 'monaco-editor/editor/editor.worker?worker'
import App from './App.vue'
import './style.css'

;(self as any).MonacoEnvironment = { getWorker: () => new editorWorker() }
createApp(App).mount('#app')
