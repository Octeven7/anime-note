export default {
  darkMode: ['selector', '[data-theme="dark"]'],
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: 'rgb(var(--canvas) / <alpha-value>)',
        surface: 'rgb(var(--surface) / <alpha-value>)',
        ink: 'rgb(var(--ink) / <alpha-value>)',
        muted: 'rgb(var(--muted) / <alpha-value>)',
        line: 'rgb(var(--line) / <alpha-value>)',
        brand: 'rgb(var(--brand) / <alpha-value>)',
        outline: 'rgb(var(--outline) / <alpha-value>)',
      },
      fontFamily: {
        editorial: ['var(--font-editorial)'],
        display: ['var(--font-display)'],
        sans: ['var(--font-sans)'],
        mono: ['var(--font-mono)'],
      },
      fontSize: { body: ['15px', { lineHeight: '1.75' }] },
      borderRadius: { sm: '6px', md: '10px', lg: '14px', xl: '20px' },
    },
  },
  plugins: [],
};
