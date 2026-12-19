(async () => {
  const log = (value) => sendNative({ type: 'test', value });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
    sendNative({ type: 'testKey' });
    await until(() => recordRow()?.row, 'capture');
    const { batch, row } = recordRow();
    log('seconds ' + row.seconds + ' jpeg ' + row.image.length);
    await sleep(250);
    const field = document.querySelector('[data-key="text"]');
    field.value = 'test';
    field.dispatchEvent(new Event('input'));
    await S.setFocus(true);
    sendNative({ type: 'testKey' });
    await until(
      () => currentBatch()?.rows.length === 2 && currentBatch().rows[0].text === 'test',
      'focus capture preserves draft',
    );
    const extra = currentBatch().rows[1];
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
    await S.finish(batch.id);
    await until(() => data.batches[0]?.receipt, 'ack draft');
    await sleep(500);
    if (!data.batches.length) throw Error('wrong account cleanup');
    log('PASS account isolation');
    await until(() => !data.batches.length, 'saved cleanup');
    await search;
    log('done');
  } catch (e) {
    log('FAIL ' + e.message + ' ' + e.stack);
  }
  await sleep(400);
  sendNative({ type: 'exit' });
})();
