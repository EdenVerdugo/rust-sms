import { watch } from 'vue'
import { monaco } from './monaco'
import { settings } from './settings'

/** Colores del editor: palabra clave, cadena, número, comentario, función/predefinido, operador. */
type Syntax = [kw: string, str: string, num: string, com: string, fn: string, op: string]
type Palette = Record<string, string>

// variables de estado comunes a los temas oscuros (las de style.css)
const DARKX = { 'border-hi': '#4a515c', 'accent-hover': '#6aa0ff', overlay: '#0009', 'err-bg': '#3a1f1f', 'ok-bg': '#14352a', 'warn-bg': '#3b3220', 'chg-bg': '#5c4a14', 'hot-bg': '#6b2b2b', 'ok-fg': '#7ee2a8', 'bad-fg': '#f87171', 'del-fg': '#f4a1a1', 'warn-fg': '#e2b340', scroll: '#3a3f48', 'scroll-hi': '#4b525d', hit: '#7a5a00', stripe: '#ffffff08', link: '#5b6b86', 'tag-a': '#9cdcfe', 'tag-b': '#dcdcaa', 'tag-c': '#c586c0' }

/** Temas: variables CSS de style.css + colores del editor (fondo, línea activa). */
export const THEMES: Record<string, { label: string; vars: Palette; line: string; light?: boolean; syn: Syntax }> = {
  dark: {
    label: 'Oscuro',
    vars: { bg: '#1a1c20', panel: '#202328', panel2: '#282c33', border: '#343941', text: '#d7dae0', muted: '#8b919c', accent: '#4c8dff', 'accent-bg': '#1c3558', danger: '#f2786b', ok: '#4cc38a', hover: '#2b3038', ...DARKX },
    line: '#21252b',
    syn: ['569cd6','ce9178','b5cea8','6a9955','dcdcaa','d4d4d4'],
  },
  light: {
    label: 'Claro',
    light: true,
    vars: {
      bg: '#f6f7f9', panel: '#ffffff', panel2: '#eceef2', border: '#d5d9e0', text: '#1f2328', muted: '#667085', accent: '#2563eb', 'accent-bg': '#dbe7ff', danger: '#c62828', ok: '#15803d', hover: '#e3e7ee',
      'border-hi': '#b4bbc7', 'accent-hover': '#1d4fc4', overlay: '#0006', 'err-bg': '#fde8e8', 'ok-bg': '#dcf5e6', 'warn-bg': '#fdf3d6', 'chg-bg': '#fde9a8', 'hot-bg': '#f5b5b5',
      'ok-fg': '#157347', 'bad-fg': '#c62828', 'del-fg': '#b42318', 'warn-fg': '#92600a', scroll: '#c3c8d2', 'scroll-hi': '#a5acb9', hit: '#ffe58a', stripe: '#00000008', link: '#8b97ad',
      'tag-a': '#0b6aa8', 'tag-b': '#8a6a00', 'tag-c': '#9b3a96',
    },
    line: '#eef1f6',
    syn: ['0000ff','a31515','098658','008000','795e26','444444'],
  },
  midnight: {
    label: 'Medianoche',
    vars: { bg: '#0d1117', panel: '#161b22', panel2: '#1f2630', border: '#30363d', text: '#c9d1d9', muted: '#8b949e', accent: '#58a6ff', 'accent-bg': '#12294a', danger: '#f85149', ok: '#3fb950', hover: '#222b36', ...DARKX },
    line: '#131a22',
    syn: ['ff7b72','a5d6ff','79c0ff','8b949e','d2a8ff','c9d1d9'],
  },
  graphite: {
    label: 'Grafito',
    vars: { bg: '#161616', panel: '#1f1f1f', panel2: '#2a2a2a', border: '#3a3a3a', text: '#dcdcdc', muted: '#8f8f8f', accent: '#e0a030', 'accent-bg': '#4a3510', danger: '#f2786b', ok: '#4cc38a', hover: '#303030', ...DARKX },
    line: '#1c1c1c',
    syn: ['e0a030','a8c880','e8b4a0','7a7a7a','f0d070','c8c8c8'],
  },
  forest: {
    label: 'Bosque',
    vars: { bg: '#161c1a', panel: '#1d2623', panel2: '#26322e', border: '#34443e', text: '#d3ddd8', muted: '#86988f', accent: '#3fb58a', 'accent-bg': '#16443a', danger: '#f2786b', ok: '#6fd39b', hover: '#2b3a35', ...DARKX },
    line: '#1b2320',
    syn: ['4ec9a0','e6c07b','b5e8a0','6a8f7a','8fd8e8','c8d8d0'],
  },
  violet: {
    label: 'Violeta',
    vars: { bg: '#1b1a24', panel: '#232230', panel2: '#2d2b3d', border: '#3d3a52', text: '#dcdaea', muted: '#918ead', accent: '#9d7cf5', 'accent-bg': '#34285e', danger: '#f2786b', ok: '#4cc38a', hover: '#34314a', ...DARKX },
    line: '#222030',
    syn: ['c792ea','c3e88d','f78c6c','6c6a8a','82aaff','e0def0'],
  },
}

export const themeOf = () => THEMES[settings.theme] ?? THEMES.dark

/** Aplica el tema a la página; `onApplied` permite al editor Monaco cambiar el suyo. */
export function applyTheme() {
  const t = themeOf()
  document.documentElement.style.colorScheme = t.light ? 'light' : 'dark'
  for (const [k, v] of Object.entries(t.vars)) document.documentElement.style.setProperty(`--${k}`, v)
}

export function watchTheme(onApplied: () => void) {
  applyTheme()
  watch(() => settings.theme, () => { applyTheme(); onApplied() })
}

/** Nombre del tema de Monaco para el tema actual (global: setTheme afecta a todos los editores). */
export const monacoTheme = () => 'sms-' + (THEMES[settings.theme] ? settings.theme : 'dark')

Object.entries(THEMES).forEach(([id, t]) => monaco.editor.defineTheme('sms-' + id, {
  base: t.light ? 'vs' : 'vs-dark', inherit: true,
  rules: [['keyword', 0], ['string', 1], ['number', 2], ['comment', 3], ['predefined', 4], ['operator', 5]]
    .map(([token, i]) => ({ token: token as string, foreground: t.syn[i as number] })),
  colors: {
    'editor.background': t.vars.bg, 'editorGutter.background': t.vars.bg, 'editor.lineHighlightBackground': t.line,
    'editor.foreground': t.vars.text, 'editorCursor.foreground': t.vars.accent, 'editor.selectionBackground': t.vars['accent-bg'],
    'editorLineNumber.foreground': t.vars.muted,
  },
}))
