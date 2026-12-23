// Runs the real entry point in its own process, for tests that need two servers.
// Windows can't send SIGTERM to a process, so the message 'SIGTERM' runs the same shutdown handler.
process.on('message', (m) => m === 'SIGTERM' && process.emit('SIGTERM'));
await import('../server/index.js');
