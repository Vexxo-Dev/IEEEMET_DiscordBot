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

const defaultTemplate = fileURLToPath(new URL('../template.json', import.meta.url));

export const config = {
  token: String(process.env.DISCORD_TOKEN ?? '').trim(),
  guildId: String(process.env.DISCORD_GUILD_ID ?? '').trim(),
  adminUserIds: readList(process.env.ADMIN_USER_IDS),
  templatePath: process.env.TEMPLATE_PATH ? String(process.env.TEMPLATE_PATH) : defaultTemplate,
  dryRun: readFlag(process.env.BOT_DRY_RUN, false),
  createDelayMs: readInt(process.env.CREATE_DELAY_MS, 400),
  planTtlMs: readInt(process.env.PLAN_TTL_MS, 15 * 60 * 1000),
  // Used from Phase 3 on. Phase 2 never calls the site.
  siteUrl: String(process.env.SITE_URL ?? '').trim(),
  botApiKey: String(process.env.BOT_API_KEY ?? '').trim(),
  dataDir: String(process.env.DATA_DIR ?? './data').trim(),
};

/** Throws a short message that names every missing variable. */
export function assertRuntimeConfig() {
  const missing = [];
  if (!config.token) missing.push('DISCORD_TOKEN');
  if (!config.guildId) missing.push('DISCORD_GUILD_ID');
  if (!config.adminUserIds.length) missing.push('ADMIN_USER_IDS');
  if (missing.length) {
    throw new Error(`Missing environment variables: ${missing.join(', ')}. See bot/README.md.`);
  }
}
