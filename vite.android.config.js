/**
 * Builds what the Android app ships inside it: the web screens (no service
 * worker; they are already on the phone) and the engine as one plain script.
 */
import { defineConfig, build } from 'vite';
import { fileURLToPath } from 'node:url';

const assets = fileURLToPath(new URL('./android/app/src/main/assets', import.meta.url));

export default defineConfig({
  base: './',
  root: 'src',
  publicDir: '../public',
  // No cloud project is built in: sync on the phone is native
  envFile: false,
  build: { outDir: `${assets}/web`, emptyOutDir: true, target: 'es2022' },
  plugins: [{
    name: 'engine-for-quickjs',
    async closeBundle() {
      await build({
        configFile: false,
        logLevel: 'warn',
        publicDir: false,
        build: {
          outDir: assets,
          emptyOutDir: false,
          minify: false,
          lib: { entry: fileURLToPath(new URL('./src/android/engine-entry.js', import.meta.url)), formats: ['iife'], name: 'engine', fileName: () => 'engine.js' }
        }
      });
    }
  }]
});
