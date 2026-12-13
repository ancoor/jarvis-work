import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Tauri serves the dev server; keep the port fixed and strict.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  // Cargo locks files under src-tauri/target while building; watching them crashes Vite on Windows (EBUSY).
  server: { port: 5173, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  build: { outDir: 'dist', target: 'es2022', sourcemap: true },
});
