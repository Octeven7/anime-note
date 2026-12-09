if (
  ['https://dangonote.com', 'http://localhost:5173', 'http://127.0.0.1:5173'].includes(
    location.origin,
  )
) {
  document.documentElement.dataset.dangoCompanion = 'installed';
  window.addEventListener('message', async (e) => {
    const m = e.data;
    if (e.origin !== location.origin || e.source !== window || m?.channel !== 'dango-request')
      return;
    if (m.type === 'prepare') {
      const reply = await chrome.runtime.sendMessage({ type: 'prepare', binding: m.binding });
      window.postMessage({ channel: 'dango-response', type: 'prepare', ...reply }, location.origin);
      return;
    }
    if (['noteSaved', 'noteMissing'].includes(m.type)) {
      await chrome.runtime.sendMessage({ type: m.type, noteId: m.noteId, account: m.account });
      return;
    }
    if (!['read', 'ack'].includes(m.type)) return;
    const route = location.hash;
    if (
      route !== '#/companion?' + m.id &&
      !(
        /^#\/subject\/subject_[a-f0-9-]+\?watchBatch=/.test(route) &&
        new URLSearchParams(route.split('?')[1]).get('watchBatch') === m.id
      )
    )
      return;
    const reply = await chrome.runtime.sendMessage({
      type: m.type,
      id: m.id,
      noteId: m.noteId,
      subjectId: m.subjectId,
      account: m.account,
    });
    window.postMessage(
      { channel: 'dango-response', type: m.type, id: m.id, ...reply },
      location.origin,
    );
  });
}
