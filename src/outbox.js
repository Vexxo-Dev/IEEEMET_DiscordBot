import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/**
 * Persistent event outbox. Each event is one file, written to DATA_DIR/outbox.
 * Events survive a restart and are removed only after the backend accepts them.
 * Retries send the same event id, so the backend stores each event once.
 *
 * Delivery semantics: at-least-once. A crash between backend acceptance and
 * local acknowledgement leaves the file in place; the next flush re-sends it
 * and the backend deduplicates by dedupe_key. Events are never silently
 * discarded. When storage reaches capacity, enqueue fails loudly instead.
 *
 * Concurrency: enqueue operations are serialized inside this process. Multiple
 * bot processes sharing one outbox directory are not supported; run a single
 * writer per DATA_DIR.
 *
 * Capacity model:
 *   - maxBytes bounds the combined size of main event files, temporary files,
 *     and quarantined files on disk.
 *   - quarantineMaxBytes bounds the size of the quarantine directory alone.
 *   Quarantined files always count toward maxBytes. Quarantined files are
 *   never deleted automatically to make room; when a limit is reached the
 *   operation fails safely with a warning.
 */
export function createOutbox({
  dir,
  maxBytes = 5 * 1024 * 1024,
  quarantineMaxBytes,
  maxQuarantineBytes,
  quarantineCapacity,
  logger = null,
  now = () => new Date(),
  idFactory = randomUUID,
  warnThreshold = 0.8,
  hooks = null,
}) {
  const resolvedQuarantineMax = quarantineMaxBytes ?? maxQuarantineBytes ?? quarantineCapacity;
  const quarantineMax = resolvedQuarantineMax === undefined ? maxBytes : Number(resolvedQuarantineMax);

  const eventsDir = path.join(dir, 'outbox');
  const quarantineDir = path.join(eventsDir, 'quarantine');

  let enqueueLock = Promise.resolve();
  let recoveryDone = false;

  const ensureDir = async () => {
    await mkdir(eventsDir, { recursive: true });
    await mkdir(quarantineDir, { recursive: true });
    if (!recoveryDone) {
      await recoverTemporaryFiles();
      recoveryDone = true;
    }
  };

  const listMainFiles = async () => {
    try {
      return (await readdir(eventsDir)).filter((name) => name.endsWith('.json')).sort();
    } catch {
      return [];
    }
  };

  const listTempFiles = async () => {
    try {
      return (await readdir(eventsDir)).filter((name) => name.endsWith('.tmp'));
    } catch {
      return [];
    }
  };

  const listQuarantineFiles = async () => {
    try {
      return await readdir(quarantineDir);
    } catch {
      return [];
    }
  };

  const fileNameOf = (event) => `${Date.parse(event.occurredAt)}-${event.id}.json`;

  function isValidEvent(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && typeof value.id === 'string' && typeof value.occurredAt === 'string';
  }

  async function statSize(filePath) {
    try {
      return (await stat(filePath)).size;
    } catch {
      return 0;
    }
  }

  async function quarantineBytes() {
    let total = 0;
    for (const name of await listQuarantineFiles()) {
      total += await statSize(path.join(quarantineDir, name));
    }
    return total;
  }

  async function totalBytes() {
    let total = 0;
    for (const name of await listMainFiles()) total += await statSize(path.join(eventsDir, name));
    for (const name of await listTempFiles()) total += await statSize(path.join(eventsDir, name));
    for (const name of await listQuarantineFiles()) total += await statSize(path.join(quarantineDir, name));
    return total;
  }

  async function quarantineFile(sourcePath, reason) {
    let size = 0;
    try {
      size = (await stat(sourcePath)).size;
    } catch {
      size = 0;
    }
    const currentQ = await quarantineBytes();
    if (quarantineMax > 0 && currentQ + size > quarantineMax) {
      logger?.warn('outbox.quarantine_capacity_reached', {
        file: path.basename(sourcePath),
        reason,
        quarantineBytes: currentQ,
        incomingBytes: size,
        quarantineMaxBytes: quarantineMax,
      });
      return false;
    }
    const base = path.basename(sourcePath);
    const target = path.join(quarantineDir, `${Date.now()}-${base}.quarantined`);
    try {
      await rename(sourcePath, target);
    } catch (error) {
      logger?.warn('outbox.quarantine_failed', { file: base, reason, error: error?.code ?? 'unknown' });
      return false;
    }
    logger?.warn('outbox.quarantined', { file: base, reason, quarantinedAs: path.basename(target) });
    return true;
  }

  async function recoverTemporaryFiles() {
    let names = [];
    try {
      names = await readdir(eventsDir);
    } catch {
      names = [];
    }
    for (const name of names) {
      if (!name.endsWith('.tmp')) continue;
      const tempPath = path.join(eventsDir, name);
      let parsed = null;
      let valid = false;
      try {
        const raw = await readFile(tempPath, 'utf8');
        parsed = JSON.parse(raw);
        valid = isValidEvent(parsed);
      } catch {
        valid = false;
      }
      if (valid) {
        const tempSize = await statSize(tempPath);
        const currentTotal = await totalBytes();
        const excluding = currentTotal - tempSize;
        if (maxBytes > 0 && excluding + tempSize > maxBytes) {
          await quarantineFile(tempPath, 'recovery_capacity_exceeded');
          continue;
        }
        const target = path.join(eventsDir, fileNameOf(parsed));
        try {
          await stat(target);
          await quarantineFile(tempPath, 'duplicate_recovery');
        } catch {
          try {
            await hooks?.beforeRename?.();
            await rename(tempPath, target);
            logger?.warn('outbox.recovered_temp', { file: name });
          } catch {
            await quarantineFile(tempPath, 'recovery_rename_failed');
          }
        }
      } else {
        await quarantineFile(tempPath, 'invalid_temporary_file');
      }
    }
  }

  async function enqueue(input) {
    const previous = enqueueLock;
    let release;
    enqueueLock = new Promise((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      await ensureDir();
      const event = {
        ...input,
        id: input.id ?? idFactory(),
        occurredAt: input.occurredAt ?? now().toISOString(),
      };
      const target = path.join(eventsDir, fileNameOf(event));
      const temp = `${target}.tmp`;
      const payload = JSON.stringify(event);
      const incomingSize = Buffer.byteLength(payload, 'utf8');

      const current = await totalBytes();
      if (maxBytes > 0 && current + incomingSize > maxBytes) {
        logger?.warn('outbox.capacity_reached', {
          currentBytes: current,
          incomingBytes: incomingSize,
          maxBytes,
          pending: await listMainFiles().then((n) => n.length).catch(() => 0),
        });
        throw new Error('outbox capacity reached');
      }
      if (maxBytes > 0 && current / maxBytes >= warnThreshold) {
        logger?.warn('outbox.capacity_warning', {
          currentBytes: current,
          maxBytes,
          utilization: Number((current / maxBytes).toFixed(3)),
        });
      }

      if (hooks?.beforeWrite) await hooks.beforeWrite();
      await writeFile(temp, payload, { encoding: 'utf8', mode: 0o600 });
      if (hooks?.afterWrite) await hooks.afterWrite();
      if (hooks?.beforeRename) await hooks.beforeRename();
      await rename(temp, target);
      if (hooks?.afterRename) await hooks.afterRename();
      return event;
    } finally {
      release();
    }
  }

  async function pending() {
    await ensureDir();
    const items = [];
    for (const name of await listMainFiles()) {
      const file = path.join(eventsDir, name);
      try {
        const event = JSON.parse(await readFile(file, 'utf8'));
        if (!isValidEvent(event)) throw new Error('not an object');
        items.push({ file, event });
      } catch {
        logger?.warn('outbox.corrupt_event', { file: name });
        await quarantineFile(file, 'corrupt_event');
      }
    }
    return items;
  }

  async function flush(backend, { batchSize = 20, beforeUnlink } = {}) {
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
      if (beforeUnlink) await beforeUnlink();
      if (hooks?.beforeUnlink) await hooks.beforeUnlink();
      for (const item of batch) await unlink(item.file).catch(() => {});
      sent += batch.length;
    }
  }

  async function count() {
    await ensureDir();
    return (await listMainFiles()).length;
  }

  async function bytes() {
    await ensureDir();
    return totalBytes();
  }

  return { dir: eventsDir, enqueue, pending, flush, count, bytes, quarantineDir, quarantineBytes };
}