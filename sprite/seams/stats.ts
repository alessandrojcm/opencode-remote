/**
 * THROWAWAY SPIKE (ticket 22): remote-call counters, split by seam, so a turn's
 * cost is visible (`GET /spike/stats`, `DELETE` to reset). Same idea as ticket
 * 20's libSQL counters.
 */
export type Seam = "process" | "fsutil" | "environment" | "mirror" | "watch" | "plugin" | "leak"

interface Bucket {
  calls: number
  ms: number
  slowest: number
  errors: number
  byKey: Record<string, { calls: number; ms: number }>
}

const empty = (): Bucket => ({ calls: 0, ms: 0, slowest: 0, errors: 0, byKey: {} })

export function makeStats() {
  let buckets: Record<Seam, Bucket> = { process: empty(), fsutil: empty(), environment: empty(), mirror: empty(), watch: empty(), plugin: empty(), leak: empty() }
  const recent: Array<{ at: number; seam: Seam; key: string; detail?: string; ms: number; error?: string }> = []

  const record = (seam: Seam, key: string, ms: number, options: { detail?: string; error?: string } = {}) => {
    const bucket = buckets[seam]
    bucket.calls++
    bucket.ms += ms
    bucket.slowest = Math.max(bucket.slowest, ms)
    if (options.error) bucket.errors++
    const entry = (bucket.byKey[key] ??= { calls: 0, ms: 0 })
    entry.calls++
    entry.ms += ms
    recent.push({ at: Date.now(), seam, key, ms: Math.round(ms), ...options })
    if (recent.length > 1000) recent.shift()
  }

  const snapshot = () =>
    Object.fromEntries(
      Object.entries(buckets).map(([seam, bucket]) => [
        seam,
        {
          ...bucket,
          ms: Math.round(bucket.ms),
          slowest: Math.round(bucket.slowest),
          byKey: Object.fromEntries(
            Object.entries(bucket.byKey)
              .toSorted((a, b) => b[1].calls - a[1].calls)
              .map(([key, value]) => [key, { calls: value.calls, ms: Math.round(value.ms) }]),
          ),
        },
      ]),
    )

  const reset = () => {
    buckets = { process: empty(), fsutil: empty(), environment: empty(), mirror: empty(), watch: empty(), plugin: empty(), leak: empty() }
    recent.length = 0
  }

  return { record, snapshot, reset, recent }
}

export type Stats = ReturnType<typeof makeStats>
