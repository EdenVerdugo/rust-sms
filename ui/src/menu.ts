export interface MenuItem {
  label?: string
  hint?: string // atajo de teclado, solo informativo
  action?: () => void
  children?: MenuItem[] // submenú
  disabled?: boolean
  sep?: boolean // línea separadora (sin label)
}
