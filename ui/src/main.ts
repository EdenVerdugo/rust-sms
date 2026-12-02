import { createApp } from 'vue'
import editorWorker from 'monaco-editor/editor/editor.worker?worker'
import App from './App.vue'
import './style.css'

;(self as any).MonacoEnvironment = { getWorker: () => new editorWorker() }
// el menú nativo del WebView (Atrás, Compartir, Inspeccionar…) no sirve en la app; en campos de texto y en el editor se deja
document.addEventListener('contextmenu', e => {
  if (!(e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"], .monaco-editor')) e.preventDefault()
})
createApp(App).mount('#app')
