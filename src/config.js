import 'dotenv/config';
import { fileURLToPath } from 'node:url';

const readFlag = (value, fallback) =>
  value === undefined || value === '' ? fallback : /^(1|true|yes|on)$/i.test(value);

const readInt = (value, fallback) => {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

const readList = (value) =>
  String(value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

const DISCORD_ID = /^[0-9]{15,20}$/;
export const MIN_BOT_API_KEY_LENGTH = 32;

export function isHttpsUrl(value) {
  try {
    const url = new URL(String(value ?? ''));
    if (url.protocol === 'https:' && url.hostname.length > 0) return true;
    // Local development may use plain HTTP, but only for loopback hosts.
    if (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

const defaultTemplate = fileURLToPath(new URL('../template.json', import.meta.url));

export const config = {
  token: String(process.env.DISCORD_TOKEN ?? '').trim(),
  guildId: String(process.env.DISCORD_GUILD_ID ?? '').trim(),
  adminUserIds: readList(process.env.ADMIN_USER_IDS),
  templatePath: process.env.TEMPLATE_PATH ? String(process.env.TEMPLATE_PATH) : defaultTemplate,
  dryRun: readFlag(process.env.BOT_DRY_RUN, false),
  createDelayMs: readInt(process.env.CREATE_DELAY_MS, 400),
  planTtlMs: readInt(process.env.PLAN_TTL_MS, 15 * 60 * 1000),
  siteUrl: String(process.env.SITE_URL ?? '').trim().replace(/\/+$/, ''),
  botApiKey: String(process.env.BOT_API_KEY ?? '').trim(),
  dataDir: String(process.env.DATA_DIR ?? './data').trim(),
  backendTimeoutMs: readInt(process.env.BACKEND_TIMEOUT_MS, 5000),
  backendMaxRetries: readInt(process.env.BACKEND_MAX_RETRIES, 2),
  outboxFlushMs: readInt(process.env.OUTBOX_FLUSH_MS, 15000),
  outboxMaxBytes: readInt(process.env.OUTBOX_MAX_BYTES, 5 * 1024 * 1024),
  healthHost: String(process.env.HEALTH_HOST ?? '127.0.0.1').trim(),
  healthPort: readInt(process.env.HEALTH_PORT, 0),
};

/** Returns a list of problems. Messages name variables only, never values. */
export function validateRuntimeConfig(values) {
  const problems = [];
  if (!values.token) problems.push('DISCORD_TOKEN is required.');
  if (!DISCORD_ID.test(values.guildId)) problems.push('DISCORD_GUILD_ID must be a Discord server ID.');
  if (!Array.isArray(values.adminUserIds) || !values.adminUserIds.length) {
    problems.push('ADMIN_USER_IDS is required.');
  } else if (values.adminUserIds.some((id) => !DISCORD_ID.test(id))) {
    problems.push('ADMIN_USER_IDS must contain Discord user IDs.');
  }
  if (!isHttpsUrl(values.siteUrl)) problems.push('SITE_URL must be an https URL.');
  if (!values.botApiKey || values.botApiKey.length < MIN_BOT_API_KEY_LENGTH) {
    problems.push(`BOT_API_KEY is required and must be at least ${MIN_BOT_API_KEY_LENGTH} characters.`);
  }
  if (!values.dataDir) problems.push('DATA_DIR is required.');
  if (!Number.isInteger(values.backendTimeoutMs) || values.backendTimeoutMs < 100 || values.backendTimeoutMs > 60000) {
    problems.push('BACKEND_TIMEOUT_MS must be between 100 and 60000.');
  }
  if (!Number.isInteger(values.backendMaxRetries) || values.backendMaxRetries < 0 || values.backendMaxRetries > 5) {
    problems.push('BACKEND_MAX_RETRIES must be between 0 and 5.');
  }
  if (!Number.isInteger(values.outboxFlushMs) || values.outboxFlushMs < 1000) {
    problems.push('OUTBOX_FLUSH_MS must be at least 1000.');
  }
  if (!Number.isInteger(values.healthPort) || values.healthPort < 0 || values.healthPort > 65535) {
    problems.push('HEALTH_PORT must be between 0 and 65535.');
  }
  if (!values.healthHost || /\s/.test(values.healthHost)) {
    problems.push('HEALTH_HOST must be a host name or IP address.');
  }
  return problems;
}

/** Throws a short message that names every bad or missing variable. */
export function assertRuntimeConfig() {
  const problems = validateRuntimeConfig(config);
  if (problems.length) {
    throw new Error(`Invalid environment configuration: ${problems.join(' ')} See bot/README.md.`);
  }
}
