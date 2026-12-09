# ============================================================
# web：Vue3 + Vite，构建产物交给 Nginx（放到 D:\test\vue-project\Dockerfile）
# 多阶段构建：builder 编译，nginx 只拿 dist
# ============================================================

# ---------- 阶段一：构建 ----------
# AS builder：给这个阶段起名，后面 --from=builder 要用
FROM node:24-alpine AS builder

WORKDIR /app

COPY package.json pnpm-lock.yaml ./
RUN npm install -g pnpm@12.28.0 && pnpm install --frozen-lockfile

# 源码放后面，改代码不影响上面的依赖缓存
COPY . .

# 产物默认输出到 /app/dist
RUN pnpm run build

# ---------- 阶段二：运行 ----------
# 第二次 FROM = 多阶段。最终镜像只有这一阶段的内容，
# node、源码、devDependencies 全部丢掉：镜像从 ~400MB 降到 ~50MB
FROM nginx:1.27-alpine

# COPY --from=builder：从上一阶段拿文件，而不是从构建上下文
COPY --from=builder /app/dist /usr/share/nginx/html

# 覆盖官方默认站点配置（自己的 nginx.conf）
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

# 前台运行，容器主进程不能退出。
# daemon off 让 nginx 不开后台进程，否则容器启动完立刻退出
CMD ["nginx", "-g", "daemon off;"]
