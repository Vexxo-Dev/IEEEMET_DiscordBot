const BEARER_PATTERN = /(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi;
const BOT_PATTERN = /(Bot\s+)[A-Za-z0-9._~+/=-]+/gi;

export function redactString(value, secrets = []) {
  let text = String(value);
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) {
      text = text.split(secret).join('[redacted]');
    }
  }
  return text.replace(BEARER_PATTERN, '$1[redacted]').replace(BOT_PATTERN, '$1[redacted]');
}

function redactValue(value, secrets, depth = 0) {
  if (depth > 4) return '[truncated]';
  if (typeof value === 'string') return redactString(value, secrets);
  if (value === null || value === undefined) return value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    const result = { name: value.name, message: redactString(value.message, secrets) };
    if (value.code !== undefined) result.code = redactString(String(value.code), secrets);
    if (Number.isInteger(value.status)) result.status = value.status;
    return result;
  }
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => redactValue(item, secrets, depth + 1));
  if (typeof value === 'object') {
    const output = {};
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined) output[redactString(key, secrets)] = redactValue(item, secrets, depth + 1);
    }
    return output;
  }
  return redactString(String(value), secrets);
}

/** Writes one JSON log line per event. Registered secrets never reach output. */
export function createLogger({ secrets = [], stdout = console, now = () => new Date() } = {}) {
  const write = (level, event, fields = {}) => {
    const entry = {
      ...redactValue(fields, secrets),
      time: now().toISOString(),
      level,
      event: redactString(event, secrets),
    };
    const line = JSON.stringify(entry);
    if (level === 'error') stdout.error(line);
    else if (level === 'warn') stdout.warn(line);
    else stdout.log(line);
  };
  return {
    info: (event, fields = {}) => write('info', event, fields),
    warn: (event, fields = {}) => write('warn', event, fields),
    error: (event, fields = {}) => write('error', event, fields),
  };
}
