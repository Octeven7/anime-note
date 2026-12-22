/**
 * 浏览器会给没填的必填框和文件选择框自动弹出悬停小方框（「请填写此字段」等）。
 * 空的 title 可以关掉它；提交时的校验提示不受影响。
 */
export function silenceNativeTips() {
  document.addEventListener(
    'pointerover',
    ({ target }) => {
      if (target instanceof Element && target.matches('input, textarea, select')) {
        target.setAttribute('title', '');
      }
    },
    { capture: true, passive: true },
  );
}
