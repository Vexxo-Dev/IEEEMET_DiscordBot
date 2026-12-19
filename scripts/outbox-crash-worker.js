import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createOutbox } from '../src/outbox.js';

const dataDir = process.env.OUTBOX_CRASH_DATA_DIR;
const mode = process.env.OUTBOX_CRASH_MODE || 'complete-temp';
const markerPath = path.join(dataDir, 'marker.txt');

async function writeMarker() {
  await fs.writeFile(markerPath, 'ready', 'utf8');
}

async function main() {
  await fs.mkdir(dataDir, { recursive: true });
  const outboxDir = path.join(dataDir, 'outbox');
  await fs.mkdir(outboxDir, { recursive: true });

  if (mode === 'partial-temp') {
    await fs.writeFile(path.join(outboxDir, 'broken.tmp'), '{not json', 'utf8');
    await writeMarker();
    await new Promise(() => { setInterval(() => {}, 1000); });
    return;
  }

  if (mode === 'complete-temp') {
    const event = { id: 'temp-event-1', type: 'bot.ready', guildId: process.env.GUILD_ID, occurredAt: '2026-12-16T10:00:00.000Z' };
    await fs.writeFile(path.join(outboxDir, 'leftover.tmp'), JSON.stringify(event), 'utf8');
    await writeMarker();
    await new Promise(() => { setInterval(() => {}, 1000); });
    return;
  }

  if (mode === 'enqueue-hang-before-rename') {
    const outbox = createOutbox({
      dir: dataDir,
      maxBytes: 100000,
      hooks: {
        beforeRename: async () => {
          await writeMarker();
          await new Promise(() => { setInterval(() => {}, 1000); });
        },
      },
    });
    await outbox.enqueue({ type: 'bot.ready', guildId: process.env.GUILD_ID });
    return;
  }

  if (mode === 'enqueue-hang-after-write') {
    const outbox = createOutbox({
      dir: dataDir,
      maxBytes: 100000,
      hooks: {
        afterWrite: async () => {
          await writeMarker();
          await new Promise(() => { setInterval(() => {}, 1000); });
        },
      },
    });
    await outbox.enqueue({ type: 'bot.ready', guildId: process.env.GUILD_ID });
    return;
  }

  if (mode === 'backend-accept-then-crash') {
    const outbox = createOutbox({
      dir: dataDir,
      maxBytes: 100000,
      hooks: {
        beforeUnlink: async () => {
          await writeMarker();
          await new Promise(() => { setInterval(() => {}, 1000); });
        },
      },
    });
    const event = await outbox.enqueue({ type: 'bot.ready', guildId: process.env.GUILD_ID, id: process.env.EVENT_ID });
    const backend = { async logEvents() {} };
    await outbox.flush(backend, { batchSize: 20 });
    return;
  }
}

main().catch(async (error) => {
  await fs.writeFile(path.join(dataDir, 'worker-error.txt'), String(error), 'utf8');
  process.exit(1);
});