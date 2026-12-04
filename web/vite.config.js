import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    outDir: 'build/default',
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    proxy: {
      '/filebrowser': 'http://localhost:8080',
      '/timelapse': 'http://localhost:8080',
      '/image': 'http://localhost:8080',
      '/log': 'http://localhost:8080',
      '/convert': 'http://localhost:8080',
      '/queue': 'http://localhost:8080',
      '/profiles': 'http://localhost:8080',
      '/build': 'http://localhost:8080',
    },
  },
});
