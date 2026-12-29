export class UpstreamError extends Error {
  status = 502;
  constructor(message, upstreamStatus = null, { retryAt = 0, subjectUnavailable = false } = {}) {
    super(message);
    this.upstreamStatus = upstreamStatus;
    this.retryAt = retryAt;
    this.subjectUnavailable = subjectUnavailable;
  }
}
export class BangumiClient {
  constructor({
    baseUrl = 'https://api.bgm.tv',
    fetchImpl = fetch,
    userAgent = process.env.BANGUMI_USER_AGENT || 'DangoNote (personal-development)',
    token = process.env.BANGUMI_TOKEN,
    intervalMs = 1100,
    pipeline = false,
    retryCatalogReads = false,
    onReadRetry = () => {},
  } = {}) {
    this.baseUrl = baseUrl;
    this.fetch = fetchImpl;
    this.ua = userAgent;
    this.token = token;
    this.intervalMs = intervalMs;
    this.pipeline = pipeline;
    this.retryCatalogReads = retryCatalogReads;
    this.onReadRetry = onReadRetry;
    this.queue = Promise.resolve();
    this.last = -Infinity;
  }
  request(
    path,
    { method = 'GET', body, signal, anonymous = false, retried = false, timeoutMs = 15000 } = {},
  ) {
    const slot = this.queue.then(async () => {
      signal?.throwIfAborted();
      let delay = this.last + this.intervalMs - performance.now();
      while (delay > 0) {
        await new Promise((r) => setTimeout(r, Math.ceil(delay)));
        delay = this.last + this.intervalMs - performance.now();
      }
      signal?.throwIfAborted();
      this.last = performance.now();
    });
    const work = slot.then(async () => {
      try {
        const headers = { 'User-Agent': this.ua, Accept: 'application/json' };
        if (this.token && !anonymous) headers.Authorization = `Bearer ${this.token}`;
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const subjectRead = method === 'GET' && /^\/v0\/subjects\/[1-9]\d*$/.test(path);
        const response = await this.fetch(`${this.baseUrl}${path}`, {
          method,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          headers,
          signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
            : AbortSignal.timeout(timeoutMs),
          redirect: subjectRead ? 'manual' : 'error',
        });
        if (!response.ok) {
          // Don't follow a merge or silently change the identity of a local work.
          if (subjectRead && [301, 302, 307, 308].includes(response.status)) {
            const location = response.headers.get('location');
            const target = location && URL.canParse(location, this.baseUrl)
              ? new URL(location, this.baseUrl)
              : null;
            if (target && target.origin === new URL(this.baseUrl).origin &&
                !target.username && !target.password && !target.search && !target.hash &&
                /^\/v0\/subjects\/[1-9]\d*$/.test(target.pathname) && target.pathname !== path) {
              throw new UpstreamError('Bangumi 条目已重定向', response.status, {
                subjectUnavailable: true,
              });
            }
          }
          const retry = response.headers.get('retry-after');
          const retryAt =
            retry && /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry);
          throw new UpstreamError(`Bangumi 请求失败（${response.status}）`, response.status, {
            retryAt: Number.isFinite(retryAt) ? retryAt : 0,
          });
        }
        return await response.json();
      } catch (e) {
        signal?.throwIfAborted();
        if (e instanceof UpstreamError) throw e;
        const reason =
          e?.name === 'TimeoutError'
            ? '超时'
            : e instanceof SyntaxError
              ? '响应格式异常'
              : [
                    'ECONNRESET',
                    'ETIMEDOUT',
                    'ENETUNREACH',
                    'EAI_AGAIN',
                    'ENOTFOUND',
                    'UND_ERR_SOCKET',
                    'UND_ERR_CONNECT_TIMEOUT',
                    'ECONNREFUSED',
                  ].includes(e?.cause?.code)
                ? e.cause.code
                : '网络异常';
        if (this.retryCatalogReads && !retried && method === 'GET' && !(e instanceof SyntaxError)) {
          this.onReadRetry(reason);
          await new Promise((resolve) => setTimeout(resolve, 750 + Math.random() * 500));
          signal?.throwIfAborted();
          return this.request(path, { method, signal, anonymous, retried: true });
        }
        const failure = new UpstreamError(
          this.retryCatalogReads
            ? '无法连接 Bangumi（' + reason + '）'
            : '无法连接 Bangumi，请稍后重试',
        );
        // Keep transport diagnostics separate from the response text and URL.
        failure.readFailure =
          e?.name === 'TimeoutError' ||
          ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'].includes(e?.cause?.code)
            ? 'timeout'
            : e instanceof SyntaxError
              ? 'invalid'
              : 'network';
        throw failure;
      }
    });
    this.queue = (this.pipeline || this.retryCatalogReads ? slot : work).catch(() => {});
    return work;
  }
  async broadcastData() {
    // Public bangumi-data feed. Never forward a Bangumi access token or user information.
    const response = await this.fetch(
      'https://cdn.jsdelivr.net/npm/bangumi-data@latest/dist/data.json',
      { redirect: 'error', signal: AbortSignal.timeout(12000) },
    );
    if (!response.ok) throw new Error('排程源不可用');
    const parts = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 24 * 1024 * 1024) throw new Error('排程数据过大');
      parts.push(chunk);
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8')).items;
  }
  calendar() {
    return this.request('/calendar');
  }
  publicAnimeCollections(username, offset, signal, attempt = 0) {
    return this.request(
      `/v0/users/${encodeURIComponent(username)}/collections?subject_type=2&limit=50&offset=${offset}`,
      // A slow page may consistently miss the normal 15s limit. The shared
      // preview deadline still bounds the last, longer attempt.
      { anonymous: true, signal, timeoutMs: attempt === 2 ? 25000 : 15000 },
    );
  }
  searchTag(tag, offset = 0) {
    return this.request(`/v0/search/subjects?limit=100&offset=${offset}`, {
      method: 'POST',
      body: { keyword: '', sort: 'rank', filter: { type: [2], nsfw: false, tag: [tag] } },
    });
  }
  async subjectBundle(id, signal, { strict = false } = {}) {
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid Bangumi ID');
    const subject = await this.request(`/v0/subjects/${id}`, { signal });
    if (subject.id !== id) throw new UpstreamError('Bangumi 返回了不匹配的条目 ID');
    if (subject.type !== 2)
      throw new UpstreamError('只支持动画条目', 422, { subjectUnavailable: true });
    if (subject.nsfw)
      throw new UpstreamError('当前版本不导入 R18 详情', 403, { subjectUnavailable: true });
    const episodes = [];
    let offset = 0;
    while (true) {
      const result = await this.request(
        `/v0/episodes?subject_id=${id}&limit=100&offset=${offset}`,
        {
          signal,
        },
      );
      if (
        !Array.isArray(result.data) ||
        (strict &&
          (!Number.isSafeInteger(result.total) ||
            result.total < offset + result.data.length ||
            (!result.data.length && offset < result.total)))
      )
        throw new UpstreamError('Bangumi 章节格式不符合预期');
      episodes.push(...result.data);
      offset += result.data.length;
      if (!result.data.length || offset >= result.total) break;
      if (offset > 10000) throw new UpstreamError('章节数量超出导入上限');
    }
    const characters = await this.request(`/v0/subjects/${id}/characters`, { signal });
    const persons = await this.request(`/v0/subjects/${id}/persons`, { signal });
    if (!Array.isArray(characters) || !Array.isArray(persons))
      throw new UpstreamError('Bangumi 关联资料格式不符合预期');
    if (strict) {
      const validId = (item) => Number.isSafeInteger(item?.id) && item.id > 0;
      if (new Set(episodes.map((episode) => episode?.id)).size !== episodes.length)
        throw new UpstreamError('Bangumi 章节分页返回重复记录');
      if (
        characters.some(
          (item) => !validId(item) || !Array.isArray(item.actors) || !item.actors.every(validId),
        ) ||
        !persons.every(validId)
      )
        throw new UpstreamError('Bangumi 关联资料格式不符合预期');
    }
    return { subject, episodes, characters, persons };
  }
}
