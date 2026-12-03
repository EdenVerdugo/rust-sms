<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { DataSet } from './api'
import Grid from './Grid.vue'
import { buildOrder, viewRows, type Sort } from './gridview'

// Orden y filtro sobre el resultado ya cargado, sin volver a ejecutar: la grilla recibe una vista (mismas columnas, filas en otro orden o
// menos filas). Con la vista activa no se edita: las marcas de edición son por posición de fila.
const props = defineProps<{ rs: DataSet; sql?: string; db?: string; server?: string; apply?: (script: string) => Promise<void>; running?: boolean }>()
const emit = defineEmits<{ open: [title: string, text: string, language: string]; notify: [message: string] }>()

const sort = ref<Sort | null>(null)
const filter = ref('')
const typed = ref('') // lo escrito: el filtro se aplica con una pausa para no recalcular en cada tecla

let timer: ReturnType<typeof setTimeout> | undefined
watch(typed, t => { clearTimeout(timer); timer = setTimeout(() => (filter.value = t), 250) })

// otra ejecución = otro resultado: se parte sin orden ni filtro
watch(() => props.rs, () => { sort.value = null; filter.value = ''; typed.value = '' })

const order = computed(() => (props.running ? null : buildOrder(props.rs.rows, props.rs.n, props.rs.types, props.rs.columns, sort.value, filter.value)))
const shown = computed<DataSet>(() => (order.value ? { ...props.rs, rows: viewRows(props.rs.rows, order.value), n: order.value.length } : props.rs))

// sin orden → ascendente → descendente → sin orden
function toggle(c: number) {
  const s = sort.value
  sort.value = !s || s.c !== c ? { c, desc: false } : s.desc ? null : { c, desc: true }
}
function clear() { sort.value = null; filter.value = ''; typed.value = '' }
</script>

<template>
  <Grid
    :rs="shown" :sql="sql" :db="db" :server="server" :sort="sort" :apply="order ? undefined : apply"
    locked-note="Hay un orden o filtro activo: quítalo para editar (los cambios se hacen sobre el resultado completo)."
    @open="(t, x, l) => emit('open', t, x, l)" @notify="m => emit('notify', m)" @sort="toggle"
  >
    <template #default="{ busy }">
      <input v-model="typed" class="gf" :disabled="busy || running" placeholder="Filtrar: texto o columna:texto" title="Muestra solo las filas que contienen el texto en alguna columna; con «columna:texto», solo en esa columna (sin volver a ejecutar)" @keydown.esc="clear" @keydown.stop />
      <span v-if="order" class="gc">{{ shown.n.toLocaleString() }} de {{ rs.n.toLocaleString() }} filas</span>
      <button v-if="order" class="sm" @click="clear">Quitar orden y filtro</button>
    </template>
  </Grid>
</template>

<style scoped>
.gf { width: 210px; height: 18px; padding: 0 6px; font: 12px "Segoe UI", sans-serif; }
.gc { color: var(--text); }
.sm { padding: 0 10px; line-height: 18px; font-size: 12px; }
</style>
