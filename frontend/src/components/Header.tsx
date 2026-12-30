import { Moon, Sun } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

function ThemeButton() {
  const root = document.documentElement;
  const [dark, setDark] = useState(root.dataset.theme === 'dark');

  function toggle() {
    const theme = dark ? 'light' : 'dark';
    root.dataset.theme = theme;
    localStorage.setItem('theme', theme);
    setDark(!dark);
  }

  const label = dark ? 'Use light colours' : 'Use dark colours';
  return (
    <button className="btn btn-icon" onClick={toggle} aria-label={label} title={label}>
      {dark ? <Sun size={20} /> : <Moon size={20} />}
    </button>
  );
}

export function Header({ children }: { children?: ReactNode }) {
  return (
    <header className="top">
      <div className="brand">
        <img src="/icon.svg" alt="" />
        <span className="clip">JAVIN FileShare</span>
      </div>
      {children}
      <ThemeButton />
    </header>
  );
}
