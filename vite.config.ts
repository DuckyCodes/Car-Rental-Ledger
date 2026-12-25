import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
const apiTarget = process.env.RENTAL_LEDGER_API_PROXY || process.env.RENTAL_LEDGER_API_URL || 'http://127.0.0.1:8787';
export default defineConfig({ plugins: [react()], server: { host: '127.0.0.1', port: Number(process.env.VITE_PORT || 5173), strictPort: true, proxy: { '/api': apiTarget } } });
