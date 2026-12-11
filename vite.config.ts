import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [preact()],
  server: {
    // `npm run dev` talks to the deployed explain API through the same path the site uses.
    proxy: process.env.API_ORIGIN ? { '/api': { target: process.env.API_ORIGIN, changeOrigin: true } } : undefined,
  },
});
