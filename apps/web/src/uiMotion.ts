/**
 * 全局关闭动效：React 条件渲染会在关闭弹层时立刻把节点从 DOM 移除，
 * 这里监听移除事件，把被移除的弹层克隆一份挂在 body 上播放退出动画，结束后清理。
 * 这样所有弹框 / 抽屉 / 右键菜单无需逐个改造即可获得丝滑的关闭动画。
 */

const TARGET_SELECTOR = '.overlay, .drawer, .drawer-overlay, .ctx-menu';
const MAX_GHOSTS = 6;

function copyFormState(src: HTMLElement, clone: HTMLElement) {
  const from = src.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select');
  const to = clone.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select');
  to.forEach((dst, i) => {
    const s = from[i];
    if (!s) return;
    try {
      if (dst instanceof HTMLInputElement && s instanceof HTMLInputElement) {
        dst.value = s.value;
        if (s.type === 'checkbox' || s.type === 'radio') dst.checked = s.checked;
      } else if (dst instanceof HTMLTextAreaElement && s instanceof HTMLTextAreaElement) {
        dst.value = s.value;
      } else if (dst instanceof HTMLSelectElement && s instanceof HTMLSelectElement) {
        dst.value = s.value;
      }
    } catch { /* ignore */ }
  });
}

function spawnGhost(el: HTMLElement) {
  const existing = document.querySelectorAll('.motion-ghost');
  if (existing.length >= MAX_GHOSTS) existing[0]?.remove();
  let clone: HTMLElement;
  try {
    clone = el.cloneNode(true) as HTMLElement;
  } catch {
    return;
  }
  copyFormState(el, clone);
  clone.classList.add('motion-ghost');
  clone.setAttribute('aria-hidden', 'true');
  clone.removeAttribute('id');
  clone.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
  document.body.appendChild(clone);
  const done = () => {
    if (clone.isConnected) clone.remove();
  };
  clone.addEventListener('animationend', (e) => {
    if (e.target === clone) done();
  }, { once: true });
  window.setTimeout(done, 280);
}

export function installCloseGhosts() {
  if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.removedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        const targets: HTMLElement[] = [];
        if (node.matches(TARGET_SELECTOR)) {
          targets.push(node);
        } else {
          node.querySelectorAll(TARGET_SELECTOR).forEach((n) => targets.push(n as HTMLElement));
        }
        // 只保留最外层目标，避免嵌套弹层重复克隆
        const top = targets.filter((el) => !targets.some((other) => other !== el && other.contains(el)));
        for (const el of top) {
          if (el.classList.contains('motion-ghost')) continue;
          if (!el.isConnected) spawnGhost(el);
        }
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
}
