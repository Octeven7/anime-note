(async () => {
  let saved = false;
  // No outgoing grant requests or default browser launches in the smoke build.
  device = async (action, payload) => {
    const account = 'local';
    if (action === 'upload')
      return { account, noteId: 'note_abc', subjectId: payload.batch.subjectId };
    if (action === 'status')
      return { account, items: payload.items.map((item) => ({ ...item, saved })) };
    return { account, connected: true, name: '测试' };
  };
  desktopChrome.tabs.create = async () => {};
  const log = (value) => sendNative({ type: 'test', value });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function dimensions(row, label) {
    const image = new Image();
    image.src = row.image;
    await image.decode();
    const size = [image.naturalWidth, image.naturalHeight];
    log(label + ' ' + size.join('x'));
    if (row.image.length > 512000) throw Error('oversize JPEG');
    return size;
  }
  async function until(fn, label) {
    for (let n = 0; n < 80; n++) {
      if (await fn()) {
        log('PASS ' + label);
        return;
      }
      await sleep(100);
    }
    throw Error('timeout ' + label);
  }
  try {
    log('start');
    native.addEventListener('message', ({ data: m }) => {
      if (['catalog', 'site', 'error'].includes(m.type))
        log([m.type, m.status, m.error, m.url].join(' '));
    });
    await until(() => data?.page?.detected, 'player');
    await sleep(400);
    for (let i = 0; i < 2; i++) {
      setMini(true);
      await until(() => innerWidth < 600 && innerHeight < 240, 'mini ' + i);
      setMini(false);
      await until(() => innerWidth > 600 && innerHeight > 300, 'full ' + i);
    }
    log('keys ' + data.shortcut + ' ep ' + data.page.parsed.episode);
    const search = S.searchSubjects(data.page.parsed.title)
      .then(async (items) => {
        log('catalog ' + items.length);
        if (items.length) log('episodes ' + (await S.episodes(items[0].id)).length);
      })
      .catch((e) => log('catalog ' + e.message));
    const start = performance.now();
    sendNative({ type: 'testKey' });
    await until(() => recordRow()?.row, 'capture');
    const { batch, row } = recordRow();
    const normal = await dimensions(row, '720p');
    await document.querySelector('.big').decode();
    log('first frame decoded ms ' + Math.round(performance.now() - start));
    openPop('settings');
    document.querySelector('[data-key="quality-1080"]').click();
    if (pref.get('captureQuality') !== 1080) throw Error('quality preference');
    closePop();
    log('seconds ' + row.seconds + ' jpeg ' + row.image.length);
    await sleep(250);
    const field = document.querySelector('[data-key="text"]');
    field.value = 'test';
    field.dispatchEvent(new Event('input'));
    document.querySelector('.editor .primary').click();
    await until(() => !ui.busy && currentBatch().rows[0].text === 'test', 'explicit save');
    await sleep(200);
    if (draftDirty() || document.querySelector('[data-key="text"]').value !== 'test')
      throw Error('stale editor after save');
    await S.setFocus(true);
    sendNative({ type: 'testKey' });
    await until(
      () => currentBatch()?.rows.length === 2 && currentBatch().rows[0].text === 'test',
      'focus capture preserves draft',
    );
    const extra = currentBatch().rows[1];
    const hd = await dimensions(extra, '1080p');
    if (
      Math.max(...normal) > 1280 ||
      Math.min(...normal) > 720 ||
      Math.max(...hd) > 1920 ||
      Math.min(...hd) > 1080 ||
      hd[0] < normal[0] ||
      hd[1] < normal[1]
    )
      throw Error('unexpected dimensions');
    await S.removeRow(batch.id, extra.id);
    await until(
      () => currentBatch()?.rows.length === 1 && currentBatch().rows[0].id === row.id,
      'remove only selected frame',
    );
    await S.setFocus(false);
    setMini(true);
    await until(() => innerWidth < 600, 'mini before capture');
    sendNative({ type: 'testKey' });
    await until(
      () => innerHeight > 100 && !!document.querySelector('[data-key="strip"]'),
      'mini editor',
    );
    const strip = document.querySelector('[data-key="strip"]');
    strip.value = 'mini test';
    strip.dispatchEvent(new Event('input'));
    strip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await until(
      () => innerHeight < 100 && currentBatch()?.rows[1]?.text === 'mini test',
      'mini save',
    );
    setMini(false);
    await until(() => innerWidth > 600, 'return from mini editor');
    await S.removeRow(batch.id, currentBatch().rows[1].id);
    closeRecord();
    await S.setChosen({ subjectId: 'subject_abc', episodeId: 'bgm-episode-9', label: 'test' });
    await syncBatch(batch.id);
    await until(() => data.batches[0]?.receipt, 'ack draft');
    await sleep(500);
    if (!data.batches.length) throw Error('wrong account cleanup');
    log('PASS draft retained');
    saved = true;
    await reconcile();
    await until(() => !data.batches.length, 'saved cleanup');
    await search;
    log('done');
  } catch (e) {
    log('FAIL ' + e.message + ' ' + e.stack);
  }
  await sleep(400);
  sendNative({ type: 'exit' });
})();
