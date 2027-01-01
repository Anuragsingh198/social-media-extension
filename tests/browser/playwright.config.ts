import {defineConfig} from '@playwright/test';
import path from 'node:path';
export default defineConfig({
  testDir:__dirname,
  testMatch:'**/*.spec.ts',
  fullyParallel:false,
  workers:1,
  reporter:'list',
  use:{channel:'chrome',headless:true,baseURL:'http://127.0.0.1:4178',viewport:{width:390,height:900}},
  webServer:{command:'node scripts/serve-ui-tests.cjs',cwd:path.resolve(__dirname,'../..'),port:4178,reuseExistingServer:false},
  outputDir:'test-results/ui'
});
