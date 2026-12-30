/**
 * Core Web Vitals as `web_vitals` product events, with the attribution that says why a value was
 * slow. Ported from jobcrawls (utils/shared/web-vitals.ts) without its CloudFront Server-Timing and
 * layout-shift context parts. Each metric is also an error breadcrumb, so an error report sent later
 * shows the vitals before it. Sent through track(): consent rules apply.
 */
import type {
  CLSMetricWithAttribution,
  INPMetricWithAttribution,
  LCPMetricWithAttribution,
  MetricWithAttribution,
  TTFBMetricWithAttribution,
} from 'web-vitals/attribution'
import { track } from './track'
import { addErrorBreadcrumb } from '../errors/error-reporter'
import { isPlausibleVital } from './vital-limits'
import { isPrivatePath, pageTemplateForPath } from './page-template'

type VitalParams = Record<string, string | number>

const ms = (value: number | undefined) => Math.round(Math.max(0, value || 0))

function shortUrl(url: string): string {
  if (!url) return ''
  const inline = /^(data|blob):/i.exec(url)
  if (inline) return `${inline[1]!.toLowerCase()}:`
  try {
    const u = new URL(url, location.href)
    return (u.origin === location.origin ? u.pathname : u.host).slice(0, 160)
  } catch {
    return ''
  }
}

function inp(metric: INPMetricWithAttribution): VitalParams {
  const a = metric.attribution
  const params: VitalParams = {
    inp_target: (a.interactionTarget || '').slice(0, 160),
    inp_type: a.interactionType,
    inp_load_state: a.loadState,
    inp_input_delay: Math.round(a.inputDelay),
    inp_processing: Math.round(a.processingDuration),
    inp_presentation: Math.round(a.presentationDelay),
  }
  const script = a.longestScript
  if (script) {
    params.inp_script_url = shortUrl(script.entry.sourceURL || '')
    params.inp_script_invoker = (script.entry.invoker || '').slice(0, 120)
    params.inp_script_ms = Math.round(script.intersectingDuration)
  }
  return params
}

function lcp(metric: LCPMetricWithAttribution): VitalParams {
  const a = metric.attribution
  const params: VitalParams = {
    lcp_target: (a.target || '').slice(0, 160),
    lcp_ttfb: ms(a.timeToFirstByte),
    lcp_load_delay: ms(a.resourceLoadDelay),
    lcp_load_duration: ms(a.resourceLoadDuration),
    lcp_render_delay: ms(a.elementRenderDelay),
  }
  if (a.url) params.lcp_url = shortUrl(a.url)
  return params
}

function cls(metric: CLSMetricWithAttribution): VitalParams {
  const a = metric.attribution
  if (a.largestShiftValue === undefined) return {}
  const params: VitalParams = {
    cls_target: (a.largestShiftTarget || '').slice(0, 160),
    cls_shift: Math.round(a.largestShiftValue * 1000) / 1000,
    cls_shift_time: ms(a.largestShiftTime),
  }
  if (a.loadState) params.cls_load_state = a.loadState
  return params
}

function ttfb(metric: TTFBMetricWithAttribution): VitalParams {
  const a = metric.attribution
  return {
    ttfb_waiting: ms(a.waitingDuration),
    ttfb_cache: ms(a.cacheDuration),
    ttfb_dns: ms(a.dnsDuration),
    ttfb_connection: ms(a.connectionDuration),
    ttfb_request: ms(a.requestDuration),
  }
}

export function webVitalsEventParams(metric: MetricWithAttribution, path: string): Record<string, string | number | undefined> | null {
  if (!isPlausibleVital(metric.name, metric.value)) return null
  const why =
    metric.name === 'INP' ? inp(metric) : metric.name === 'LCP' ? lcp(metric) : metric.name === 'CLS' ? cls(metric) : metric.name === 'TTFB' ? ttfb(metric) : {}
  return {
    name: metric.name,
    value: metric.value,
    path,
    template: pageTemplateForPath(path),
    rating: metric.rating,
    nav_type: metric.navigationType,
    ...why,
  }
}

/** Loads the library as its own chunk after first paint; it reads buffered entries, so nothing is lost. */
export function initWebVitals(): void {
  if (typeof window === 'undefined') return
  const report = (metric: MetricWithAttribution) => {
    if (isPrivatePath(location.pathname)) return
    addErrorBreadcrumb({ category: 'web-vitals', message: metric.name, data: { value: Math.round(metric.name === 'CLS' ? metric.value * 1000 : metric.value) } })
    const params = webVitalsEventParams(metric, location.pathname)
    if (params) track('web_vitals', params)
  }
  void import('web-vitals/attribution')
    .then(({ onCLS, onFCP, onINP, onLCP, onTTFB }) => {
      onCLS(report)
      onFCP(report)
      onINP(report)
      onLCP(report)
      onTTFB(report)
    })
    .catch(() => {})
}
