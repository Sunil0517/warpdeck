import { loadOrCreateConfig } from './config.js';
import { detectHostDiagnostics } from './platform.js';
import { WarpDeckAgent } from './agent.js';

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx === -1) return undefined;
  return process.argv[idx + 1];
}

if (process.argv.includes('--diagnostics')) {
  const diag = detectHostDiagnostics();
  console.log(JSON.stringify(diag, null, 2));
  process.exit(0);
}

const config = loadOrCreateConfig({
  relayUrl: getArg('--relay') ?? process.env.WARPDECK_RELAY_URL,
  deviceName: getArg('--name') ?? process.env.WARPDECK_DEVICE_NAME,
  unattendedPassphrase: getArg('--unattended-pass') ?? process.env.WARPDECK_UNATTENDED_PASS,
  rotatePairingCode: process.argv.includes('--rotate-code'),
});

const agent = new WarpDeckAgent({ config });
const diag = agent.getDiagnostics();

console.log('===============================================');
console.log('  WarpDeck Host Agent v0.1.0');
console.log('===============================================');
console.log(`  Device ID     : ${config.deviceId}`);
console.log(`  Device Name   : ${config.deviceName}`);
console.log(`  Pairing Code  : ${config.pairingCode}`);
console.log(`  Unattended    : ${config.unattendedEnabled ? 'ENABLED' : 'OFF (one-time code)'}`);
console.log(`  OS / Display  : ${diag.distro} / ${diag.displayServer.toUpperCase()} (${diag.compositor})`);
console.log(`  HW Encoder    : ${diag.hardwareEncoder}`);
console.log(`  Relay Server  : ${config.relayUrl}`);
console.log('===============================================');

if (diag.recommendedCommands.length > 0) {
  console.log('\nRecommended setup commands for this machine:');
  for (const cmd of diag.recommendedCommands) {
    console.log(`  $ ${cmd}`);
  }
  console.log('');
}

agent.start();

const shutdown = () => {
  console.log('\nStopping WarpDeck Agent...');
  agent.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
