<script setup lang="ts">
// Elegir una conexión guardada y una de sus bases (las bases se leen al elegir la conexión; si falta la contraseña, la pide aquí).
import { onMounted, ref, watch } from 'vue'
import { execute, unlockProfile, type Profile } from './api'
import { connectionHint } from './connhint'
import type { Target } from './multi'

const props = defineProps<{ modelValue: Target | null; label: string; profiles: Profile[]; id: string; skipSystem?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [t: Target | null] }>()

const pid = ref(props.modelValue?.profileId ?? '')
const db = ref(props.modelValue?.db ?? '')
const dbs = ref<string[]>([])
const busy = ref(false)
const err = ref('')
const needPw = ref(false)
const pw = ref('')

const conn = () => `_cmp::${props.id}`
const profile = () => props.profiles.find(p => p.id === pid.value)

async function load() {
  dbs.value = []; err.value = ''; needPw.value = false
  const p = profile()
  if (!p) return
  busy.value = true
  try {
    const [rs] = await execute(conn(), 'SELECT name FROM sys.databases WHERE state = 0 ORDER BY name', undefined, undefined, p.id)
    const all = (rs?.rows ?? []).map(r => String(r[0]))
    dbs.value = props.skipSystem ? all.filter(n => !['master', 'model', 'msdb', 'tempdb'].includes(n.toLowerCase())) : all
    if (!dbs.value.includes(db.value)) db.value = dbs.value[0] ?? ''
  } catch (e) {
    if (String(e) === 'PASSWORD_REQUIRED') needPw.value = true
    else err.value = connectionHint(String(e), { host: p.host, port: p.port, encrypt: p.encrypt })
  } finally {
    busy.value = false
  }
}

async function unlock() {
  const p = profile()
  if (!p) return
  busy.value = true; err.value = ''
  try {
    await unlockProfile(p.id, pw.value)
    pw.value = ''
    await load()
  } catch (e) {
    err.value = connectionHint(String(e), { host: p.host, port: p.port, encrypt: p.encrypt })
    busy.value = false
  }
}

watch([pid, db], () => emit('update:modelValue', pid.value && db.value ? { profileId: pid.value, db: db.value } : null))
watch(pid, () => { db.value = ''; void load() })
watch(() => props.profiles, () => { if (pid.value && !dbs.value.length) void load() }) // la lista de conexiones llega después de abrir el diálogo
onMounted(() => { if (pid.value) void load() })
</script>

<template>
  <div class="pick">
    <label class="cap">{{ label }}</label>
    <select v-model="pid">
      <option value="" disabled>Conexión…</option>
      <option v-for="p in profiles" :key="p.id" :value="p.id">{{ p.name }} — {{ p.host }}</option>
    </select>
    <select v-model="db" :disabled="!dbs.length">
      <option value="" disabled>{{ busy ? 'Leyendo bases…' : 'Base de datos…' }}</option>
      <option v-for="d in dbs" :key="d" :value="d">{{ d }}</option>
    </select>
    <div v-if="needPw" class="pw">
      <input v-model="pw" type="password" placeholder="Contraseña de esta conexión" autocomplete="off" @keydown.enter="unlock" />
      <button class="primary" :disabled="busy" @click="unlock">Conectar</button>
    </div>
    <div v-if="err" class="err">{{ err }}</div>
  </div>
</template>

<style scoped>
.pick { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.cap { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; }
select { width: 100%; }
.pw { display: flex; gap: 6px; }
.pw input { flex: 1; min-width: 0; }
.err { padding: 6px 8px; border-radius: 5px; background: var(--err-bg); color: var(--danger); white-space: pre-wrap; font-size: 12px; max-height: 120px; overflow: auto; }
</style>
