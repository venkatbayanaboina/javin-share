import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  // Separate files instead of data: URLs, so that the content security policy can stay strict.
  build: { target: 'es2022', assetsInlineLimit: 0 },
});
