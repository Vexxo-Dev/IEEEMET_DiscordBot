import { Client, Events, GatewayIntentBits, MessageFlags } from 'discord.js';
import { assertRuntimeConfig, config } from './config.js';
import { createLogger } from './logger.js';
import { createBackendClient } from './backend-client.js';
import { createOutbox } from './outbox.js';
import { createHealthServer } from './health.js';
import { createRuntime } from './runtime.js';
import { registerCommands } from './register.js';
import { commandData, handleApplyTemplate, handlePlanButton } from './commands/apply-template.js';
import { publishPendingSessions, openDueSessions, recoverOverdueSessions, handleAnswerButton } from './quiz.js';

const logger = createLogger({ secrets: [config.token, config.botApiKey] });

try {
  assertRuntimeConfig();
} catch (error) {
  logger.error('bot.config_invalid', { error });
  process.exit(1);
}

const backend = createBackendClient({
  siteUrl: config.siteUrl,
  apiKey: config.botApiKey,
  timeoutMs: config.backendTimeoutMs,
  maxRetries: config.backendMaxRetries,
  logger,
});
const outbox = createOutbox({
  dir: config.dataDir,
  maxBytes: config.outboxMaxBytes,
  logger,
});

const client = new Client({
  // No privileged intents are needed. Voice states are used from Phase 5 on.
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

let runtime;
const health = createHealthServer({
  host: config.healthHost,
  port: config.healthPort,
  getState: () => runtime.readiness(),
});

runtime = createRuntime({
  client,
  config,
  backend,
  outbox,
  logger,
  health,
  registerCommands,
  flushIntervalMs: config.outboxFlushMs,
});

runtime.attach();

function reconcileVoiceStates() {
  for (const guild of client.guilds.cache.values()) {
    for (const voiceState of guild.voiceStates.cache.values()) {
      if (voiceState.member?.user?.bot || !voiceState.channelId) continue;
      const event = {
        type: 'attendance.voice_state',
        occurredAt: new Date().toISOString(),
        guildId: config.guildId,
        discordUserId: voiceState.member.id,
        channelId: voiceState.channelId,
        details: {
          previousChannelId: null,
          newChannelId: voiceState.channelId,
          reconcile: true,
        },
      };
      outbox.enqueue(event).catch((error) => logger.warn('outbox.enqueue_failed', { type: event.type, error }));
    }
  }
}

client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  const member = newState.member ?? oldState.member;
  if (!member || member.user?.bot) return;
  const previousChannelId = oldState.channelId ?? null;
  const newChannelId = newState.channelId ?? null;
  if (previousChannelId === newChannelId) return;
  const event = {
    type: 'attendance.voice_state',
    occurredAt: new Date().toISOString(),
    guildId: config.guildId,
    discordUserId: member.id,
    channelId: newChannelId ?? previousChannelId,
    details: { previousChannelId, newChannelId },
  };
  outbox.enqueue(event).catch((error) => logger.warn('outbox.enqueue_failed', { type: event.type, error }));
});

client.on(Events.ClientReady, () => {
  setTimeout(reconcileVoiceStates, 1000);
  setTimeout(() => { publishPendingSessions({ backend, client, logger }); }, 2000);
  setInterval(() => { publishPendingSessions({ backend, client, logger }); openDueSessions({ backend, logger }); recoverOverdueSessions({ backend, logger }); }, 30000);
});
client.on(Events.ShardResume, () => reconcileVoiceStates());

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isChatInputCommand() && interaction.commandName === 'apply_template') {
      await handleApplyTemplate(interaction);
      return;
    }
    if (interaction.isButton()) {
      if (interaction.customId?.startsWith('quizans|')) {
        await handleAnswerButton(interaction, { backend, logger });
        return;
      }
      await handlePlanButton(interaction);
    }
  } catch (error) {
    logger.error('interaction.failed', { error });
    const content = 'Something went wrong. Nothing was changed. Try again.';
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content, components: [] }).catch(() => {});
    } else {
      await interaction.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  }
});

async function start() {
  logger.info('bot.startup', {
    guildId: config.guildId,
    dryRun: config.dryRun,
    healthPort: config.healthPort,
  });
  try {
    await outbox.enqueue({
      type: 'bot.startup',
      occurredAt: new Date().toISOString(),
      guildId: config.guildId,
      details: { dryRun: config.dryRun },
    });
  } catch (error) {
    logger.warn('outbox.enqueue_failed', { type: 'bot.startup', error });
  }

  if (config.healthPort > 0) {
    try {
      const address = await health.start();
      logger.info('health.started', { host: config.healthHost, port: address.port ?? config.healthPort });
    } catch (error) {
      logger.error('health.start_failed', { error });
    }
  }

  try {
    await client.login(config.token);
  } catch (error) {
    logger.error('bot.login_failed', { error });
    await runtime.shutdown('login_failed', 1);
  }
}

process.on('SIGTERM', () => void runtime.shutdown('SIGTERM', 0));
process.on('SIGINT', () => void runtime.shutdown('SIGINT', 0));
process.on('unhandledRejection', (error) => {
  logger.error('process.unhandled_rejection', { error });
  void runtime.shutdown('unhandledRejection', 1);
});
process.on('uncaughtException', (error) => {
  logger.error('process.uncaught_exception', { error });
  void runtime.shutdown('uncaughtException', 1);
});

start();
