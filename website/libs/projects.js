// The three project repos this site documents. Used by the sync script.
export const PROJECTS = [
  { id: 'backend', title: 'Relay and Backend', dir: 'Node.OSSWASMBackend', repo: 'ohmcodes/Node.OSSWASMBackend', downloadId: 'backend' },
  { id: 'plugin', title: 'OSS WASM Plugin', dir: 'UE59.Plugin.OSS.WASM', repo: 'ohmcodes/UE59.Plugin.OSS.WASM', downloadId: 'plugin' },
  { id: 'sample', title: 'Sample Client and Server', dir: 'UE59.OSSWASM_SampleBuildClientServer', repo: 'ohmcodes/UE59.OSSWASM_SampleBuildClientServer', downloadId: 'sample-server' },
];

// Words that must never reach the public site (checked in sync and in the tests).
// Built from pieces so this file does not trip its own scan.
export const BLOCKED_TERMS = [['cla', 'ude'], ['anth', 'ropic'], ['op', 'us 5'], ['son', 'net 5'], ['co-authored-by: ', 'cla']].map((p) => p.join(''));
