<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue'
import { RULES } from './sql/lint'
import { settings } from './settings'

const emit = defineEmits<{ close: [] }>()

const LEVEL = { error: 'Error', warning: 'Aviso', info: 'Sugerencia' }
const ruleOn = (id: string) => !settings.lintOff.includes(id)
// se reemplaza el arreglo entero: los valores por defecto no se comparten
const toggle = (id: string, on: boolean) => (settings.lintOff = on ? settings.lintOff.filter((x: string) => x !== id) : [...settings.lintOff, id])
const setAll = (on: boolean) => (settings.lintOff = on ? [] : RULES.map(r => r.id))
const active = computed(() => RULES.filter(r => ruleOn(r.id)).length)

// Esc cierra solo este modal (no el de Opciones que lo abrió)
const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); emit('close') } }
onMounted(() => window.addEventListener('keydown', esc, true))
onUnmounted(() => window.removeEventListener('keydown', esc, true))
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
        </small>
        <div class="acts">
          <span>{{ active }} de {{ RULES.length }} reglas activas</span>
          <span class="sp" />
          <button class="ghost" :disabled="!settings.lint" @click="setAll(true)">Activar todas</button>
          <button class="ghost" :disabled="!settings.lint" @click="setAll(false)">Desactivar todas</button>
        </div>
      </div>
      <div class="rules" :class="{ off: !settings.lint }">
        <div v-for="r in RULES" :key="r.id" class="rule">
          <label class="chk">
            <input type="checkbox" :checked="ruleOn(r.id)" :disabled="!settings.lint" @change="toggle(r.id, ($event.target as HTMLInputElement).checked)" />
            <span :class="['lv', r.level]">{{ LEVEL[r.level] }}</span>
            <b>{{ r.title }}</b> <code>{{ r.id }}</code>
          </label>
          <small>{{ r.why }}</small>
        </div>
      </div>
      <footer><span class="sp" /><button class="primary" @click="emit('close')">Listo</button></footer>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: var(--overlay); }
.dlg { display: flex; flex-direction: column; width: min(680px, 94vw); height: min(640px, 90vh); background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
header { display: flex; align-items: center; justify-content: space-between; padding: 12px 18px; border-bottom: 1px solid var(--border); }
h2 { margin: 0; font-size: 16px; }
.top { display: flex; flex-direction: column; gap: 8px; padding: 12px 18px; border-bottom: 1px solid var(--border); }
.rules { flex: 1; min-height: 0; overflow: auto; padding: 6px 18px; }
.rules.off { opacity: 0.5; }
.rule { padding: 8px 0; border-bottom: 1px solid var(--border); }
.rule small { display: block; margin: 2px 0 0 26px; }
small { color: var(--muted); line-height: 1.5; }
.chk { display: flex; align-items: center; gap: 8px; }
.lv { min-width: 74px; padding: 0 6px; border-radius: 3px; font-size: 11px; text-align: center; background: var(--panel2); }
.lv.error { color: var(--bad-fg); }
.lv.warning { color: var(--warn-fg); }
code { font-size: 11px; color: var(--muted); }
.acts { display: flex; align-items: center; gap: 8px; color: var(--muted); }
.sp { flex: 1; }
footer { display: flex; padding: 12px 18px; border-top: 1px solid var(--border); }
</style>
