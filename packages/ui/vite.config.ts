import { defineConfig } from 'vite'
import dts from 'vite-plugin-dts'
import { resolve } from 'path'

export default defineConfig({
  plugins: [
    // Per-file declarations only. `rollupTypes` (api-extractor) can't be used
    // here: it derives its entry from `package.json#types`, which points at
    // `src/index.ts` so the web app can consume the source via
    // `transpilePackages`. That resolves to `src/index.d.ts`, which is outside
    // `outDir` and therefore never written, failing the build.
    dts({
      include: ['src/**/*'],
    }),
  ],
  resolve: {
    alias: {
      '@': resolve(__dirname, './src'),
    },
  },
  build: {
    lib: {
      entry: resolve(__dirname, 'src/index.ts'),
      name: 'BrowserFsAnalyzerUI',
      formats: ['es', 'cjs'],
      fileName: (format) => `index.${format === 'es' ? 'js' : 'cjs'}`,
    },
    rollupOptions: {
      external: ['react', 'react-dom', 'react/jsx-runtime'],
      output: {
        globals: {
          react: 'React',
          'react-dom': 'ReactDOM',
          'react/jsx-runtime': 'reactJSXRuntime',
        },
      },
    },
  },
})
