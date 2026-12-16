import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/**
 * Persistent event outbox. Each event is one file, written to DATA_DIR/outbox.
 * Events survive a restart and are removed only after the backend accepts them.
 * Retries send the same event id, so the backend stores each event once.
 */
export function createOutbox({
  dir,
  maxBytes = 5 * 1024 * 1024,
  logger = null,
  now = () => new Date(),
  idFactory = randomUUID,
}) {
  const eventsDir = path.join(dir, 'outbox');

  const ensureDir = () => mkdir(eventsDir, { recursive: true });
  const listFiles = async () => (await readdir(eventsDir)).filter((name) => name.endsWith('.json')).sort();
  const fileNameOf = (event) => `${Date.parse(event.occurredAt)}-${event.id}.json`;

  async function prune() {
    if (!(maxBytes > 0)) return;
    const names = await listFiles();
    const entries = [];
    let total = 0;
    for (const name of names) {
      try {
        const info = await stat(path.join(eventsDir, name));
        entries.push({ name, size: info.size });
        total += info.size;
      } catch {
        // A concurrent flush may have removed the file.
      }
    }
    while (total > maxBytes && entries.length > 1) {
      const oldest = entries.shift();
      await unlink(path.join(eventsDir, oldest.name)).catch(() => {});
      total -= oldest.size;
      logger?.warn('outbox.dropped', { reason: 'size_limit' });
    }
  }

  async function enqueue(input) {
    await ensureDir();
    const event = {
      ...input,
      id: input.id ?? idFactory(),
      occurredAt: input.occurredAt ?? now().toISOString(),
    };
    const target = path.join(eventsDir, fileNameOf(event));
    const temp = `${target}.tmp`;
    await writeFile(temp, JSON.stringify(event), { encoding: 'utf8', mode: 0o600 });
    await rename(temp, target);
    await prune();
    return event;
  }

  async function pending() {
    await ensureDir();
    const items = [];
    for (const name of await listFiles()) {
      const file = path.join(eventsDir, name);
      try {
        const event = JSON.parse(await readFile(file, 'utf8'));
        if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('not an object');
        items.push({ file, event });
      } catch {
        // A corrupt file must not block all later events.
        logger?.warn('outbox.corrupt_event', { file: name });
        await unlink(file).catch(() => {});
      }
    }
    return items;
  }

  async function flush(backend, { batchSize = 20 } = {}) {
    let sent = 0;
    for (;;) {
      const items = await pending();
      if (!items.length) return { sent, remaining: 0 };
      const batch = items.slice(0, batchSize);
      try {
        await backend.logEvents(batch.map((item) => item.event));
      } catch (error) {
        logger?.warn('outbox.flush_failed', {
          code: error?.code ?? 'unknown',
          retryable: error?.retryable === true,
          remaining: items.length,
        });
        return { sent, remaining: items.length, error };
      }
      for (const item of batch) await unlink(item.file).catch(() => {});
      sent += batch.length;
    }
  }

  async function count() {
    await ensureDir();
    return (await listFiles()).length;
  }

  return { dir: eventsDir, enqueue, pending, flush, count };
}
