export class BackendError extends Error {
  constructor(code, message, { status = 0, retryable = false, retryAfterMs = null } = {}) {
    super(message);
    this.name = 'BackendError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function classifyStatus(status) {
  if (status === 400 || status === 409 || status === 413 || status === 422) {
    return { code: 'validation_error', retryable: false };
  }
  if (status === 401) return { code: 'authentication_error', retryable: false };
  if (status === 403) return { code: 'forbidden', retryable: false };
  if (status === 404) return { code: 'not_found', retryable: false };
  if (status === 408) return { code: 'timeout', retryable: true };
  if (status === 429) return { code: 'rate_limited', retryable: true };
  if (status >= 500) return { code: 'server_error', retryable: true };
  return { code: 'http_error', retryable: false };
}

/**
 * Talks to the bot-api Edge Function. Retries only transient failures
 * (network, timeout, 408, 429, 5xx). Auth, permission, and validation
 * failures are returned to the caller at once.
 */
export function createBackendClient({
  siteUrl,
  apiKey,
  timeoutMs = 5000,
  maxRetries = 2,
  fetchImpl = globalThis.fetch,
  sleep = defaultSleep,
  logger = null,
  basePath = '/functions/v1/bot-api',
}) {
  const baseUrl = `${String(siteUrl).replace(/\/+$/, '')}${basePath}`;

  async function once(method, path, payload) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: payload !== undefined ? JSON.stringify(payload) : undefined,
        signal: controller.signal,
      });
    } catch {
      if (controller.signal.aborted) {
        throw new BackendError('timeout', 'Backend request timed out.', { retryable: true });
      }
      throw new BackendError('network_error', 'Backend request failed.', { retryable: true });
    } finally {
      clearTimeout(timer);
    }

    const text = await response.text().catch(() => '');
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }

    if (!response.ok) {
      const meta = classifyStatus(response.status);
      let retryAfterMs = null;
      const header = response.headers?.get?.('retry-after');
      if (header) {
        const seconds = Number(header);
        if (Number.isFinite(seconds) && seconds >= 0) retryAfterMs = Math.min(seconds * 1000, 10000);
      }
      throw new BackendError(meta.code, `Backend rejected the request (HTTP ${response.status}).`, {
        status: response.status,
        retryable: meta.retryable,
        retryAfterMs,
      });
    }
    if (json === null || typeof json !== 'object') {
      throw new BackendError('invalid_response', 'Backend returned an invalid response.', {
        status: response.status,
      });
    }
    return json;
  }

  async function request(method, path, payload) {
    let attempt = 0;
    for (;;) {
      try {
        return await once(method, path, payload);
      } catch (error) {
        const failure = error instanceof BackendError
          ? error
          : new BackendError('network_error', 'Backend request failed.', { retryable: true });
        if (!failure.retryable || attempt >= maxRetries) throw failure;
        const delayMs = failure.retryAfterMs ?? Math.min(500 * (2 ** attempt), 5000);
        attempt += 1;
        logger?.warn('backend.retry', {
          code: failure.code,
          status: failure.status,
          attempt,
          delayMs,
        });
        await sleep(delayMs);
      }
    }
  }

  return {
    baseUrl,
    health: () => request('GET', '/health'),
    healthCheck: () => request('POST', '', { action: 'health_check' }),
    logEvents: (events) => request('POST', '', { action: 'log_events', events }),
    resolveCamper: (discordUserId) => request('POST', '', { action: 'resolve_camper', discordUserId }),
    verifyQuizDiscord: (quizId, discordUserId) => request('POST', '', { action: 'quiz_verify_discord', quizId, discordUserId }),
    submitQuizAnswer: (payload) => request('POST', '', { action: 'quiz_submit_answer', ...payload }),
    closeQuizSession: (sessionId) => request('POST', '', { action: 'quiz_close_session', sessionId }),
    markQuizPublished: (sessionId, channelId, messageId) => request('POST', '', { action: 'quiz_mark_published', sessionId, channelId, messageId }),
    openDueQuizSessions: () => request('POST', '', { action: 'quiz_open_due' }),
    listOverdueQuizSessions: () => request('POST', '', { action: 'quiz_list_overdue' }),
    listUnpublishedQuizSessions: () => request('POST', '', { action: 'quiz_list_unpublished' }),
    recoverQuizSessions: () => request('POST', '', { action: 'quiz_recover' }),
  };
}
