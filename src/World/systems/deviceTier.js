const query = new URLSearchParams(window.location.search);

export function isMobileDevice() {
  const forced = query.get('mobile');
  if (forced === '1' || forced === 'true') return true;
  if (forced === '0' || forced === 'false') return false;

  const ua = navigator.userAgent;
  const mobileUa = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  const coarse = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
  const smallScreen = Math.min(window.innerWidth, window.innerHeight) <= 768;
  return mobileUa || (coarse && smallScreen);
}
