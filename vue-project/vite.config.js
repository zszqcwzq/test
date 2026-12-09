import { fileURLToPath, URL } from 'node:url'

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueJsx from '@vitejs/plugin-vue-jsx'
import vueDevTools from 'vite-plugin-vue-devtools'
import Components from 'unplugin-vue-components/vite'
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers'
import viteCompression from 'vite-plugin-compression'
import { visualizer } from 'rollup-plugin-visualizer'
import { ViteImageOptimizer } from 'vite-plugin-image-optimizer'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const isAnalyze = mode === 'analyze'

  return {
    plugins: [
      vue(),
      vueJsx(),

      // Element Plus 组件和 v-loading 等指令按模板实际使用情况自动注册。
      // 样式也按组件引入，不再加载完整 theme-chalk。
      Components({
        resolvers: [ElementPlusResolver({ importStyle: 'css' })],
        directives: true,
        dts: false,
      }),

      // sharp 负责 PNG/JPEG/WebP/AVIF，svgo 负责 SVG。
      // 当前没有业务图片时不会产生体积变化，后续新增图片会自动进入该流水线。
      ViteImageOptimizer({
        includePublic: true,
        cache: true,
        cacheLocation: 'node_modules/.cache/vite-image-optimizer',
        png: { quality: 80 },
        jpeg: { quality: 80 },
        jpg: { quality: 80 },
        webp: { quality: 80 },
        avif: { quality: 65 },
        svg: {
          multipass: true,
          plugins: [
            {
              name: 'preset-default',
              params: {
                overrides: {
                  removeViewBox: false,
                },
              },
            },
          ],
        },
      }),

      // 生成 .gz 兄弟文件；Nginx 配置 gzip_static 后优先返回预压缩文件。
      viteCompression({
        algorithm: 'gzip',
        threshold: 1024,
        deleteOriginFile: false,
        verbose: false,
      }),

      // 仅在 pnpm run build:analyze 时生成，避免普通构建增加额外分析开销。
      isAnalyze &&
        visualizer({
          emitFile: true,
          filename: 'stats.html',
          gzipSize: true,
          brotliSize: true,
          template: 'treemap',
        }),

      vueDevTools(),
    ].filter(Boolean),

    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },

    // 预先转换高频依赖，减少开发服务器首次访问时的依赖发现和请求抖动。
    // 不配置 force: true，避免每次启动都丢弃依赖缓存。
    optimizeDeps: {
      include: ['vue', 'vue-router', 'pinia', 'axios'],
    },

    build: {
      // 面向现代浏览器，减少为旧语法生成兼容代码的成本。
      target: 'es2020',

      // 生产包不暴露源码映射；接入 Sentry 时可改为 hidden，并只上传 map 文件。
      sourcemap: false,

      // Vite 默认值，显式写出便于理解：小于 4 KB 的资源内联，减少小文件请求。
      assetsInlineLimit: 4096,

      // 每个异步路由拥有独立 CSS，避免所有页面样式进入首屏。
      cssCodeSplit: true,

      // Oxc 是 Vite 8 默认的高性能压缩器，比额外切换到 Terser 更快。
      minify: 'oxc',

      // 继续输出压缩前后体积；超过 500 KB 的 chunk 会给出警告。
      reportCompressedSize: true,
      chunkSizeWarningLimit: 500,

      // es2020 目标下不需要额外加载 modulepreload polyfill。
      modulePreload: {
        polyfill: false,
      },

      rolldownOptions: {
        output: {
          entryFileNames: 'assets/js/[name]-[hash].js',
          chunkFileNames: 'assets/js/[name]-[hash].js',
          assetFileNames: 'assets/[ext]/[name]-[hash].[ext]',

          minify: {
            compress: {
              // 生产环境移除 console/debugger；错误监控应使用专门的日志 SDK。
              dropConsole: true,
              dropDebugger: true,
            },
          },

          // Vite 8 使用 Rolldown。仅把全局高频依赖拆成稳定 vendor。
          // Element Plus 不强制合并：让 UI 组件继续跟随路由拆分，
          // 否则登录页也会预加载用户管理页才需要的表格和弹窗。
          codeSplitting: {
            groups: [
              {
                name: 'vue-vendor',
                test: /node_modules[\\/](?:@vue[\\/]|vue[\\/]|vue-router[\\/]|pinia[\\/])/,
                priority: 30,
              },
              {
                name: 'http-vendor',
                test: /node_modules[\\/]axios[\\/]/,
                priority: 20,
              },
            ],
          },
        },
      },
    },

    server: {
      // 开发服务器启动后预转换核心入口，减少第一次打开页面时的瀑布等待。
      warmup: {
        clientFiles: [
          './src/main.ts',
          './src/App.vue',
          './src/router/index.ts',
          './src/layout/BasicLayout.vue',
        ],
      },
      proxy: {
        // 开发环境：/api/device/list -> http://localhost:3000/device/list
        // rewrite 移除 /api 前缀，和后端路由对齐。
        '/api': {
          target: 'http://localhost:3000',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api/, ''),
        },
      },
    },
  }
})
