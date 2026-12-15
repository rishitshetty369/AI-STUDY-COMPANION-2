/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        navy: {
          50: '#f0f5fa',
          100: '#dce8f5',
          200: '#c0d5ec',
          300: '#94b8de',
          400: '#6194cc',
          500: '#3d74b8',
          600: '#2d5c9d',
          700: '#274a7f',
          800: '#233f6a',
          900: '#1e3457',
          950: '#15203a',
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
