import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Your exact Hackathon credentials
const CCTV_EMAIL = "raj.vignesh2000@gmail.com"; 
const CCTV_PASSWORD = "5EYC-L635-6GSC";       

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
  ],
  server: {
    // 🛑 THIS IS THE FIX: Tells Vite to ignore the Python CSV updates
    watch: {
      ignored: ['**/*.csv', '**/*.db', '**/edge_buffer.db']
    },
    // -------------------------------------------------------------
    proxy: {
      '/cctv-proxy': {
        target: 'https://cctv.corp8.cloud',
        changeOrigin: true,
        secure: false, 
        rewrite: (path) => path.replace(/^\/cctv-proxy/, ''),
        configure: (proxy, _options) => {
          proxy.on('proxyReq', (proxyReq, req, _res) => {
            // Injects your Auth token directly into the browser's request
            const auth = Buffer.from(`${CCTV_EMAIL}:${CCTV_PASSWORD}`).toString('base64');
            proxyReq.setHeader('Authorization', `Basic ${auth}`);
          });
        },
      },
    },
  },
})