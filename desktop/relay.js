if (window !== top || location.origin !== 'https://dangonote.com') return;
const waiting = new Map();
const chrome = {
  runtime: {
    sendMessage(message) {
      return new Promise((resolve) => {
        const token = crypto.randomUUID();
        waiting.set(token, resolve);
        window.chrome.webview.postMessage({ token, message });
        setTimeout(() => {
          if (waiting.delete(token)) resolve({ error: '陪看响应超时，请重试' });
        }, 15000);
      });
    },
  },
};
window.chrome.webview.addEventListener('message', ({ data }) => {
  waiting.get(data.token)?.(data.result);
  waiting.delete(data.token);
});
