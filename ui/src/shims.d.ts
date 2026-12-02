// el tokenizador de JSON de Monaco no trae tipos
declare module '*/features/json/tokenization.js' {
  import type { languages } from 'monaco-editor/editor/editor.api'
  export function createTokenizationSupport(supportComments: boolean): languages.TokensProvider
}
