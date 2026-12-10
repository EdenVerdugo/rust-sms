<script setup lang="ts">
// Elegir en qué servidores y bases se ejecuta la misma consulta: las conexiones guardadas, cada una con sus bases (se leen al abrirla).
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { closeTab, execute, listProfiles, unlockProfile, type Profile } from './api'
import { connectionHint } from './connhint'
import { targetKey, uniqueTargets, type Target } from './multi'

// fresh: desde la pantalla de conexiones (aún sin pestaña): solo se puede abrir una pestaña nueva; group limita la lista a ese grupo
const props = defineProps<{ targets: Target[]; multi: boolean; fresh?: boolean; group?: string }>()
const emit = defineEmits<{ apply: [targets: Target[]]; newtab: [targets: Target[]]; clear: []; close: [] }>()

const profiles = ref<Profile[]>([])
const open = ref(new Set<string>())
const dbs = ref<Record<string, string[] | undefined>>({})
const busy = ref<Record<string, boolean>>({})
const errs = ref<Record<string, string>>({})
const needPw = ref<Record<string, boolean>>({})
const pw = ref<Record<string, string>>({})
const sel = ref(new Set(props.targets.map(targetKey)))
const byKey = new Map<string, Target>(props.targets.map(t => [targetKey(t), t]))

const conn = (id: string) => `_multi::${id}` // una conexión de consulta por perfil (el backend reutiliza por clave)

async function loadDbs(p: Profile) {
  busy.value[p.id] = true; errs.value[p.id] = ''; needPw.value[p.id] = false
  try {
    const [rs] = await execute(conn(p.id), 'SELECT name FROM sys.databases WHERE state = 0 ORDER BY name', undefined, undefined, p.id)
    dbs.value[p.id] = (rs?.rows ?? []).map(r => String(r[0]))
  } catch (e) {
    if (String(e) === 'PASSWORD_REQUIRED') needPw.value[p.id] = true
    else errs.value[p.id] = connectionHint(String(e), { host: p.host, port: p.port, encrypt: p.encrypt })
  } finally {
    busy.value[p.id] = false
  }
}

async function unlock(p: Profile) {
  busy.value[p.id] = true; errs.value[p.id] = ''
  try {
    await unlockProfile(p.id, pw.value[p.id] ?? '')
    pw.value[p.id] = ''
    await loadDbs(p)
  } catch (e) {
    errs.value[p.id] = connectionHint(String(e), { host: p.host, port: p.port, encrypt: p.encrypt })
    busy.value[p.id] = false
  }
}

async function toggleOpen(p: Profile) {
  if (open.value.has(p.id)) open.value.delete(p.id)
  else { open.value.add(p.id); if (!dbs.value[p.id]) await loadDbs(p) }
}

function toggleDb(p: Profile, db: string) {
  const t: Target = { profileId: p.id, db }, k = targetKey(t)
  if (sel.value.has(k)) sel.value.delete(k)
  else { sel.value.add(k); byKey.set(k, t) }
}

const allSelected = (p: Profile) => !!dbs.value[p.id]?.length && dbs.value[p.id]!.every(d => sel.value.has(targetKey({ profileId: p.id, db: d })))
const someSelected = (p: Profile) => [...sel.value].some(k => k.startsWith(p.id + '::'))
async function toggleAll(p: Profile) {
  if (!dbs.value[p.id]) { open.value.add(p.id); await loadDbs(p) }
  const list = dbs.value[p.id] ?? []
  const all = allSelected(p)
  for (const d of list) { const t = { profileId: p.id, db: d }, k = targetKey(t); if (all) sel.value.delete(k); else { sel.value.add(k); byKey.set(k, t) } }
}

// grupos de servidores: sin grupo primero; marcar el grupo marca todas las bases de todas sus conexiones
const grouped = computed(() => {
  const gs = [...new Set(profiles.value.map(p => p.group?.trim()).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b))
  return ['', ...gs].map(g => [g, profiles.value.filter(p => (p.group?.trim() || '') === g)] as const).filter(([, l]) => l.length)
})
const groupAll = (list: Profile[]) => list.every(allSelected)
const groupSome = (list: Profile[]) => !groupAll(list) && list.some(someSelected)
async function toggleGroup(list: Profile[]) {
  const all = groupAll(list)
  // en paralelo; sin contraseña guardada la conexión queda pendiente de desbloquear
  await Promise.all(list.map(async p => { if (allSelected(p) === all) await toggleAll(p) }))
}

const count = computed(() => sel.value.size)
const picked = () => uniqueTargets([...sel.value].map(k => byKey.get(k)!).filter(Boolean))
const apply = () => emit('apply', picked())

const esc = (e: KeyboardEvent) => e.key === 'Escape' && emit('close')
onMounted(async () => {
  window.addEventListener('keydown', esc)
  profiles.value = (await listProfiles()).profiles.filter(p => !props.group || p.group?.trim() === props.group)
  // los perfiles que ya tienen destinos elegidos se abren solos para verlos
  for (const p of profiles.value) if (someSelected(p)) { open.value.add(p.id); void loadDbs(p) }
})
onUnmounted(() => { window.removeEventListener('keydown', esc); void closeTab('_multi') })
</script>

<template>
  <div class="overlay" @mousedown.self="emit('close')">
    <div class="dlg" role="dialog" aria-label="Ejecutar en varios servidores">
      <header><h2>Ejecutar en varios servidores</h2><button class="ghost" title="Cerrar (Esc)" @click="emit('close')">×</button></header>
      <p class="sub">Marca las bases donde se ejecutará la misma consulta, de una o de varias conexiones guardadas. Cada destino corre por separado y tiene su propio resultado.</p>
      <div class="list">
        <div v-if="!profiles.length" class="empty">No hay conexiones guardadas. Crea una en la pantalla de conexiones.</div>
        <template v-for="[g, plist] in grouped" :key="g">
        <div v-if="g" class="row grp">
          <input type="checkbox" :checked="groupAll(plist)" :indeterminate.prop="groupSome(plist)" title="Todas las bases de todas las conexiones del grupo" @change="toggleGroup(plist)" />
          <b>{{ g }}</b> <small class="muted">{{ plist.length }} conexiones</small>
        </div>
        <div v-for="p in plist" :key="p.id" :class="['prof', { ing: g }]">
          <div class="row">
            <input type="checkbox" :checked="allSelected(p)" :indeterminate.prop="!allSelected(p) && someSelected(p)" title="Todas las bases de esta conexión" @change="toggleAll(p)" />
            <button class="name" @click="toggleOpen(p)"><span class="arrow">{{ open.has(p.id) ? '▾' : '▸' }}</span> {{ p.name }} <small>{{ p.host }}{{ p.host.includes(String.fromCharCode(92)) ? '' : ',' + p.port }}</small></button>
            <span v-if="busy[p.id]" class="muted">conectando…</span>
          </div>
          <div v-if="open.has(p.id)" class="dbs">
            <div v-if="needPw[p.id]" class="pw">
              <input v-model="pw[p.id]" type="password" placeholder="Contraseña de esta conexión" autocomplete="off" @keydown.enter="unlock(p)" />
              <button class="primary" :disabled="busy[p.id]" @click="unlock(p)">Conectar</button>
            </div>
            <div v-if="errs[p.id]" class="err">{{ errs[p.id] }}</div>
            <label v-for="d in dbs[p.id] ?? []" :key="d" class="db"><input type="checkbox" :checked="sel.has(targetKey({ profileId: p.id, db: d }))" @change="toggleDb(p, d)" /> {{ d }}</label>
            <div v-if="dbs[p.id] && !dbs[p.id]!.length" class="muted">Sin bases disponibles.</div>
          </div>
        </div>
        </template>
      </div>
      <footer>
        <button v-if="multi && !fresh" class="danger ghost" title="La pestaña vuelve a ejecutar solo en su conexión" @click="emit('clear')">Dejar de usar varios</button>
        <span class="sp" />
        <button @click="emit('close')">Cancelar</button>
        <button :class="{ primary: fresh }" :disabled="!count" title="Abre una pestaña nueva ejecutando en los destinos marcados; la actual no cambia" @click="emit('newtab', picked())">En pestaña nueva</button>
        <button v-if="!fresh" class="primary" :disabled="!count" @click="apply">Aplicar{{ count ? ` (${count})` : '' }}</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: var(--overlay); }
.dlg { display: flex; flex-direction: column; width: min(560px, 94vw); max-height: 86vh; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
header { display: flex; align-items: center; justify-content: space-between; padding: 12px 16px 0; }
h2 { margin: 0; font-size: 16px; }
.sub { margin: 6px 16px 10px; color: var(--muted); line-height: 1.45; }
.list { flex: 1; min-height: 120px; overflow: auto; padding: 0 12px; }
.row { display: flex; align-items: center; gap: 8px; padding: 4px 4px; }
.grp { margin-top: 6px; background: var(--panel2); border-radius: 5px; }
.ing { margin-left: 16px; }
.name { flex: 1; text-align: left; background: none; border: 0; font-weight: 600; }
.name small { margin-left: 6px; color: var(--muted); font-weight: 400; }
.arrow { display: inline-block; width: 12px; color: var(--muted); }
.dbs { margin: 0 0 6px 28px; padding-left: 10px; border-left: 1px solid var(--border); }
.db { display: flex; align-items: center; gap: 8px; padding: 2px 4px; cursor: pointer; }
.db:hover { background: var(--hover); }
.pw { display: flex; gap: 8px; margin: 4px 0; }
.pw input { flex: 1; }
.err { margin: 4px 0; padding: 6px 8px; border-radius: 5px; background: var(--err-bg); color: var(--danger); white-space: pre-wrap; font-size: 12px; }
.muted, .empty { color: var(--muted); }
.empty { padding: 20px; text-align: center; }
footer { display: flex; align-items: center; gap: 8px; padding: 10px 16px; border-top: 1px solid var(--border); }
.sp { flex: 1; }
</style>
