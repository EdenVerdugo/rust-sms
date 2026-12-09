<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { fileAssociation } from './files'
import { getVersion } from '@tauri-apps/api/app'
import { resetSettings, settings } from './settings'
import { THEMES } from './themes'
import { RULES } from './sql/lint'
import LintRules from './LintRules.vue'
import { assistantCheck } from './assistant/client'
import { checkNow } from './updates'

const emit = defineEmits<{ close: [] }>()

// valores fuera de rango se corrigen al escribir
const clamp = (v: unknown, min: number, max: number, def: number) => {
  const n = Math.round(Number(v))
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def
}
const onRows = (e: Event) => (settings.maxRows = clamp((e.target as HTMLInputElement).value, 0, 50_000_000, 200_000))
const onFont = (e: Event) => (settings.fontSize = clamp((e.target as HTMLInputElement).value, 10, 28, 14))

const showLint = ref(false)
// asistente: comprobar que Claude Code responde
const asMsg = ref('')
const asBad = ref(false)
async function checkAssistant() {
  asMsg.value = 'Comprobando…'; asBad.value = false
  try { asMsg.value = `Listo: ${await assistantCheck(settings.assistantPath)}` } catch (e) { asMsg.value = String(e); asBad.value = true }
}
const themeGroups = ['Oscuros', 'Claros'].map((label, i) => ({ label, ids: Object.keys(THEMES).filter(id => !!THEMES[id].light === (i === 1)) }))

// registro de la app para abrir archivos .sql (solo Windows)
const registered = ref(false)
const assocAvailable = ref(true)
const assocMsg = ref('')
async function assoc(action: 'register' | 'remove') {
  assocMsg.value = ''
  try { registered.value = await fileAssociation(action) } catch (e) { assocMsg.value = String(e) }
}

// actualizaciones: si hay una versión nueva, aparece el botón de actualizar en la barra superior
const version = ref('')
const upMsg = ref('')
const upBusy = ref(false)
async function searchUpdate() {
  upBusy.value = true
  upMsg.value = ''
  try {
    const u = await checkNow()
    upMsg.value = u ? `Hay una versión nueva (${u.version}). Usa el botón «Actualizar» de la barra superior.` : `Estás en la última versión (${version.value}).`
  } catch (e) { upMsg.value = `No se pudo buscar: ${e}` } finally { upBusy.value = false }
}

const esc = (e: KeyboardEvent) => e.key === 'Escape' && emit('close')
onMounted(() => {
  getVersion().then(v => (version.value = v)).catch(() => { /* fuera de Tauri */ })
  fileAssociation('status').then(v => (registered.value = v)).catch(() => (assocAvailable.value = false))
  window.addEventListener('keydown', esc)
})
onUnmounted(() => window.removeEventListener('keydown', esc))
</script>

<template>
  <div class="overlay" @mousedown.self="emit('close')">
    <div class="dialog" role="dialog" aria-label="Opciones">
      <header><h2>Opciones</h2><button class="ghost" title="Cerrar (Esc)" @click="emit('close')">×</button></header>

      <section>
        <h3>Resultados</h3>
        <label>
          Máximo de filas por consulta
          <input type="number" min="0" step="10000" :value="settings.maxRows" @change="onRows" />
          <small>
            0 = sin límite. Al alcanzar el tope se deja de leer y se avisa en Mensajes; la conexión de esa pestaña se reinicia
            (se pierden variables y tablas temporales). Un tope alto consume memoria: cada millón de filas puede ocupar cientos de MB.
          </small>
        </label>
      </section>

      <section>
        <h3>Seguridad</h3>
        <label class="chk">
          <input v-model="settings.confirmDestructive" type="checkbox" />
          Confirmar antes de ejecutar sentencias que modifican o borran
        </label>
        <small>DELETE, UPDATE, DROP, TRUNCATE y MERGE: se muestra qué sentencia es, sobre qué objeto y en qué conexión y base se ejecutará. No se avisa de tablas temporales (#t) ni de lo que hay dentro de un CREATE PROCEDURE, TRIGGER, FUNCTION o VIEW. Al ejecutar en varios servidores siempre se confirma.</small>
        <label class="chk" :class="{ off: !settings.confirmDestructive }">
          <input v-model="settings.confirmOnlyUnfiltered" type="checkbox" :disabled="!settings.confirmDestructive" />
          Confirmar solo las sentencias sin WHERE (más TRUNCATE y DROP)
        </label>
        <small>Un DELETE o UPDATE con WHERE se ejecuta sin preguntar; el que va sin filtro (afecta todas las filas), TRUNCATE y DROP sí piden confirmación.</small>
      </section>

      <section>
        <h3>Apariencia</h3>
        <label>
          Tema
          <select v-model="settings.theme">
            <optgroup v-for="g in themeGroups" :key="g.label" :label="g.label">
              <option v-for="id in g.ids" :key="id" :value="id">{{ THEMES[id].label }}</option>
            </optgroup>
          </select>
        </label>
      </section>

      <section>
        <h3>Editor</h3>
        <label>
          Tamaño de fuente
          <input type="number" min="10" max="28" :value="settings.fontSize" @change="onFont" />
        </label>
      </section>

      <section>
        <h3>Revisión de código (linter)</h3>
        <div class="row">
          <span>{{ settings.lint ? `Activada · ${RULES.length - settings.lintOff.length} de ${RULES.length} reglas` : 'Desactivada' }}</span>
          <button @click="showLint = true">Configurar reglas…</button>
        </div>
        <small>Subraya en el editor el código dudoso (UPDATE sin WHERE, SELECT *, tablas inexistentes…) con la explicación en el tooltip.</small>
      </section>

      <section>
        <h3>Asistente (Claude)</h3>
        <label>Ruta de claude (vacía = automática)
          <input v-model="settings.assistantPath" style="width: 100%" placeholder="p. ej. C:\Users\tu-usuario\.local\bin\claude.exe" />
        </label>
        <label>Modelo (vacío = el que use Claude Code)
          <input v-model="settings.assistantModel" placeholder="p. ej. sonnet" />
          <small>Cada respuesta indica su costo aproximado. Con procedimientos largos el modelo por defecto puede costar varios centavos por respuesta; «sonnet» cuesta bastante menos y «opus» razona mejor en lo complicado.</small>
        </label>
        <div class="row"><span :class="{ bad: asBad }">{{ asMsg || 'Requiere Claude Code instalado y con sesión iniciada.' }}</span><button @click="checkAssistant">Comprobar</button></div>
        <small>Se abre con «✦ Asistente» o Ctrl+Shift+A. Qué datos puede ver se elige en cada conexión.</small>
      </section>

      <section v-if="assocAvailable">
        <h3>Archivos .sql</h3>
        <div class="row">
          <span>{{ registered ? 'rust-sms está registrado para abrir archivos .sql' : 'Sin registrar' }}</span>
          <button v-if="!registered" @click="assoc('register')">Registrar para .sql</button>
          <button v-else @click="assoc('remove')">Quitar registro</button>
        </div>
        <small>
          Registrar añade rust-sms a «Abrir con» de los archivos .sql. Windows no deja que un programa se ponga como predeterminado:
          haz clic derecho en un .sql → Abrir con → Elegir otra aplicación → rust-sms → Siempre. Si mueves el ejecutable, vuelve a registrar.
        </small>
        <small v-if="assocMsg" class="bad">{{ assocMsg }}</small>
      </section>

      <section>
        <h3>Actualizaciones</h3>
        <div class="row">
          <span>Versión {{ version || '—' }}</span>
          <button :disabled="upBusy" @click="searchUpdate">{{ upBusy ? 'Buscando…' : 'Buscar actualizaciones' }}</button>
        </div>
        <small v-if="upMsg">{{ upMsg }}</small>
        <small>Al abrir la app se busca sola una vez.</small>
      </section>

      <LintRules v-if="showLint" @close="showLint = false" />
      <footer>
        <button class="ghost" @click="resetSettings">Restablecer valores</button>
        <span class="sp" />
        <button class="primary" @click="emit('close')">Listo</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: absolute; inset: 0; z-index: 30; display: grid; place-items: center; background: var(--overlay); }
.dialog { width: min(520px, 92vw); max-height: 90vh; overflow: auto; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
header { display: flex; align-items: center; justify-content: space-between; padding: 14px 18px 4px; }
h2 { margin: 0; font-size: 17px; }
h3 { margin: 0 0 8px; color: var(--muted); font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; }
section { padding: 12px 18px; border-bottom: 1px solid var(--border); }
label { display: flex; flex-direction: column; gap: 6px; }
label input { width: 160px; }
small { color: var(--muted); line-height: 1.5; }
small.bad { color: var(--danger); }
.chk { display: flex; flex-direction: row; align-items: center; gap: 8px; margin-top: 6px; }
.chk input { width: auto; }
.chk.off { opacity: 0.5; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 6px; }
footer { display: flex; align-items: center; padding: 12px 18px; }
.sp { flex: 1; }
</style>
