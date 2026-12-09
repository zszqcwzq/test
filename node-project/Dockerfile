# ============================================================
# api：Node + Express（放到 D:\test\node-project\Dockerfile）
# 单阶段就够：不需要编译，直接跑源码
# ============================================================

# FROM：基础镜像。alpine 体积约 50MB，普通版约 1GB
# 版本固定到 20，别写 node:latest —— 否则今天能构建、明天可能就不行了
FROM node:20-alpine

# WORKDIR：容器内的工作目录，不存在会自动创建
# 后面所有 COPY / RUN / CMD 都在这个目录下执行
WORKDIR /app

# 只拷依赖清单，这是「分层缓存」的关键：
# 源码天天改，依赖很少变，分开拷可以让 pnpm install 这层一直命中缓存
COPY package.json pnpm-lock.yaml ./

# RUN：构建时执行，结果会固化进镜像层
# pnpm install --frozen-lockfile 严格按 lock 文件安装，结果可复现
# --prod 不装 eslint / prettier 这类开发依赖
RUN npm install -g pnpm@12.28.0 && pnpm install --frozen-lockfile --prod

# 再拷源码。--chown 让文件属于 node 用户，后面切非 root 才有权限读
COPY --chown=node:node . .

# ENV：设置环境变量，容器运行时也能读到
# 注意：ENV 是写死在镜像里的，密码这类东西不要放这里，用 compose 的 environment 传
ENV NODE_ENV=production
ENV PORT=3000

# EXPOSE：声明监听端口，纯文档作用，不会真的把端口映射到宿主机
# 真正的映射写在 compose 的 ports 里
EXPOSE 3000

# USER：切到非 root 用户运行。node 镜像自带 node 用户（uid 1000）
# 容器被攻破时，非 root 的破坏面小得多
USER node

# CMD：容器启动命令
# 用 JSON 数组形式（exec 形式），进程是 PID 1，能正确收到 docker stop 的 SIGTERM
# 写成 CMD node app.js（shell 形式）会被包一层 sh，信号传不到 node
CMD ["node", "app.js"]
