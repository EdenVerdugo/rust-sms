<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { execute } from './api'
import { backupSql, defaultBackupPath, restoreSql, type BakFile } from './backup'

// `restore`: el .bak se lee del disco del servidor (ruta en ese servidor o UNC). Respaldar y restaurar corren en la conexión `profile`.
const props = defineProps<{ mode: 'backup' | 'restore'; db: string; server: string; profile?: string; prod: boolean }>()
const emit = defineEmits<{ close: []; done: [] }>()

const TAB = '_backup' + (props.profile ? '::' + props.profile : '')
const run = async (sql: string) => await execute(TAB, sql, undefined, undefined, props.profile)
const rows = async (sql: string) => ((await run(sql))[0]?.rows ?? []).map(r => r.map(x => (x === null ? '' : String(x))))
const lit = (s: string) => s.replace(/'/g, "''")

const path = ref('')
const target = ref(props.db)
const copyOnly = ref(true)
const compression = ref(true)
const busy = ref(false)
const err = ref('')
const ok = ref('')

// carpetas por defecto del servidor; si la instancia no las informa, la carpeta de master
const DIRS = `SELECT CAST(SERVERPROPERTY('InstanceDefaultBackupPath') AS nvarchar(512)),
  COALESCE(CAST(SERVERPROPERTY('InstanceDefaultDataPath') AS nvarchar(512)), d.p), COALESCE(CAST(SERVERPROPERTY('InstanceDefaultLogPath') AS nvarchar(512)), d.p)
FROM (SELECT LEFT(physical_name, LEN(physical_name) - CHARINDEX('\\', REVERSE(physical_name))) p FROM master.sys.master_files WHERE database_id = 1 AND file_id = 1) d`

onMounted(async () => {
  if (props.mode !== 'backup') return
  try {
    const [[dir]] = await rows(DIRS)
    path.value = defaultBackupPath(dir || 'C:\\', props.db)
  } catch (e) { err.value = String(e) }
})

async function go() {
  err.value = ok.value = ''
  const p = path.value.trim()
  if (!p) { err.value = 'Falta la ruta del archivo .bak (en el servidor).'; return }
  busy.value = true
  try {
    if (props.mode === 'backup') {
      await run(backupSql(props.db, p, { copyOnly: copyOnly.value, compression: compression.value }))
      ok.value = `Respaldo listo en el servidor: ${p}`
    } else {
      const name = target.value.trim()
      if (!name || /[\]'"]/.test(name)) { err.value = 'Nombre de base inválido.'; return }
      const files: BakFile[] = (await rows(`RESTORE FILELISTONLY FROM DISK = N'${lit(p)}'`)).map(r => ({ logical: r[0], type: r[2] }))
      const [[, data, log]] = await rows(DIRS)
      const [[n]] = await rows(`SELECT COUNT(*) FROM sys.databases WHERE name = N'${lit(name)}'`)
      await run(restoreSql(name, p, files, data, log, n !== '0'))
      ok.value = `Base «${name}» restaurada.`
      emit('done')
    }
  } catch (e) { err.value = String(e) } finally { busy.value = false }
}
</script>

<template>
  <div class="overlay" @mousedown.self="!busy && emit('close')">
    <div class="dialog" role="dialog" @keydown.esc="!busy && emit('close')">
      <h2>{{ mode === 'backup' ? `Respaldar «${db}»` : 'Restaurar base' }}</h2>
      <p class="srv">Servidor: <b>{{ server }}</b></p>
      <p v-if="mode === 'restore' && prod" class="err">Restaurar está bloqueado en conexiones de producción (REPLACE sobrescribe la base).</p>
      <template v-else>
        <label>Archivo .bak (ruta en el servidor{{ mode === 'restore' ? ' o carpeta compartida' : '' }})</label>
        <input v-model="path" type="text" autocomplete="off" :disabled="busy" @keydown.enter="go" />
        <template v-if="mode === 'backup'">
          <label class="check"><input v-model="copyOnly" type="checkbox" :disabled="busy" /> COPY_ONLY: no altera la cadena de respaldos de producción</label>
          <label class="check"><input v-model="compression" type="checkbox" :disabled="busy" /> Comprimir</label>
          <p class="note">El archivo se escribe en el disco del servidor, no en este equipo. Para llevarlo a desarrollo, usa una ruta compartida que el servidor de desarrollo también lea.</p>
        </template>
        <template v-else>
          <label>Restaurar como (base destino)</label>
          <input v-model="target" type="text" autocomplete="off" :disabled="busy" />
          <p class="note">Si la base destino existe se <b>reemplaza</b> (se cierran sus conexiones). Los archivos van a las carpetas de datos del servidor. En desarrollo, vacía colas y jobs de envío antes de usarla.</p>
        </template>
      </template>
      <p v-if="busy" class="note">Ejecutando… puede tardar según el tamaño.</p>
      <p v-if="err" class="err">{{ err }}</p>
      <p v-if="ok" class="okm">{{ ok }}</p>
      <footer>
        <button :disabled="busy" @click="emit('close')">{{ ok ? 'Cerrar' : 'Cancelar' }}</button>
        <button v-if="!ok && !(mode === 'restore' && prod)" class="primary" :disabled="busy" @click="go">{{ mode === 'backup' ? 'Respaldar' : 'Restaurar' }}</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 70; display: grid; place-items: center; background: var(--overlay); }
.dialog { width: min(520px, 94vw); padding: 18px 20px; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
h2 { margin: 0 0 6px; font-size: 16px; }
.srv { margin: 0 0 12px; color: var(--muted); }
label { display: block; margin: 8px 0 4px; color: var(--muted); }
label.check { display: flex; gap: 6px; align-items: center; margin: 8px 0 0; }
input[type='text'] { display: block; width: 100%; }
.note { margin: 10px 0 0; color: var(--muted); line-height: 1.45; }
.err { margin: 10px 0 0; color: var(--danger); white-space: pre-wrap; }
.okm { margin: 10px 0 0; color: var(--accent); }
footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
</style>
