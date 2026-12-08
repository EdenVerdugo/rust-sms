import { watch } from 'vue'
import { monaco } from './monaco'
import { settings } from './settings'

/** Colores del editor: palabra clave, cadena, número, comentario, función/predefinido, operador. */
type Syntax = [kw: string, str: string, num: string, com: string, fn: string, op: string]
type Palette = Record<string, string>

// variables de estado comunes a los temas oscuros (las de style.css)
const DARKX = { 'on-accent': '#fff', 'border-hi': '#4a515c', 'accent-hover': '#6aa0ff', overlay: '#0009', 'err-bg': '#3a1f1f', 'ok-bg': '#14352a', 'warn-bg': '#3b3220', 'chg-bg': '#5c4a14', 'hot-bg': '#6b2b2b', 'ok-fg': '#7ee2a8', 'bad-fg': '#f87171', 'del-fg': '#f4a1a1', 'warn-fg': '#e2b340', scroll: '#3a3f48', 'scroll-hi': '#4b525d', hit: '#7a5a00', stripe: '#ffffff08', link: '#5b6b86', 'tag-a': '#9cdcfe', 'tag-b': '#dcdcaa', 'tag-c': '#c586c0' }

/** Temas: variables CSS de style.css + colores del editor (fondo, línea activa).
 * «Descanso» y «Papel» son para la vista cansada: tonos cálidos (poca luz azul), sin blanco ni negro puros y contraste cómodo (texto ~8–10:1, no 15–20:1). */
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
      'on-accent': '#fff', bg: '#f6f7f9', panel: '#ffffff', panel2: '#eceef2', border: '#d5d9e0', text: '#1f2328', muted: '#667085', accent: '#2563eb', 'accent-bg': '#dbe7ff', danger: '#c62828', ok: '#15803d', hover: '#e3e7ee',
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
  rest: {
    label: 'Descanso (vista cansada)',
    vars: {
      'on-accent': '#1f1a14', bg: '#1e1b18', panel: '#26221e', panel2: '#302b26', border: '#443d35', text: '#d6cbb8', muted: '#9a8f7e', accent: '#d9a460', 'accent-bg': '#4a3820', danger: '#e08a70', ok: '#8dbb6f', hover: '#37312a',
      'border-hi': '#5a5044', 'accent-hover': '#e6b878', overlay: '#0009', 'err-bg': '#3d2420', 'ok-bg': '#25301f', 'warn-bg': '#3b3220', 'chg-bg': '#5a4620', 'hot-bg': '#6a3025',
      'ok-fg': '#a3c283', 'bad-fg': '#e28a76', 'del-fg': '#e0a595', 'warn-fg': '#dcb260', scroll: '#4a4238', 'scroll-hi': '#5d5346', hit: '#6e5420', stripe: '#ffffff08', link: '#8a7a60',
      'tag-a': '#a8b68a', 'tag-b': '#dcc07a', 'tag-c': '#c9998a',
    },
    line: '#2a2520',
    syn: ['d9a460', 'a3b57a', 'd4906a', '8a7f6c', 'e0c27f', 'cdbfa6'],
  },
  paper: {
    label: 'Papel (sepia, vista cansada)',
    light: true,
    vars: {
      'on-accent': '#fff8e8', bg: '#f4ecd8', panel: '#fbf5e6', panel2: '#ebe1c8', border: '#d9cdb0', text: '#5b4636', muted: '#74634c', accent: '#8a5a2b', 'accent-bg': '#e6d3ad', danger: '#a8432c', ok: '#4d7a2e', hover: '#e6dcc0',
      'border-hi': '#c4b693', 'accent-hover': '#6f4620', overlay: '#3a2a1a66', 'err-bg': '#f3dcd2', 'ok-bg': '#e1ead0', 'warn-bg': '#f1e3b8', 'chg-bg': '#ecd89a', 'hot-bg': '#e8b9a4',
      'ok-fg': '#4d7a2e', 'bad-fg': '#a8432c', 'del-fg': '#9a3a28', 'warn-fg': '#8a5f10', scroll: '#cdbf9f', 'scroll-hi': '#b5a581', hit: '#f0d98a', stripe: '#5b463608', link: '#9b8a6e',
      'tag-a': '#2f6f7a', 'tag-b': '#7a5a10', 'tag-c': '#8a4a7a',
    },
    line: '#efe5cc',
    syn: ['9c4a1a', '4d6b2a', '7a5a00', '7d6e57', '6a4b8a', '5b4636'],
  },
  nord: {
    label: 'Nord',
    vars: {
      'on-accent': '#2e3440', bg: '#2e3440', panel: '#3b4252', panel2: '#434c5e', border: '#4c566a', text: '#d8dee9', muted: '#9aa4ba', accent: '#88c0d0', 'accent-bg': '#40586e', danger: '#bf616a', ok: '#a3be8c', hover: '#4a5368',
      'border-hi': '#5e6a82', 'accent-hover': '#9fd0de', overlay: '#0009', 'err-bg': '#4a3a42', 'ok-bg': '#3a4a3f', 'warn-bg': '#4a4538', 'chg-bg': '#5a5038', 'hot-bg': '#6a4048',
      'ok-fg': '#a3be8c', 'bad-fg': '#e07a85', 'del-fg': '#e5a0a6', 'warn-fg': '#ebcb8b', scroll: '#4c566a', 'scroll-hi': '#5e6a82', hit: '#5a4f2a', stripe: '#ffffff08', link: '#6b7a96',
      'tag-a': '#8fbcbb', 'tag-b': '#ebcb8b', 'tag-c': '#b48ead',
    },
    line: '#343b49',
    syn: ['81a1c1', 'a3be8c', 'b48ead', '7b88a1', '88c0d0', 'd8dee9'],
  },
  soldark: {
    label: 'Solarized oscuro',
    vars: {
      'on-accent': '#fdf6e3', bg: '#002b36', panel: '#073642', panel2: '#0d4350', border: '#1c4a57', text: '#93a1a1', muted: '#7f979c', accent: '#2a7fc0', 'accent-bg': '#0f4a6a', danger: '#dc322f', ok: '#859900', hover: '#124b59',
      'border-hi': '#2c6a7a', 'accent-hover': '#3a95dc', overlay: '#0009', 'err-bg': '#3a2b2b', 'ok-bg': '#1d3a2a', 'warn-bg': '#3a3320', 'chg-bg': '#4d4318', 'hot-bg': '#5c2a2a',
      'ok-fg': '#9bb02a', 'bad-fg': '#e8605d', 'del-fg': '#e89a97', 'warn-fg': '#d9a520', scroll: '#1f5563', 'scroll-hi': '#2c6a7a', hit: '#5c5010', stripe: '#ffffff08', link: '#4a7a88',
      'tag-a': '#2aa198', 'tag-b': '#b58900', 'tag-c': '#d33682',
    },
    line: '#04323e',
    syn: ['859900', '2aa198', 'e0609a', '6b8790', 'b58900', '93a1a1'],
  },
  sollight: {
    label: 'Solarized claro',
    light: true,
    vars: {
      'on-accent': '#fdf6e3', bg: '#fdf6e3', panel: '#fffbf0', panel2: '#eee8d5', border: '#d9d2bc', text: '#586e75', muted: '#6b7c7c', accent: '#1a6aa6', 'accent-bg': '#d6e6ee', danger: '#dc322f', ok: '#6b7d00', hover: '#e7e0c9',
      'border-hi': '#bdb59d', 'accent-hover': '#14548a', overlay: '#0a232b55', 'err-bg': '#f6ddd5', 'ok-bg': '#e4ead0', 'warn-bg': '#f3e6bf', 'chg-bg': '#efdc9c', 'hot-bg': '#ebb9a8',
      'ok-fg': '#5a6b00', 'bad-fg': '#c02a28', 'del-fg': '#b02623', 'warn-fg': '#8a6500', scroll: '#d3cbb0', 'scroll-hi': '#b9b095', hit: '#f2dc8a', stripe: '#00000008', link: '#93a1a1',
      'tag-a': '#1f7f78', 'tag-b': '#8a6500', 'tag-c': '#b0286a',
    },
    line: '#f5eed9',
    syn: ['5f7000', '1f7f78', 'b0286a', '778888', '8a6500', '586e75'],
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
  // el tokenizador de SQL de Monaco emite «keyword.sql», «string.sql»… y el tema base los colorea con esa regla más específica: hay que pisar también la variante .sql
  rules: ([['keyword', 0], ['string', 1], ['number', 2], ['comment', 3], ['predefined', 4], ['operator', 5]] as const)
    .flatMap(([token, i]) => [token, token + '.sql', ...(token === 'comment' ? ['comment.quote.sql'] : []), ...(token === 'string' ? ['string.escape.sql'] : [])].map(tk => ({ token: tk, foreground: t.syn[i] }))),
  colors: {
    'editor.background': t.vars.bg, 'editorGutter.background': t.vars.bg, 'editor.lineHighlightBackground': t.line,
    'editor.foreground': t.vars.text, 'editorCursor.foreground': t.vars.accent, 'editor.selectionBackground': t.vars['accent-bg'],
    'editorLineNumber.foreground': t.vars.muted,
  },
}))
