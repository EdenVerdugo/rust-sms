// el tokenizador de JSON de Monaco no trae tipos
declare module '*/features/json/tokenization.js' {
  import type { languages } from 'monaco-editor/editor/editor.api'
  export function createTokenizationSupport(supportComments: boolean): languages.TokensProvider
}

// utif (decodificador de TIFF en JavaScript) no trae tipos
declare module 'utif' {
  interface IFD { width: number; height: number; t256?: number[]; t257?: number[] }
  const UTIF: {
    decode(buffer: ArrayBuffer): IFD[]
    decodeImage(buffer: ArrayBuffer, ifd: IFD): void
    toRGBA8(ifd: IFD): Uint8Array
  }
  export default UTIF
}
