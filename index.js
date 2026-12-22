// Adapted from Pulse's Apache-2.0 cache experiments for the standalone package.
function unavailable() { throw new Error('PULSE_HOST_EXTENSION_TARGET'); }
export { unavailable as lookup, unavailable as lookupRequired,
  unavailable as inspect, unavailable as inspectRequired, unavailable as fill,
  unavailable as lookupForRefresh, unavailable as lookupRequiredForRefresh, unavailable as refresh,
  unavailable as fillWithMetadata, unavailable as cancel };
