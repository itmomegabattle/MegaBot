import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(({ mode }) => {
  const javaPort = process.env.MEGABOT_JAVA_API_PORT ?? '8080';
  if (mode === 'java' && (!/^[1-9][0-9]{0,4}$/.test(javaPort) || Number(javaPort) > 65535)) {
    throw new Error('MEGABOT_JAVA_API_PORT must be a valid TCP port');
  }
  const javaProxy = mode === 'java' ? {
    '^/api(?:/|$)': { target: `http://127.0.0.1:${javaPort}`, changeOrigin: true },
  } : undefined;
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      proxy: javaProxy,
      allowedHosts: ['megaorgiabot.ru', 'www.megaorgiabot.ru', '.trycloudflare.com', '.loca.lt', '.lhr.life'],
      // HMR can be disabled with DISABLE_HMR for quieter local debugging.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
    preview: { proxy: javaProxy },
  };
});
