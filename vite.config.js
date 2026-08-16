import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
    plugins: [react()],
    optimizeDeps: {
        entries: ['index.html'],
        exclude: ['onnxruntime-web', 'onnxruntime-web/wasm'],
    },
    test: {
        environment: 'jsdom',
        setupFiles: './src/test/setup.ts',
    },
});
