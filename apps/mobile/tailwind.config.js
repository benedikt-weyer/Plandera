const color = (name) => `rgb(var(--${name}) / <alpha-value>)`;
const names = [
  'page', 'surface', 'sunk', 'ink', 'ink-soft', 'line', 'line-strong', 'action', 'on-action',
  'done', 'done-text', 'done-wash', 'alert', 'alert-wash', 'caution', 'caution-wash',
];

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./app/**/*.{ts,tsx}', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  presets: [require('nativewind/preset')],
  theme: {
    extend: {
      colors: Object.fromEntries(names.map((name) => [name, color(name)])),
      // Android picks a font's weight by its name, so each weight is a family.
      fontFamily: {
        sans: ['Rubik_400Regular'],
        medium: ['Rubik_500Medium'],
        bold: ['Rubik_600SemiBold'],
      },
      borderRadius: { block: '8px', sheet: '18px' },
    },
  },
  // `font-bold` picks the font file; a weight on top makes Android use its own font.
  corePlugins: { fontWeight: false },
  plugins: [],
};
