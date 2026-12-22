import { defineConfig } from '@pulse-compute/pulse'
export default defineConfig((_scope) => ({
 pulse: {entry:'app.ts',defaultProfile:'edge',strict:true},
 edge: {host:'fastly',target:'javascript',outDir:'out'}
}))
