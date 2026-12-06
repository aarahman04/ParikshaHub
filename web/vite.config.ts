import { defineConfig } from 'vite'

export default defineConfig({
  // Hold the first paint until the app has rendered, so a cross-page view transition snapshots real content.
  plugins: [{ name: 'render-blocking-entry', transformIndexHtml: { order: 'post',
    handler: html => html.replace('<script type="module"', '<script type="module" blocking="render"') } }],
  server: { proxy: { '/api': 'http://localhost:4178' } },
})
