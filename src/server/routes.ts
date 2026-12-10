/**
 * HTTP transport and the session-scoped endpoints. `ctx.webServer.register({ kind:
 * 'exact', path, handler })` is the host's route channel; this module owns
 * everything between a socket and the controller.
 */

import { RESET_PATH, STATE_PATH, STATS_PATH, type SessionEntry } from '../shared/types.ts'
import type { StepController } from './controller.ts'
import type { SessionStore } from './store.ts'

export interface WebServer {
  register(route: { kind: 'exact' | 'prefix'; path: string; handler: (req: HttpRequest, res: HttpResponse) => unknown }): () => void
}

interface HttpRequest {
  method?: string
  url?: string
  headers?: Record<string, string | string[] | undefined>
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown
}

interface HttpResponse {
  statusCode?: number
  setHeader?: (name: string, value: string) => void
  end?: (body?: string) => void
  writeHead?: (status: number, headers?: Record<string, string>) => void
}

interface Route {
  path: string
  handler: (req: HttpRequest, res: HttpResponse) => unknown
}

interface RouteDeps {
  store: SessionStore
  controller: StepController
  enabled(): boolean
  reset?: () => void
}

/** JSON + no-store headers on every response. */
const JSON_HEADERS: Record<string, string> = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
}

/** Largest POST body the endpoints accept. */
const MAX_BODY_BYTES = 64 * 1024

/**
 * Query keys a client may use to name the session. The `session` key is a contract
 * with the client's `api.ts`: changing it here silently breaks every request the
 * browser sends, so the aliases exist only for older clients.
 */
const SESSION_KEYS = ['session', 'sessionId', 'session_id'] as const

function sessionOf(url: string | undefined): string {
  if (typeof url !== 'string') return ''
  const query = url.indexOf('?')
  if (query < 0) return ''
  const params = new URLSearchParams(url.slice(query + 1))
  for (const key of SESSION_KEYS) {
    const value = params.get(key)
    if (typeof value === 'string' && value !== '') return value
  }
  return ''
}

/** Read a request body, refusing more than {@link MAX_BODY_BYTES}. */
function readBody(req: HttpRequest): Promise<string> {
  return new Promise((resolve, reject) => {
    const on = req.on
    if (typeof on !== 'function') {
      resolve('')
      return
    }
    let size = 0
    const chunks: string[] = []
    on.call(req, 'data', (chunk: unknown) => {
      size += typeof chunk === 'string' ? chunk.length : (chunk as { length?: number })?.length ?? 0
      if (size > MAX_BODY_BYTES) {
        reject(new Error('request body too large'))
        return
      }
      chunks.push(typeof chunk === 'string' ? chunk : String(chunk))
    })
    on.call(req, 'end', () => resolve(chunks.join('')))
    on.call(req, 'error', (error: unknown) => reject(error))
  })
}

function methodOf(req: HttpRequest): string {
  return String(req.method ?? 'GET').toUpperCase()
}

function sendJson(res: HttpResponse, status: number, payload: unknown): void {
  if (typeof res.writeHead === 'function') {
    res.writeHead(status, JSON_HEADERS)
    res.end?.(JSON.stringify(payload))
    return
  }
  if (typeof res.setHeader === 'function') {
    for (const [name, value] of Object.entries(JSON_HEADERS)) res.setHeader(name, value)
  }
  res.statusCode = status
  res.end?.(JSON.stringify(payload))
}

function stateRoutes(deps: RouteDeps): Route[] {
  const { store, controller } = deps

  /** A disabled plugin still answers, with the payload and a distinct status. */
  const answer = (res: HttpResponse, payload: unknown): void => {
    if (deps.enabled()) {
      sendJson(res, 200, payload)
      return
    }
    sendJson(res, 409, { error: 'plugin disabled', ...(payload as object) })
  }

  const patch = async (req: HttpRequest, res: HttpResponse): Promise<void> => {
    let input: unknown
    try {
      input = JSON.parse(await readBody(req))
    } catch {
      sendJson(res, 400, { error: 'invalid json body' })
      return
    }
    // The query names the session; a body-only client still addresses it.
    const target = sessionOf(req.url) || sessionIdIn(input)
    answer(res, await controller.applyStatePatch(target, input))
  }

  const reset = async (req: HttpRequest, res: HttpResponse): Promise<void> => {
    const sessionId = sessionOf(req.url)
    ;(deps.reset ?? (() => store.clear()))()
    answer(res, await controller.statePayload(sessionId))
  }

  return [
    {
      path: STATE_PATH,
      handler: async (req, res) => {
        if (methodOf(req) === 'POST') return patch(req, res)
        answer(res, await controller.statePayload(sessionOf(req.url)))
      },
    },
    {
      path: STATS_PATH,
      handler: (req, res) => answer(res, controller.statsPayload(sessionOf(req.url))),
    },
    {
      // DELETE drops every saved model and conversation; GET is the legacy form
      // the older client used. Both answer with the (now empty) state payload.
      path: RESET_PATH,
      handler: (req, res) => reset(req, res),
    },
  ]
}

/** The session a patch body names, when the query does not. */
function sessionIdIn(body: unknown): string {
  const value = (body as { sessionId?: unknown } | null)?.sessionId
  return typeof value === 'string' ? value : ''
}

/** Register every endpoint on the host web server; returns the disposer. */
export function registerRoutes(webServer: WebServer, deps: RouteDeps): () => void {
  const disposals = stateRoutes(deps).map(route => webServer.register({
    kind: 'exact',
    path: route.path,
    handler: (req, res) => {
      const fail = (error: unknown): void => {
        sendJson(res, 500, { error: String((error as Error)?.message ?? error) })
      }
      try {
        // The patch endpoint is async; everything else answers inline.
        void Promise.resolve(route.handler(req, res)).catch(fail)
      } catch (error) {
        fail(error)
      }
    },
  }))
  return () => {
    for (const dispose of disposals.reverse()) {
      try {
        dispose()
      } catch {
        // A disposed web server simply drops the route.
      }
    }
  }
}

export type { SessionEntry }
