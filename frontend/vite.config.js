import { defineConfig } from 'vite';

// Vite delega al backend FastAPI para /api/*.
// Así el frontend puede hacer fetch('/api/planets') sin tocar CORS.
export default defineConfig({
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: true,
  },
  worker: {
    format: 'es',
  },
});
