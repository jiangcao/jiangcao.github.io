// Touch screens: the iPad is detected and gets the touch layout (html.touch-ui: bigger targets, no hover-only hints, gestures);
// View ▸ Touch layout switches it on or off on any device. Also registers the offline copy of the app (sw.js), so the web
// app added to the home screen opens without a network.
const KEY = 'mb-touch';

/** iPadOS 13+ says it is a Mac: a Mac with a touch screen is an iPad. */
export function isIPad() {
  const ua = navigator.userAgent || '';
  return /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

export function isStandalone() {
  return window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
}

/** 'on', 'off' or 'auto' (the iPad, or another tablet whose main pointer is a finger). */
export function touchSetting() {
  return localStorage.getItem(KEY) || 'auto';
}

export function touchWanted(setting = touchSetting()) {
  if (setting === 'on') return true;
  if (setting === 'off') return false;
  return isIPad() || (navigator.maxTouchPoints > 1 && window.matchMedia?.('(pointer: coarse)').matches);
}

export const isTouchUI = () => document.documentElement.classList.contains('touch-ui');

export function applyTouch(setting = touchSetting()) {
  const root = document.documentElement;
  root.classList.toggle('touch-ui', touchWanted(setting));
  root.classList.toggle('ipad', isIPad());
  root.classList.toggle('standalone', !!isStandalone());
  window.dispatchEvent(new Event('touchui'));
}

export function setTouch(setting) {
  if (setting === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, setting);
  applyTouch(setting);
}

// Safari zooms the whole page on a pinch outside the canvases (which take their own gestures): not in the touch layout.
document.addEventListener('gesturestart', (e) => { if (isTouchUI()) e.preventDefault(); });

applyTouch();

if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
