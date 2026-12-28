import { colorScheme, useColorScheme } from 'nativewind';
import { create } from 'zustand';

/** The style guide's colours, for what takes a colour instead of a class; the classes are in global.css. */
const COLORS = {
  light: {
    page: '#eef2f5', surface: '#ffffff', sunk: '#e3e9ed', ink: '#26313a', inkSoft: '#55636e',
    line: '#d5dce2', lineStrong: '#74828d', action: '#3d4952', onAction: '#ffffff', done: '#009be5', alert: '#b3321c',
  },
  dark: {
    page: '#161d23', surface: '#1f2830', sunk: '#10161b', ink: '#eef2f5', inkSoft: '#a9b6c0',
    line: '#34414b', lineStrong: '#7c8b97', action: '#eef2f5', onAction: '#1f2830', done: '#009be5', alert: '#ff9b85',
  },
} as const;

export const THEME_CHOICES = ['system', 'light', 'dark'] as const;
export type ThemeChoice = (typeof THEME_CHOICES)[number];

const STORAGE_KEY = 'theme';

export const useThemeChoice = create<{ choice: ThemeChoice }>(() => {
  const stored = localStorage.getItem(STORAGE_KEY) as ThemeChoice | null;
  const choice = stored && THEME_CHOICES.includes(stored) ? stored : 'system';
  colorScheme.set(choice);
  return { choice };
});

export function changeTheme(choice: ThemeChoice): void {
  colorScheme.set(choice);
  localStorage.setItem(STORAGE_KEY, choice);
  useThemeChoice.setState({ choice });
}

export function useColors() {
  const { colorScheme: scheme } = useColorScheme();
  const isDark = scheme === 'dark';
  return { ...COLORS[isDark ? 'dark' : 'light'], isDark };
}
