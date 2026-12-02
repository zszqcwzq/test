module.exports = (req, res, next) => {
  const start = Date.now()

  // 中间件执行时响应还没返回，拿不到状态码和耗时。finish 事件在响应完成后触发
  res.on('finish', () => {
    const duration = Date.now() - start
    console.log(`${req.method} ${req.originalUrl} ${res.statusCode} - ${duration}ms`)
  })
  next()
}
