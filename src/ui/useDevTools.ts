import { useState } from 'react';

const STORAGE_KEY = 'dr3:v3:dev-tools';

/** Testing aids stay hidden unless asked for in the menu or with `?dev` in the address. */
export function useDevTools() {
  const [enabled, setEnabled] = useState(
    () =>
      new URLSearchParams(window.location.search).has('dev') ||
      localStorage.getItem(STORAGE_KEY) === 'on',
  );
  const toggle = () => {
    setEnabled(!enabled);
    localStorage.setItem(STORAGE_KEY, enabled ? 'off' : 'on');
  };
  return { enabled, toggle };
}
