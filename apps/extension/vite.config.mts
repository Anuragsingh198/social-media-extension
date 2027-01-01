import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import {fileURLToPath} from 'node:url';

export default defineConfig({
  plugins:[react(),tailwindcss()],
  base:'./',
  define:{'process.env.NODE_ENV':JSON.stringify('production')},
  build:{
    outDir:fileURLToPath(new URL('../../ui',import.meta.url)),
    emptyOutDir:true,
    target:'chrome120',
    lib:{entry:fileURLToPath(new URL('./src/ui/main.tsx',import.meta.url)),
      formats:['es'],fileName:()=> 'story-studio.js',cssFileName:'story-studio'},
    sourcemap:false
  }
});
