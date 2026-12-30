/**
 * Keep the screen on until the returned function is called. Phones that go to sleep slow down or
 * drop the connection. Browsers without this feature, or in power saving mode, simply do not do it.
 */
export function keepAwake(): () => void {
  let lock: WakeLockSentinel | null = null;
  let wanted = true;

  const request = async () => {
    if (!wanted || document.visibilityState !== 'visible' || (lock && !lock.released)) return;
    const granted = await navigator.wakeLock?.request('screen').catch(() => null);
    if (!granted) return;
    if (wanted && (!lock || lock.released)) lock = granted;
    else void granted.release();
  };
  // The browser takes the lock away when the page goes to the background.
  const onVisible = () => void request();

  document.addEventListener('visibilitychange', onVisible);
  void request();
  return () => {
    wanted = false;
    document.removeEventListener('visibilitychange', onVisible);
    void lock?.release();
  };
}
