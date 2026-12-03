import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset URLs also work when the repository is hosted at /<repo>/ on GitHub Pages.
  base: './',
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
    target: 'es2022',
  },
});
