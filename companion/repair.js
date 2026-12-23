// Both clients provide h(), parseClock(), toast() and the same local data adapter.
// Keep the form outside the rerendered queue so a storage event cannot erase input.
function repairTimes(batch) {
  const entries = batch.rows.flatMap((row, i) => {
    if (!S.invalidTime(row)) return [];
    const label = '第 ' + (i + 1) + ' 帧';
    const input = h('input', {
      class: 'time-input',
      'aria-label': label + ' 的时间',
      placeholder: '12:34',
      autocomplete: 'off',
      maxlength: 12,
    });
    const field = h(
      'label',
      { style: 'display:flex;gap:8px;align-items:center;margin:10px 0' },
      row.image
        ? h('img', { src: row.image, width: 54, height: 32, alt: '', style: 'object-fit:contain' })
        : null,
      h(
        'span',
        { style: 'flex:1;min-width:0;overflow-wrap:anywhere' },
        label,
        h('br'),
        row.seconds == null ? '时间缺失' : row.seconds + ' 秒',
      ),
      input,
    );
    return [{ row, input, field }];
  });
  const error = h('p', { role: 'alert' });
  const cancel = h(
    'button',
    { type: 'button', class: 'btn', onclick: () => dialog.close() },
    '取消',
  );
  const save = h('button', { type: 'submit', class: 'btn btn-yellow primary' }, '保存时间');
  const dialog = h(
    'dialog',
    {
      class: 'batch-limit repair-times',
      'aria-label': '修正时间',
      onclose: () => dialog.remove(),
      oncancel: (e) => {
        if (save.disabled) e.preventDefault();
      },
      onkeydown: (e) => e.stopPropagation(),
    },
    h(
      'form',
      { onsubmit: submit },
      h('h2', null, '修正时间'),
      h('p', null, '请输入秒数或时分秒，最长 99:59:59。保存后请再同步。'),
      entries.map((e) => e.field),
      error,
      h('div', { style: 'display:flex;justify-content:flex-end;gap:8px' }, cancel, save),
    ),
  );
  document.body.append(dialog);
  dialog.showModal();

  async function submit(event) {
    event.preventDefault();
    if (save.disabled) return;
    const changes = [];
    for (const { row, input } of entries) {
      const seconds = parseClock(input.value);
      input.setAttribute('aria-invalid', String(seconds == null));
      if (seconds == null) {
        error.textContent = '时间无效，请输入 0 到 359999 秒或时分秒。';
        input.focus();
        return;
      }
      changes.push({ mark: row.id, previous: row.seconds, seconds });
    }
    save.disabled = cancel.disabled = true;
    for (const { input } of entries) input.readOnly = true;
    try {
      await S.repairTimes(batch.id, changes);
      dialog.close();
      toast('时间已保存，请重新同步');
    } catch (e) {
      save.disabled = cancel.disabled = false;
      for (const { input } of entries) input.readOnly = false;
      error.textContent = e.message || '未能保存时间，请重试';
    }
  }
}
