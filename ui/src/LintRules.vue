<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { exportLintConfig, parseLintConfig, RULES, type Level, type Rule } from './sql/lint'
import { settings } from './settings'
import { pickJsonOpen, pickJsonSave, readTextFile, writeTextFile } from './files'

const emit = defineEmits<{ close: [] }>()

const LEVEL: Record<Level, string> = { error: 'Error', warning: 'Aviso', info: 'Sugerencia' }
const ruleOn = (id: string) => !settings.lintOff.includes(id)
// los arreglos y el objeto se reemplazan enteros: los valores por defecto no se comparten
const toggle = (id: string, on: boolean) => (settings.lintOff = on ? settings.lintOff.filter((x: string) => x !== id) : [...settings.lintOff, id])
const setAll = (on: boolean) => (settings.lintOff = on ? [] : RULES.map(r => r.id))
const active = computed(() => RULES.filter(r => ruleOn(r.id)).length)

// nivel propio por regla: lo que no cambia del de fábrica no se guarda
const level = (r: Rule): Level => settings.lintLevels[r.id] ?? r.level
const setLevel = (r: Rule, v: Level) => {
  const m = { ...settings.lintLevels }
  if (v === r.level) delete m[r.id]
  else m[r.id] = v
  settings.lintLevels = m
}
const custom = computed(() => RULES.filter(r => level(r) !== r.level).length)

// configuración compartida: un .json con las reglas activas y los niveles, para repartirlo al equipo
const msg = ref('')
const bad = ref(false)
let msgTimer = 0
function say(text: string, isBad = false) { msg.value = text; bad.value = isBad; clearTimeout(msgTimer); msgTimer = window.setTimeout(() => { msg.value = '' }, 5000) }
async function exportFile() {
  try {
    const path = await pickJsonSave('reglas-linter.json')
    if (!path) return
    await writeTextFile(path, exportLintConfig({ lint: settings.lint, off: settings.lintOff, levels: settings.lintLevels }), 'utf-8')
    say(`Exportada: ${RULES.length - settings.lintOff.length} reglas activas, ${custom.value} con nivel propio`)
  } catch (e) { say(String(e), true) }
}
async function importFile() {
  try {
    const path = await pickJsonOpen()
    if (!path) return
    const cfg = parseLintConfig((await readTextFile(path)).text)
    if (!cfg) { say('El archivo no es una configuración del linter.', true); return }
    settings.lint = cfg.lint
    settings.lintOff = cfg.off
    settings.lintLevels = cfg.levels
    say(`Importada (reemplaza tu configuración): ${RULES.length - cfg.off.length} reglas activas, ${Object.keys(cfg.levels).length} con nivel propio` + (cfg.ignored ? `; se ignoraron ${cfg.ignored} entradas que esta versión no conoce` : ''))
  } catch (e) { say(String(e), true) }
}
function reset() { settings.lint = true; settings.lintOff = []; settings.lintLevels = {}; say('Restablecida: todas las reglas activas y con su nivel de fábrica') }

// Esc cierra solo este modal (no el de Opciones que lo abrió)
const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); emit('close') } }
onMounted(() => window.addEventListener('keydown', esc, true))
onUnmounted(() => { window.removeEventListener('keydown', esc, true); clearTimeout(msgTimer) })
</script>

<template>
  <div class="overlay" @mousedown.self="emit('close')">
    <div class="dlg" role="dialog" aria-label="Revisión de código">
      <header>
        <h2>Revisión de código (linter)</h2>
        <button class="ghost" title="Cerrar (Esc)" @click="emit('close')">×</button>
      </header>
      <div class="top">
        <label class="chk"><input v-model="settings.lint" type="checkbox" /> Subrayar en el editor el código dudoso mientras se escribe</label>
        <small>
          Pasa el cursor sobre el subrayado para ver el motivo y cómo corregirlo. Para silenciar una línea escribe
          <code>-- nolint</code> (o <code>-- nolint: regla</code>) al final de la línea o en la anterior.
          El <b>nivel</b> de cada regla se puede cambiar: en conexiones de producción los de nivel «Error» piden confirmar antes de ejecutar.
        </small>
        <div class="acts">
          <span>{{ active }} de {{ RULES.length }} reglas activas · {{ custom }} con nivel propio</span>
          <span class="sp" />
          <button class="ghost" :disabled="!settings.lint" @click="setAll(true)">Activar todas</button>
          <button class="ghost" :disabled="!settings.lint" @click="setAll(false)">Desactivar todas</button>
        </div>
      </div>
      <div class="rules" :class="{ off: !settings.lint }">
        <div v-for="r in RULES" :key="r.id" class="rule">
          <div class="line">
            <label class="chk grow">
              <input type="checkbox" :checked="ruleOn(r.id)" :disabled="!settings.lint" @change="toggle(r.id, ($event.target as HTMLInputElement).checked)" />
              <b>{{ r.title }}</b> <code>{{ r.id }}</code>
            </label>
            <select :class="['lv', level(r), { mod: level(r) !== r.level }]" :value="level(r)" :disabled="!settings.lint || !ruleOn(r.id)" :title="level(r) !== r.level ? `Nivel propio (de fábrica: ${LEVEL[r.level]})` : 'Nivel de fábrica'" @change="setLevel(r, ($event.target as HTMLSelectElement).value as Level)">
              <option v-for="(label, v) in LEVEL" :key="v" :value="v">{{ label }}{{ v === r.level ? ' ·' : '' }}</option>
            </select>
          </div>
          <small>{{ r.why }}</small>
        </div>
      </div>
      <footer>
        <button class="ghost" title="Carga la configuración de un archivo .json (reemplaza la actual)" @click="importFile">Importar…</button>
        <button class="ghost" title="Guarda las reglas activas y los niveles en un archivo .json para compartirlo con el equipo" @click="exportFile">Exportar…</button>
        <button class="ghost" title="Todas las reglas activas y con su nivel de fábrica" @click="reset">Restablecer</button>
        <span v-if="msg" :class="['msg', { bad }]">{{ msg }}</span>
        <span class="sp" />
        <button class="primary" @click="emit('close')">Listo</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: var(--overlay); }
.dlg { display: flex; flex-direction: column; width: min(720px, 94vw); height: min(680px, 90vh); background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
header { display: flex; align-items: center; justify-content: space-between; padding: 12px 18px; border-bottom: 1px solid var(--border); }
h2 { margin: 0; font-size: 16px; }
.top { display: flex; flex-direction: column; gap: 8px; padding: 12px 18px; border-bottom: 1px solid var(--border); }
.rules { flex: 1; min-height: 0; overflow: auto; padding: 6px 18px; }
.rules.off { opacity: 0.5; }
.rule { padding: 8px 0; border-bottom: 1px solid var(--border); }
.line { display: flex; align-items: center; gap: 10px; }
.grow { flex: 1; min-width: 0; }
.rule small { display: block; margin: 2px 0 0 26px; }
small { color: var(--muted); line-height: 1.5; }
.chk { display: flex; align-items: center; gap: 8px; }
.lv { width: 118px; padding: 2px 6px; font-size: 12px; }
.lv.error { color: var(--bad-fg); }
.lv.warning { color: var(--warn-fg); }
.lv.mod { border-color: var(--accent); font-weight: 600; }
code { font-size: 11px; color: var(--muted); }
.acts { display: flex; align-items: center; gap: 8px; color: var(--muted); }
.sp { flex: 1; }
footer { display: flex; align-items: center; gap: 6px; padding: 12px 18px; border-top: 1px solid var(--border); }
.msg { margin-left: 8px; color: var(--ok-fg); font-size: 12px; line-height: 1.4; }
.msg.bad { color: var(--bad-fg); }
</style>
