type ExtendableEventStub = {waitUntil: (work: Promise<unknown>) => void}
type WorkerEventListener = (event: ExtendableEventStub) => void

const APP_ORIGIN = 'https://app.example'
const BUILD_CACHE_NAME = 'parabol-build'
const UPLOAD_CACHE_NAME = 'parabol-uploads'
const LEGACY_STATIC_CACHE_NAME = 'parabol-static-15.0.0'
const PRECACHE_FILENAMES = ['app.js', 'vendor.js']
const PRECACHE_URLS = PRECACHE_FILENAMES.map((filename) => `${APP_ORIGIN}/${filename}`)

const listenersByEventType = new Map<string, WorkerEventListener[]>()
const cacheEntriesByName = new Map<string, Map<string, Response>>()

const openCacheEntries = (cacheName: string) => {
  const existingEntries = cacheEntriesByName.get(cacheName)
  if (existingEntries) return existingEntries
  const createdEntries = new Map<string, Response>()
  cacheEntriesByName.set(cacheName, createdEntries)
  return createdEntries
}

const createCache = (entries: Map<string, Response>) => ({
  match: async (url: string) => entries.get(url),
  put: async (url: string, response: Response) => {
    entries.set(url, response)
  },
  keys: async () => [...entries.keys()].map((url) => ({url})),
  delete: async (request: {url: string}) => entries.delete(request.url)
})

const fakeCaches = {
  open: async (cacheName: string) => createCache(openCacheEntries(cacheName)),
  keys: async () => [...cacheEntriesByName.keys()],
  delete: async (cacheName: string) => cacheEntriesByName.delete(cacheName)
}

const fetchMock = jest.fn((url: string) =>
  Promise.resolve(
    new Response(`bundle for ${url}`, {headers: {'content-type': 'application/javascript'}})
  )
)

const createFakeWorkerScope = () => ({
  location: {href: `${APP_ORIGIN}/`, origin: APP_ORIGIN},
  addEventListener: (eventType: string, listener: WorkerEventListener) => {
    listenersByEventType.set(eventType, [...(listenersByEventType.get(eventType) ?? []), listener])
  },
  skipWaiting: jest.fn(() => Promise.resolve()),
  clients: {claim: jest.fn(() => Promise.resolve())},
  registration: {update: jest.fn(() => Promise.resolve())}
})

let workerScope = createFakeWorkerScope()

const dispatchExtendableEvent = async (eventType: string) => {
  const pendingWork: Promise<unknown>[] = []
  for (const listener of listenersByEventType.get(eventType) ?? []) {
    listener({waitUntil: (work) => pendingWork.push(work)})
  }
  await Promise.all(pendingWork)
}

const loadServiceWorker = () => {
  jest.isolateModules(() => {
    jest.requireActual('../serviceWorker/sw')
  })
}

beforeEach(() => {
  listenersByEventType.clear()
  cacheEntriesByName.clear()
  fetchMock.mockClear()
  workerScope = createFakeWorkerScope()
  Object.assign(globalThis, {
    self: workerScope,
    caches: fakeCaches,
    fetch: fetchMock,
    __APP_VERSION__: '15.0.0',
    __COMMIT_HASH__: 'abc1234',
    __PUBLIC_PATH__: '/',
    __PRECACHE_MANIFEST__: PRECACHE_FILENAMES
  })
  loadServiceWorker()
})

describe('service worker install', () => {
  it('precaches the manifest without skipping waiting when a legacy static cache exists', async () => {
    openCacheEntries(LEGACY_STATIC_CACHE_NAME).set(
      `${APP_ORIGIN}/legacy.js`,
      new Response('legacy')
    )

    await dispatchExtendableEvent('install')

    const precachedUrls = [...openCacheEntries(BUILD_CACHE_NAME).keys()].sort()
    expect(precachedUrls).toEqual([...PRECACHE_URLS].sort())
    expect(workerScope.skipWaiting).not.toHaveBeenCalled()
  })
})

describe('service worker activate', () => {
  it('deletes legacy static caches and keeps the build and upload caches', async () => {
    openCacheEntries(LEGACY_STATIC_CACHE_NAME)
    openCacheEntries(BUILD_CACHE_NAME)
    openCacheEntries(UPLOAD_CACHE_NAME)

    await dispatchExtendableEvent('activate')

    const remainingCacheNames = (await fakeCaches.keys()).sort()
    expect(remainingCacheNames).toEqual([BUILD_CACHE_NAME, UPLOAD_CACHE_NAME])
  })
})
