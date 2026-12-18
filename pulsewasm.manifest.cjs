// Adapted from Pulse's Apache-2.0 cache experiments for the standalone package.
'use strict';
const { contractId, npmPackage, authoring } = require('./pulse.package.json');
module.exports = {
  version: 'pulsewasm.lowerable-library-manifest.v2', kind: 'pulsewasm.lowerable-library-manifest',
  contractId, npmPackage, lowerableSubpath: npmPackage, facade: authoring,
  publicApi: { package: npmPackage, symbols: authoring.symbols },
  compiler: { version: 'pulsewasm.lowerable-compiler-builder.v1', entry: './builder.cjs', export: 'build',
    builderOwner: npmPackage, trust: 'build-dependency' },
  modes: {
    typescript: { entry: './index.js' }, jsEngine: { entry: './index.js' },
    wasm: { mode: 'wasm-sidecar', sidecar: './support.as.ts', hostCapabilities: [],
      lowerings: authoring.symbols.map(name => ({ tsSymbol: authoring.namespace + '.' + name,
        asSymbol: '__fastly_cache_' + name, hostCapabilities: [] })) }
  }
};
