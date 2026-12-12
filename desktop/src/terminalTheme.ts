import type { ITheme } from '@xterm/xterm';

export const TERMINAL_FONT_FAMILY = '"Cascadia Mono", "JetBrains Mono", Consolas, monospace';

/** Monochrome xterm palette shared by attach and read-only output views. */
export const TERMINAL_THEME: ITheme = {
  background: '#080808',
  foreground: '#eeeeee',
  cursor: '#ffffff',
  selectionBackground: '#55555588',
  black: '#1a1a1a',
  red: '#d0d0d0',
  green: '#b8b8b8',
  yellow: '#c8c8c8',
  blue: '#a8a8a8',
  magenta: '#b0b0b0',
  cyan: '#c0c0c0',
  white: '#f5f5f5',
};
