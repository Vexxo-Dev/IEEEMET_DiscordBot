import { Events } from 'discord.js';
import { commandData } from './commands/apply-template.js';

/**
 * Owns gateway state, outbox flushing, and graceful shutdown.
 * Discord.js reconnects the gateway by itself; this runtime tracks the state,
 * logs the change, and records it in the outbox.
 */
export function createRuntime({
  client,
  config,
  backend,
  outbox,
  logger,
  health = null,
  registerCommands,
  exit = (code) => process.exit(code),
  shutdownTimeoutMs = 5000,
  flushIntervalMs = 0,
  now = () => new Date(),
}) {
  const state = {
    discord: 'starting',
    commandsRegistered: false,
    lastReadyAt: null,
    lastDisconnectAt: null,
  };
  let shuttingDown = false;
  let exitCalled = false;
  let flushTimer = null;
  let flushPromise = null;

  const withTimeout = (task, label) =>
    Promise.race([
      Promise.resolve(task)
        .then((value) => value)
        .catch((error) => {
          logger.warn('runtime.cleanup_failed', { step: label, error });
        }),
      new Promise((resolve) => setTimeout(resolve, shutdownTimeoutMs)),
    ]);

  async function emitEvent(type, details = {}) {
    if (!outbox) return;
    try {
      await outbox.enqueue({ type, occurredAt: now().toISOString(), guildId: config.guildId, details });
    } catch (error) {
      logger.warn('outbox.enqueue_failed', { type, error });
    }
  }

  async function flushOutbox(force = false) {
    if (shuttingDown && !force) return { sent: 0, remaining: 0 };
    if (flushPromise) return flushPromise;
    const promise = (async () => {
      if (!backend || !outbox) return { sent: 0, remaining: 0 };
      try {
        const result = await outbox.flush(backend);
        if (result.sent > 0) logger.info('outbox.flushed', { sent: result.sent });
        return result;
      } catch (error) {
        logger.warn('outbox.flush_error', { error });
        return { sent: 0, remaining: 0, error };
      }
    })();
    flushPromise = promise;
    promise.finally(() => {
      if (flushPromise === promise) flushPromise = null;
    });
    return promise;
  }

  function readiness() {
    const reasons = [];
    if (shuttingDown) reasons.push('shutting_down');
    if (state.discord !== 'connected') reasons.push('discord_not_connected');
    if (!state.commandsRegistered) reasons.push('commands_not_registered');
    const ready = reasons.length === 0;
    return {
      ready,
      body: {
        status: ready ? 'ready' : 'not_ready',
        discord: state.discord,
        commandsRegistered: state.commandsRegistered,
        configured: Boolean(config.siteUrl && config.botApiKey),
        reasons,
      },
    };
  }

  function attach() {
    client.on(Events.ClientReady, async (readyClient) => {
      state.discord = 'connected';
      state.lastReadyAt = now().toISOString();
      logger.info('bot.ready', {
        user: readyClient?.user?.tag ?? null,
        guildId: config.guildId,
        dryRun: config.dryRun,
      });
      if (config.dryRun) logger.info('bot.dry_run_enabled', {});
      if (!config.adminUserIds.length) logger.info('bot.no_admin_users', {});
      try {
        await registerCommands(readyClient, config.guildId, [commandData]);
        state.commandsRegistered = true;
        logger.info('commands.registered', { commands: ['apply_template'] });
      } catch (error) {
        logger.error('commands.register_failed', { error });
      }
      await emitEvent('bot.ready', {});
      await flushOutbox();
    });

    client.on(Events.ShardDisconnect, (event, shardId) => {
      state.discord = 'reconnecting';
      state.lastDisconnectAt = now().toISOString();
      logger.warn('gateway.disconnected', { shardId: shardId ?? null, code: event?.code ?? null });
      void emitEvent('gateway.disconnect', { shardId: shardId ?? null, code: event?.code ?? null });
    });

    client.on(Events.ShardReconnecting, (shardId) => {
      state.discord = 'reconnecting';
      logger.info('gateway.reconnecting', { shardId: shardId ?? null });
      void emitEvent('gateway.reconnecting', { shardId: shardId ?? null });
    });

    client.on(Events.ShardResume, (shardId, replayedEvents) => {
      state.discord = 'connected';
      logger.info('gateway.resumed', {
        shardId: shardId ?? null,
        replayedEvents: replayedEvents ?? 0,
      });
      void emitEvent('gateway.resume', { shardId: shardId ?? null });
      void flushOutbox();
    });

    client.on(Events.ShardError, (error, shardId) => {
      logger.error('gateway.shard_error', { shardId: shardId ?? null, error });
    });

    client.on(Events.Invalidated, () => {
      logger.error('gateway.invalidated', {});
      void emitEvent('gateway.invalidated', {}).then(() => shutdown('invalidated', 1));
    });

    client.on(Events.Error, (error) => logger.error('client.error', { error }));
    client.on(Events.Warn, (message) => logger.warn('client.warning', { message }));

    if (flushIntervalMs >= 1000 && !flushTimer) {
      flushTimer = setInterval(() => {
        if (shuttingDown) return;
        void flushOutbox();
      }, flushIntervalMs);
      flushTimer.unref?.();
    }
  }

  async function shutdown(signal, code = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    const previousState = state.discord;
    state.discord = 'stopped';
    logger.info('bot.shutdown_started', { signal });
    if (flushTimer) {
      clearInterval(flushTimer);
      flushTimer = null;
    }
    if (flushPromise) await withTimeout(flushPromise, 'active_flush');
    if (health) await withTimeout(health.stop(), 'health');
    if (client) await withTimeout(client.destroy(), 'client');
    await emitEvent('bot.shutdown', { signal, previousDiscordState: previousState });
    await withTimeout(flushOutbox(true), 'outbox');
    logger.info('bot.shutdown_complete', { signal });
    if (!exitCalled) {
      exitCalled = true;
      exit(code);
    }
  }

  return { attach, shutdown, readiness, state, flushOutbox, isShuttingDown: () => shuttingDown };
}
