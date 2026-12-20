import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: true,
    port: 5173,
    // Allows the temporary HTTPS phone-access tunnel while keeping other
    // unknown Host headers blocked.
    allowedHosts: ['.trycloudflare.com'],
    proxy: {
      '/socket.io': {
        target: 'http://localhost:3001',
        ws: true
      }
    }
  },
  optimizeDeps: {
    exclude: ['@dimforge/rapier3d-compat']
  }
});
