import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'

const root = resolve(import.meta.dirname, '..')
const dist = join(root, 'dist')
const indexPath = join(dist, 'index.html')

const budgets = {
  initialJsGzip: 110 * 1024,
  initialCssGzip: 12 * 1024,
  maxChunkRaw: 150 * 1024,
}

if (!existsSync(indexPath)) {
  throw new Error('dist/index.html does not exist. Run pnpm run build first.')
}

const html = readFileSync(indexPath, 'utf8')
const assetPaths = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1])
const initialJs = [...new Set(assetPaths.filter((file) => file.endsWith('.js')))]
const initialCss = [...new Set(assetPaths.filter((file) => file.endsWith('.css')))]

function toDiskPath(urlPath) {
  return join(dist, urlPath.replace(/^\//, ''))
}

function compressedSize(file) {
  const gzipPath = `${file}.gz`
  if (existsSync(gzipPath)) return readFileSync(gzipPath).length
  return gzipSync(readFileSync(file)).length
}

function sumSize(files) {
  return files.reduce((total, file) => total + compressedSize(toDiskPath(file)), 0)
}

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = join(directory, entry.name)
    return entry.isDirectory() ? walk(fullPath) : [fullPath]
  })
}

const jsFiles = walk(join(dist, 'assets/js')).filter(
  (file) => extname(file) === '.js' && !file.endsWith('.gz'),
)
const largestChunk = Math.max(...jsFiles.map((file) => readFileSync(file).length))
const initialJsGzip = sumSize(initialJs)
const initialCssGzip = sumSize(initialCss)

const checks = [
  ['Entry JS gzip', initialJsGzip, budgets.initialJsGzip],
  ['Entry CSS gzip', initialCssGzip, budgets.initialCssGzip],
  ['Largest JS chunk', largestChunk, budgets.maxChunkRaw],
]

let failed = false
for (const [name, actual, budget] of checks) {
  const passed = actual <= budget
  failed ||= !passed
  console.log(
    `${passed ? 'PASS' : 'FAIL'} ${name}: ${(actual / 1024).toFixed(1)} KiB / ${(budget / 1024).toFixed(1)} KiB`,
  )
}

console.log(`Entry assets: ${initialJs.length} JS, ${initialCss.length} CSS`)

if (failed) {
  throw new Error('Build size budget exceeded.')
}
