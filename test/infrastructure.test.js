import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

process.env.ADMIN_USER_IDS = '123456789012345678';
process.env.DISCORD_GUILD_ID = '987654321098765432';
process.env.DISCORD_TOKEN = 'token-value-for-tests';
process.env.SITE_URL = 'https://example.com';
process.env.BOT_API_KEY = '0123456789abcdef0123456789abcdef';
process.env.DATA_DIR = await fs.mkdtemp(path.join(os.tmpdir(), 'bot-infra-'));

const { validateRuntimeConfig } = await import('../src/config.js');
const { createLogger, redactString } = await import('../src/logger.js');
const { createBackendClient, BackendError } = await import('../src/backend-client.js');
const { createOutbox } = await import('../src/outbox.js');
const { createHealthServer } = await import('../src/health.js');
const { createRuntime } = await import('../src/runtime.js');
const { registerCommands } = await import('../src/register.js');
const { PermissionFlagsBits } = await import('discord.js');
const { commandData, isCampAdmin } = await import('../src/commands/apply-template.js');

const baseConfig = {
  token: process.env.DISCORD_TOKEN,
  guildId: process.env.DISCORD_GUILD_ID,
  adminUserIds: [process.env.ADMIN_USER_IDS],
  templatePath: '../template.json',
  dryRun: false,
  createDelayMs: 400,
  planTtlMs: 15 * 60 * 1000,
  siteUrl: process.env.SITE_URL,
  botApiKey: process.env.BOT_API_KEY,
  dataDir: process.env.DATA_DIR,
  backendTimeoutMs: 5000,
  backendMaxRetries: 2,
  outboxFlushMs: 15000,
  outboxMaxBytes: 5 * 1024 * 1024,
  healthHost: '127.0.0.1',
  healthPort: 0,
};

test('config validation accepts a complete valid configuration', () => {
  assert.deepEqual(validateRuntimeConfig(baseConfig), []);
});

test('config validation reports every missing or invalid value', () => {
  const problems = validateRuntimeConfig({
    ...baseConfig,
    token: '',
    guildId: '123',
    adminUserIds: [],
    siteUrl: 'http://example.com',
    botApiKey: 'short',
    backendTimeoutMs: 99,
    backendMaxRetries: 9,
    healthPort: 70000,
  });
  assert.ok(problems.length >= 7, JSON.stringify(problems));
  assert.ok(problems.every((problem) => typeof problem === 'string' && problem.length > 0));
});

test('logger redacts registered secrets and bearer tokens', () => {
  const secret = process.env.BOT_API_KEY;
  const chunks = [];
  const logger = createLogger({
    secrets: [secret],
    stdout: { log: (line) => chunks.push(line), warn: (line) => chunks.push(line), error: (line) => chunks.push(line) },
    now: () => new Date('2026-12-16T10:00:00.000Z'),
  });
  logger.info('test.event', { message: `Authorization: Bearer ${secret}`, nested: { value: `Bot ${secret}` } });
  const output = chunks.join('\n');
  assert.ok(!output.includes(secret), 'secret leaked');
  assert.match(output, /\[redacted\]/);
  assert.match(output, /"event":"test.event"/);
  const parsed = JSON.parse(chunks[0]);
  assert.equal(parsed.level, 'info');
  assert.equal(typeof parsed.time, 'string');
});

test('backend client retries transient failures and succeeds', async () => {
  let calls = 0;
  const sleeps = [];
  const client = createBackendClient({
    siteUrl: 'https://example.com',
    apiKey: '0123456789abcdef0123456789abcdef',
    timeoutMs: 1000,
    maxRetries: 2,
    sleep: async (ms) => sleeps.push(ms),
    fetchImpl: async (url, options) => {
      calls += 1;
      if (calls < 3) throw new TypeError('network down');
      return new Response(JSON.stringify({ ok: true, attempts: calls }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });

  const result = await client.healthCheck();
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 3);
  assert.equal(calls, 3);
  assert.equal(sleeps.length, 2);
});

test('backend client does not retry authentication failures', async () => {
  let calls = 0;
  const client = createBackendClient({
    siteUrl: 'https://example.com',
    apiKey: '0123456789abcdef0123456789abcdef',
    timeoutMs: 1000,
    maxRetries: 3,
    sleep: async () => {},
    fetchImpl: async () => {
      calls += 1;
      return new Response(JSON.stringify({ error: { code: 'unauthorized' } }), { status: 401, headers: { 'Content-Type': 'application/json' } });
    },
  });

  await assert.rejects(client.healthCheck(), (error) => {
    assert.ok(error instanceof BackendError);
    assert.equal(error.code, 'authentication_error');
    assert.equal(error.retryable, false);
    return true;
  });
  assert.equal(calls, 1);
});

test('backend client does not retry validation failures', async () => {
  let calls = 0;
  const client = createBackendClient({
    siteUrl: 'https://example.com',
    apiKey: '0123456789abcdef0123456789abcdef',
    timeoutMs: 1000,
    maxRetries: 3,
    sleep: async () => {},
    fetchImpl: async () => {
      calls += 1;
      return new Response(JSON.stringify({ error: { code: 'invalid_payload' } }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    },
  });

  await assert.rejects(client.healthCheck(), (error) => {
    assert.ok(error instanceof BackendError);
    assert.equal(error.code, 'validation_error');
    assert.equal(error.retryable, false);
    return true;
  });
  assert.equal(calls, 1);
});

test('backend client times out and reports a timeout error', async () => {
  const client = createBackendClient({
    siteUrl: 'https://example.com',
    apiKey: '0123456789abcdef0123456789abcdef',
    timeoutMs: 10,
    maxRetries: 0,
    sleep: async () => {},
    fetchImpl: async (_url, options) => {
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    },
  });

  await assert.rejects(client.healthCheck(), (error) => {
    assert.ok(error instanceof BackendError);
    assert.equal(error.code, 'timeout');
    assert.equal(error.retryable, true);
    return true;
  });
});

test('backend client retries 429 and 5xx and then succeeds', async () => {
  const statuses = [429, 500, 200];
  const client = createBackendClient({
    siteUrl: 'https://example.com',
    apiKey: '0123456789abcdef0123456789abcdef',
    timeoutMs: 1000,
    maxRetries: 3,
    sleep: async () => {},
    fetchImpl: async () => new Response(JSON.stringify({ ok: statuses.length === 1 }), {
      status: statuses.shift(),
      headers: { 'Content-Type': 'application/json', 'Retry-After': '0' },
    }),
  });

  const result = await client.healthCheck();
  assert.equal(result.ok, true);
});

test('outbox persists events and flushes them in batches', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'outbox-'));
  const outbox = createOutbox({ dir, maxBytes: 100000, now: () => new Date('2026-12-16T10:00:00.000Z') });
  await outbox.enqueue({ type: 'bot.startup', guildId: baseConfig.guildId, details: { dryRun: false } });
  await outbox.enqueue({ type: 'bot.ready', guildId: baseConfig.guildId });

  const before = await outbox.pending();
  assert.equal(before.length, 2);

  const backend = {
    async logEvents(events) {
      assert.equal(events.length, 2);
    },
  };
  const result = await outbox.flush(backend, { batchSize: 2 });
  assert.equal(result.sent, 2);
  assert.equal(result.remaining, 0);
  assert.equal(await outbox.count(), 0);

  const reopened = createOutbox({ dir, maxBytes: 100000 });
  assert.equal(await reopened.count(), 0);
});

test('outbox preserves events on non-retryable backend failures', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'outbox-fail-'));
  const outbox = createOutbox({ dir, maxBytes: 100000, now: () => new Date('2026-12-16T10:00:00.000Z') });
  await outbox.enqueue({ type: 'bot.startup', guildId: baseConfig.guildId });

  const backend = {
    async logEvents() {
      throw new BackendError('authentication_error', 'bad key', { status: 401, retryable: false });
    },
  };
  const result = await outbox.flush(backend);
  assert.equal(result.sent, 0);
  assert.equal(result.remaining, 1);
  assert.equal(await outbox.count(), 1);
});

test('outbox drops oldest events when it exceeds the size limit', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'outbox-size-'));
  const outbox = createOutbox({ dir, maxBytes: 120, now: () => new Date('2026-12-16T10:00:00.000Z') });
  await outbox.enqueue({ type: 'bot.startup', guildId: baseConfig.guildId, details: { value: 'a'.repeat(80) } });
  await outbox.enqueue({ type: 'bot.ready', guildId: baseConfig.guildId });
  assert.equal(await outbox.count(), 1);
});

test('health server reports liveness and readiness', async () => {
  const server = createHealthServer({
    host: '127.0.0.1',
    port: 0,
    getState: () => ({ ready: false, body: { status: 'not_ready', reasons: ['discord_not_connected'] } }),
  });
  const address = await server.start();
  const port = address.port;

  const healthz = await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.equal(healthz.status, 200);
  const healthBody = await healthz.json();
  assert.equal(healthBody.status, 'ok');

  const readyz = await fetch(`http://127.0.0.1:${port}/readyz`);
  assert.equal(readyz.status, 503);
  const readyBody = await readyz.json();
  assert.equal(readyBody.status, 'not_ready');

  const missing = await fetch(`http://127.0.0.1:${port}/nope`);
  assert.equal(missing.status, 404);

  const post = await fetch(`http://127.0.0.1:${port}/healthz`, { method: 'POST' });
  assert.equal(post.status, 405);

  await server.stop();
});

test('runtime tracks gateway disconnect and reconnect', async () => {
  const listeners = new Map();
  const fakeClient = {
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(handler);
    },
    destroy: async () => {},
  };
  const logger = { info() {}, warn() {}, error() {} };
  const outbox = {
    async enqueue() {},
    async flush() { return { sent: 0 }; },
  };
  const config = baseConfig;
  const runtime = createRuntime({
    client: fakeClient,
    config,
    backend: {},
    outbox,
    logger,
    registerCommands: async () => {},
    exit: () => {},
  });
  runtime.attach();

  const readyHandlers = listeners.get('clientReady') ?? [];
  assert.equal(readyHandlers.length, 1);

  const disconnected = [];
  listeners.get('shardDisconnect')?.forEach((handler) => handler({ code: 1001 }, 0));
  assert.equal(runtime.state.discord, 'reconnecting');

  listeners.get('shardReconnecting')?.forEach((handler) => handler(0));
  listeners.get('shardResume')?.forEach((handler) => handler(0, 4));
  assert.equal(runtime.state.discord, 'connected');

  assert.equal(runtime.readiness().ready, false, 'commands were never registered');
});

test('runtime graceful shutdown is idempotent', async () => {
  const calls = { destroy: 0, exit: 0, stop: 0, flush: 0 };
  const fakeClient = {
    on() {},
    destroy: async () => { calls.destroy += 1; },
  };
  const health = {
    async stop() { calls.stop += 1; },
  };
  const outbox = {
    async enqueue() {},
    async flush() { calls.flush += 1; return { sent: 0 }; },
  };
  const logger = { info() {}, warn() {}, error() {} };
  const runtime = createRuntime({
    client: fakeClient,
    config: baseConfig,
    backend: {},
    outbox,
    logger,
    health,
    registerCommands: async () => {},
    exit: () => { calls.exit += 1; },
    shutdownTimeoutMs: 20,
  });
  await runtime.shutdown('SIGTERM', 0);
  await runtime.shutdown('SIGTERM', 0);
  assert.equal(calls.destroy, 1);
  assert.equal(calls.stop, 1);
  assert.equal(calls.exit, 1);
  assert.ok(calls.flush >= 1);
});

test('command registration preserves unrelated commands', async () => {
  const calls = { fetch: 0, create: 0, edit: 0, commands: null };
  const fakeClient = {
    guilds: {
      async fetch(id) {
        calls.fetch += 1;
        assert.equal(id, baseConfig.guildId);
        return {
          commands: {
            async fetch() {
              return new Map([['existing-id', { id: 'existing-id', name: 'unrelated_command' }]]);
            },
            async create(command) {
              calls.create += 1;
              return { id: 'new-id', name: command.name };
            },
            async edit(id, command) {
              calls.edit += 1;
              return { id, name: command.name };
            },
          },
        };
      },
    },
  };
  const result = await registerCommands(fakeClient, baseConfig.guildId, [commandData]);
  assert.equal(calls.fetch, 1);
  assert.equal(calls.create, 1);
  assert.equal(calls.edit, 0);
  assert.equal(result.commands.length, 1);
  assert.equal(result.commands[0].name, 'apply_template');
});

test('command registration updates an existing apply_template command', async () => {
  const calls = { fetch: 0, create: 0, edit: 0 };
  const fakeClient = {
    guilds: {
      async fetch(id) {
        calls.fetch += 1;
        assert.equal(id, baseConfig.guildId);
        return {
          commands: {
            async fetch() {
              return new Map([['apply-id', { id: 'apply-id', name: 'apply_template' }]]);
            },
            async create() {
              calls.create += 1;
              return { id: 'new-id', name: 'apply_template' };
            },
            async edit(id) {
              calls.edit += 1;
              return { id, name: 'apply_template' };
            },
          },
        };
      },
    },
  };
  await registerCommands(fakeClient, baseConfig.guildId, [commandData]);
  assert.equal(calls.create, 0);
  assert.equal(calls.edit, 1);
});

test('apply_template command data keeps its name and description', () => {
  assert.equal(commandData.name, 'apply_template');
  assert.match(commandData.description, /camp template/i);
});

test('isCampAdmin requires both an allowlisted ID and Administrator', () => {
  const interaction = {
    user: { id: '123456789012345678' },
    memberPermissions: { has: (permission) => permission === PermissionFlagsBits.Administrator },
  };
  assert.equal(isCampAdmin(interaction), true);
  assert.equal(isCampAdmin({ user: { id: '999' }, memberPermissions: { has: () => true } }), false);
});


test('runtime clears its periodic flush timer on shutdown', async () => {
  const originalSetInterval = global.setInterval;
  const originalClearInterval = global.clearInterval;
  let cleared = 0;
  global.setInterval = (callback, delay) => ({ unref() {}, delay });
  global.clearInterval = () => { cleared += 1; };

  try {
    const fakeClient = {
      on() {},
      destroy: async () => {},
    };
    const outbox = { async enqueue() {}, async flush() { return { sent: 0 }; } };
    const logger = { info() {}, warn() {}, error() {} };
    const runtime = createRuntime({
      client: fakeClient,
      config: baseConfig,
      backend: {},
      outbox,
      logger,
      registerCommands: async () => {},
      exit: () => {},
      flushIntervalMs: 1000,
    });
    runtime.attach();
    await runtime.shutdown('SIGTERM', 0);
    assert.equal(cleared, 1);
  } finally {
    global.setInterval = originalSetInterval;
    global.clearInterval = originalClearInterval;
  }
});

test('runtime waits for an active flush during shutdown', async () => {
  let resolveFlush;
  let first = true;
  const outbox = {
    async enqueue() {},
    async flush() {
      if (first) {
        first = false;
        return new Promise((resolve) => { resolveFlush = resolve; });
      }
      return { sent: 0, remaining: 0 };
    },
  };
  const fakeClient = { on() {}, destroy: async () => {} };
  const health = { async stop() {} };
  const logger = { info() {}, warn() {}, error() {} };
  const runtime = createRuntime({
    client: fakeClient,
    config: baseConfig,
    backend: {},
    outbox,
    logger,
    health,
    registerCommands: async () => {},
    exit: () => {},
    shutdownTimeoutMs: 100,
    flushIntervalMs: 0,
  });

  const activeFlush = runtime.flushOutbox();
  const shutdownPromise = runtime.shutdown('SIGTERM', 0);
  resolveFlush({ sent: 1, remaining: 0 });
  await shutdownPromise;
  await activeFlush;
  assert.equal(runtime.isShuttingDown(), true);
});
