<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { connectProfile, deleteProfile, listProfiles, saveProfile, testConnection, type Profile } from './api'
import { connectionHint } from './connhint'

import { update, updating, updText } from './updates'
const emit = defineEmits<{ connected: [p: Profile]; update: [] }>()

const profiles = ref<Profile[]>([])
const last = ref<string | null>(null)
const sel = ref<string | null>(null) // id seleccionado; null = perfil nuevo
const form = ref<Profile>(blank())
const named = computed(() => form.value.host.includes('\\')) // servidor\instancia: el puerto lo resuelve SQL Browser
const password = ref('')
const busy = ref(false)
const err = ref('')
const askPassword = ref(false) // el perfil no tiene contraseña guardada
const pwInput = ref<HTMLInputElement>()

const COLORS = ['#b91c1c', '#c2410c', '#15803d', '#0e7490', '#7e22ce', '#475569']
function blank(): Profile {
  return { id: crypto.randomUUID(), name: '', host: 'localhost', port: 1433, user: 'sa', database: null, trust_cert: true, encrypt: true, save_password: true, color: null, prod: false, read_only: false, assistant: 'schema' }
}

const isNew = computed(() => !profiles.value.some(p => p.id === form.value.id))
const hasSaved = computed(() => !isNew.value && form.value.save_password)

function pick(p: Profile | null) {
  err.value = ''
  password.value = ''
  askPassword.value = false
  sel.value = p?.id ?? null
  form.value = p ? { ...p } : blank()
}

async function refresh(select?: string | null) {
  const st = await listProfiles()
  profiles.value = st.profiles
  last.value = st.last
  pick(st.profiles.find(p => p.id === (select ?? st.last)) ?? st.profiles[0] ?? null)
}

const hint = (msg: string) => connectionHint(msg, { host: form.value.host.trim(), port: form.value.port, encrypt: form.value.encrypt })

// prueba los datos del formulario sin guardar ni conectar
const ok = ref('')
const testing = ref(false)
async function test() {
  const f = form.value
  if (!f.host.trim() || !f.user.trim()) { err.value = 'Servidor y usuario son obligatorios'; ok.value = ''; return }
  testing.value = true; err.value = ''; ok.value = ''
  try {
    ok.value = await testConnection({ ...f, host: f.host.trim(), database: f.database?.trim() || null }, password.value || null)
  } catch (e) {
    err.value = String(e) === 'PASSWORD_REQUIRED' ? 'Escribe la contraseña para probar' : hint(String(e))
  } finally {
    testing.value = false
  }
}

// guarda el perfil (si lo escrito cambió) y conecta; sin contraseña guardada ni escrita la pide
async function connect() {
  const f = form.value
  if (!f.host.trim() || !f.user.trim()) { err.value = 'Servidor y usuario son obligatorios'; return }
  busy.value = true; err.value = ''; ok.value = ''
  try {
    const p: Profile = { ...f, name: f.name.trim() || `${f.user}@${f.host}`, database: f.database?.trim() || null }
    // una contraseña ya guardada no se toca si el campo va vacío
    await saveProfile(p, password.value || null)
    try {
      await connectProfile(p.id, password.value || null)
    } catch (e) {
      if (String(e) === 'PASSWORD_REQUIRED') {
        await refresh(p.id) // el perfil ya quedó guardado; pick() limpia el formulario
        askPassword.value = true
        err.value = 'Escribe la contraseña para este perfil'
        pwInput.value?.focus()
        return
      }
      throw e
    }
    emit('connected', p)
  } catch (e) {
    err.value = hint(String(e))
  } finally {
    busy.value = false
  }
}

async function remove() {
  if (isNew.value) return pick(profiles.value[0] ?? null)
  await deleteProfile(form.value.id)
  await refresh(null)
}

// doble clic en un perfil con contraseña guardada: conecta directo
async function open(p: Profile) {
  pick(p)
  if (p.save_password) await connect()
  else pwInput.value?.focus()
}

onMounted(() => refresh())
</script>

<template>
  <div class="screen">
    <div v-if="update" class="upd">
      <span>Hay una versión nueva de rust-sms: <b>{{ update.version }}</b></span>
      <button class="primary" :disabled="updating" @click="emit('update')">{{ updating ? updText : '⬆ Actualizar' }}</button>
    </div>
    <div class="card">
      <aside>
        <div class="brand"><span class="logo">SQL</span><div><b>rust-sms</b><small>Conexiones</small></div></div>
        <div class="list">
          <div
            v-for="p in profiles"
            :key="p.id"
            :class="['item', { on: p.id === sel }]"
            @click="pick(p)"
            @dblclick="open(p)"
          >
            <div class="name">{{ p.name }} <span v-if="p.id === last" class="badge">último</span></div>
            <small>{{ p.user }}@{{ p.host }},{{ p.port }}</small>
            <span v-if="p.save_password" class="key" title="Contraseña guardada">🔑</span>
          </div>
          <div v-if="!profiles.length" class="empty">Aún no hay conexiones guardadas</div>
        </div>
        <button class="new" @click="pick(null)">+ Nueva conexión</button>
      </aside>

      <form @submit.prevent="connect">
        <h2>{{ isNew ? 'Nueva conexión' : 'Editar conexión' }}</h2>
        <label>Nombre <input v-model="form.name" placeholder="Ej. Local Docker" /></label>
        <div class="row">
          <label class="grow">Servidor <input v-model="form.host" placeholder="servidor  ·  servidor\instancia" title="Para una instancia con nombre escribe servidor\instancia (por ejemplo localhost\SQLEXPRESS): el puerto lo resuelve el servicio SQL Browser" /></label>
          <label class="port">Puerto <input v-model.number="form.port" type="number" :disabled="named" :placeholder="named ? 'auto' : ''" :title="named ? 'Con una instancia con nombre el puerto lo da SQL Browser' : ''" /></label>
        </div>
        <div class="row">
          <label class="grow">Usuario <input v-model="form.user" autocomplete="off" /></label>
          <label class="grow">
            Contraseña
            <input
              ref="pwInput"
              v-model="password"
              type="password"
              autocomplete="new-password"
              :placeholder="hasSaved && !askPassword ? '•••••••• guardada' : ''"
            />
          </label>
        </div>
        <label>Base de datos inicial <input :value="form.database ?? ''" placeholder="(opcional)" @input="form.database = ($event.target as HTMLInputElement).value" /></label>
        <div class="colors" role="radiogroup" aria-label="Color de la conexión">
          Color
          <button v-for="c in [null, ...COLORS]" :key="c ?? 'none'" type="button" :class="['sw', { on: (form.color ?? null) === c }]" :style="{ background: c ?? 'transparent' }" :title="c ? c : 'Sin color'" :aria-checked="(form.color ?? null) === c" role="radio" @click="form.color = c" />
        </div>
        <label class="check"><input v-model="form.prod" type="checkbox" /> Producción: confirmar siempre las sentencias destructivas (UPDATE, DELETE, DROP…) y los errores del linter</label>
        <label class="check"><input v-model="form.read_only" type="checkbox" /> Solo lectura: rechazar INSERT, UPDATE, DELETE, DDL y procedimientos que no sean de consulta</label>
        <label>Asistente (Claude): qué puede salir de esta conexión
          <select v-model="form.assistant">
            <option value="off">Sin acceso</option>
            <option value="schema">Solo estructura (nombres, columnas, definiciones, planes)</option>
            <option value="data">Estructura y filas de muestra</option>
          </select>
          <small>Nunca modifica nada. Con filas de muestra, en producción cada consulta pide tu permiso.</small>
        </label>
        <label class="check"><input v-model="form.save_password" type="checkbox" /> Guardar contraseña en este equipo (almacén seguro de Windows)</label>
        <label class="check"><input v-model="form.trust_cert" type="checkbox" :disabled="!form.encrypt" /> Confiar en el certificado del servidor</label>
        <label class="check"><input v-model="form.encrypt" type="checkbox" /> Cifrar la conexión (TLS)</label>
        <div v-if="!form.encrypt" class="warn">
          Sin cifrado la contraseña y los datos viajan casi sin protección: úsalo solo en redes de confianza, para servidores antiguos
          (SQL Server 2008 y anteriores) que no soportan el TLS actual. Si el servidor fuerza el cifrado, esto no basta.
        </div>

        <div v-if="err" class="err">{{ err }}</div>
        <div v-if="ok" class="okmsg">✓ Conexión correcta · {{ ok }}</div>

        <div class="actions">
          <button type="button" class="danger ghost" :disabled="busy || isNew" @click="remove">Eliminar</button>
          <span class="sp" />
          <button type="button" :disabled="busy || testing" title="Comprueba servidor, puerto y credenciales sin guardar ni conectar" @click="test">{{ testing ? 'Probando…' : 'Probar' }}</button>
          <button class="primary" :disabled="busy">{{ busy ? 'Conectando…' : 'Conectar' }}</button>
        </div>
      </form>
    </div>
  </div>
</template>

<style scoped>
.upd { position: absolute; top: 16px; left: 50%; transform: translateX(-50%); z-index: 1; display: flex; align-items: center; gap: 14px; padding: 8px 8px 8px 16px; border: 1px solid var(--accent); border-radius: 10px; background: var(--accent-bg); box-shadow: 0 6px 24px var(--overlay); }
.screen { position: absolute; inset: 0; z-index: 20; display: grid; place-items: center; background: radial-gradient(circle at 30% 20%, var(--panel2), var(--bg) 60%); }
.card { display: flex; width: min(860px, 94vw); height: min(520px, 90vh); background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px var(--overlay); overflow: hidden; }
aside { width: 280px; display: flex; flex-direction: column; background: var(--panel); border-right: 1px solid var(--border); }
.brand { display: flex; gap: 10px; align-items: center; padding: 16px; }
.brand small { display: block; color: var(--muted); }
.logo { display: grid; place-items: center; width: 34px; height: 34px; border-radius: 8px; background: var(--accent); color: var(--on-accent); font-weight: 700; font-size: 11px; }
.list { flex: 1; overflow: auto; padding: 0 8px; }
.item { position: relative; padding: 8px 10px; border-radius: 6px; cursor: pointer; }
.item:hover { background: var(--hover); }
.item.on { background: var(--accent-bg); }
.item .name { font-weight: 600; }
.item small { color: var(--muted); }
.key { position: absolute; right: 10px; top: 10px; font-size: 11px; opacity: 0.7; }
.badge { margin-left: 4px; padding: 0 6px; border-radius: 8px; background: var(--ok); color: #06210f; font-size: 10px; font-weight: 700; }
.empty { padding: 16px 10px; color: var(--muted); }
.new { margin: 10px; }
form { flex: 1; display: flex; flex-direction: column; gap: 12px; padding: 22px 26px; overflow: auto; }
h2 { margin: 0 0 4px; font-size: 18px; }
label { display: flex; flex-direction: column; gap: 4px; color: var(--muted); font-size: 12px; }
label input { color: var(--text); font-size: 13px; }
.row { display: flex; gap: 12px; }
.grow { flex: 1; }
.port { width: 100px; }
.colors { display: flex; align-items: center; gap: 8px; color: var(--muted); font-size: 13px; }
.sw { width: 20px; height: 20px; padding: 0; border: 2px solid var(--border); border-radius: 50%; cursor: pointer; }
.sw.on { border-color: var(--text); box-shadow: 0 0 0 2px var(--panel) inset; }
.check { flex-direction: row; align-items: center; gap: 8px; color: var(--text); }
.okmsg { padding: 8px 10px; border-radius: 5px; background: var(--ok-bg); color: var(--ok-fg); word-break: break-word; }
.actions button + button { margin-left: 8px; }
.err { padding: 8px 10px; border-radius: 5px; background: var(--err-bg); color: var(--danger); white-space: pre-wrap; }
.warn { padding: 8px 10px; border-radius: 5px; background: var(--warn-bg); color: var(--warn-fg); font-size: 12px; line-height: 1.5; }
.actions { display: flex; align-items: center; margin-top: auto; }
.sp { flex: 1; }
</style>
