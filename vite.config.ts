import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'favicon.ico',
          'apple-touch-icon.png',
          'icon.svg',
          'icon-maskable.svg',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          id: '/',
          name: 'Finanças · Controle Pessoal',
          short_name: 'Finanças',
          description:
            'Controle simples para gastos, faturas, parcelas, investimentos e saldos pessoais com autenticação e sincronização em nuvem.',
          lang: 'pt-BR',
          start_url: '/',
          scope: '/',
          display: 'standalone',
          orientation: 'portrait-primary',
          theme_color: '#173837',
          background_color: '#102421',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          globPatterns: ['**/*.{js,css,html,ico,png,svg,webp,woff,woff2}'],
          globIgnores: [
            '**/assets/aistudio/image_*',
            '**/assets/aistudio/index_*',
            '**/assets/aistudio/styles_*',
            '**/assets/aistudio/app_*',
            '**/assets/aistudio/data_*',
          ],
          cleanupOutdatedCaches: true,
          clientsClaim: true,
          skipWaiting: true,
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [/^\/api\//, /^\/__\//],
          runtimeCaching: [
            // Google Drive REST & upload endpoints MUST bypass SW cache
            {
              urlPattern: /^https:\/\/www\.googleapis\.com\/drive\/v3\/.*/i,
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /^https:\/\/www\.googleapis\.com\/upload\/drive\/v3\/.*/i,
              handler: 'NetworkOnly',
            },
            // Firebase Auth, Firestore, and Google API traffic MUST bypass SW cache
            {
              urlPattern:
                /^https:\/\/(firestore|identitytoolkit|securetoken|firebase|firebaseinstallations|firebasestorage)\.googleapis\.com\/.*/i,
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /^https:\/\/.*\.firebaseio\.com\/.*/i,
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /^https:\/\/.*\.firebaseapp\.com\/__\/.*/i,
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /^https:\/\/(?!fonts\.)[^/]*googleapis\.com\/.*/i,
              handler: 'NetworkOnly',
            },
            // Cache Google Fonts stylesheets & font files for offline UI parity
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-stylesheets',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-webfonts',
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
          type: 'module',
        },
      }),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'vendor-react',
                test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
                priority: 30,
              },
              {
                name: 'vendor-firebase-firestore',
                test: /node_modules[\\/](@firebase[\\/]firestore|firebase[\\/]firestore)/,
                priority: 25,
              },
              {
                name: 'vendor-firebase-auth',
                test: /node_modules[\\/](@firebase[\\/]auth|firebase[\\/]auth)/,
                priority: 24,
              },
              {
                name: 'app-engine',
                test: /src[\\/]legacy[\\/]engine\.js/,
                priority: 15,
              },
              {
                name: 'panel-investments',
                test: /src[\\/]legacy[\\/]panels[\\/]investmentsPanel\.js/,
                priority: 16,
              },
              {
                name: 'panel-planning',
                test: /src[\\/]legacy[\\/]panels[\\/]planningPanel\.js/,
                priority: 16,
              },
              {
                name: 'panel-commitments',
                test: /src[\\/]legacy[\\/]panels[\\/]commitmentsPanel\.js/,
                priority: 16,
              },
            ],
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
