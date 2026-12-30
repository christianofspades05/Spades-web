import { describe, it, expect, vi } from 'vitest'

vi.mock('#/lib/supabase/admin', () => ({ getSupabaseAdminClient: vi.fn() }))
vi.mock('#/lib/auth/guards', () => ({ requireStaff: vi.fn() }))
vi.mock('./activity-log', () => ({ logStaffActivity: vi.fn() }))

const { deleteExpiredReturnedParcelVideos } =
  await import('./returned-parcel-videos')

const HOURS = 60 * 60 * 1000
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

/** Minimal stand-in for the PostgREST/Storage calls the cleanup makes. */
function fakeAdmin(
  videos: {
    id: string
    order_id: string
    kind: string
    storage_path: string
    created_at: string
  }[],
  checks: {
    order_id: string
    kind: string
    outcome: string
    checked_at: string
  }[],
) {
  const deleted = new Set<string>()
  const removed: string[] = []
  function query(table: string) {
    const filters: ((r: Record<string, unknown>) => boolean)[] = []
    let rows: Record<string, unknown>[] =
      table === 'returned_parcel_videos'
        ? videos.map((v) => ({
            ...v,
            deleted_at: deleted.has(v.id) ? 'x' : null,
          }))
        : checks
    let updating = false
    let limit = Infinity
    const builder = {
      select: () => builder,
      order: () => builder,
      is: (col: string) => {
        filters.push((r) => r[col] === null)
        return builder
      },
      lt: (col: string, v: string) => {
        filters.push((r) => String(r[col]) < v)
        return builder
      },
      eq: (col: string, v: unknown) => {
        filters.push((r) => r[col] === v)
        return builder
      },
      in: (col: string, vs: unknown[]) => {
        filters.push((r) => vs.includes(r[col]))
        if (updating) {
          for (const id of vs) deleted.add(String(id))
        }
        return builder
      },
      range: (from: number, to: number) => {
        limit = to - from + 1
        return builder
      },
      limit: (n: number) => {
        limit = n
        return builder
      },
      update: () => {
        updating = true
        return builder
      },
      then: (resolve: (v: unknown) => void) => {
        rows = rows.filter((r) => filters.every((f) => f(r))).slice(0, limit)
        resolve({ data: updating ? null : rows, error: null })
      },
    }
    return builder
  }
  return {
    admin: {
      from: query,
      storage: {
        from: () => ({
          remove: (paths: string[]) => {
            removed.push(...paths)
            return Promise.resolve({ error: null })
          },
        }),
      },
    } as never,
    removed,
  }
}

describe('deleteExpiredReturnedParcelVideos', () => {
  it('deletes videos of parcels that all came back fine, keeps the rest', async () => {
    const { admin, removed } = fakeAdmin(
      [
        // all received, checked 2h ago -> not needed
        {
          id: 'a',
          order_id: 'o1',
          kind: 'rts',
          storage_path: 'o1/a',
          created_at: ago(3 * HOURS),
        },
        // missing item -> keep
        {
          id: 'b',
          order_id: 'o2',
          kind: 'rts',
          storage_path: 'o2/b',
          created_at: ago(3 * HOURS),
        },
        // not checked yet -> keep
        {
          id: 'c',
          order_id: 'o3',
          kind: 'rts',
          storage_path: 'o3/c',
          created_at: ago(3 * HOURS),
        },
        // all received only 10 minutes ago -> keep for now (grace period)
        {
          id: 'd',
          order_id: 'o4',
          kind: 'rts',
          storage_path: 'o4/d',
          created_at: ago(2 * HOURS),
        },
        // older than 30 days -> expired
        {
          id: 'e',
          order_id: 'o5',
          kind: 'rts',
          storage_path: 'o5/e',
          created_at: ago(31 * 24 * HOURS),
        },
      ],
      [
        {
          order_id: 'o1',
          kind: 'rts',
          outcome: 'received',
          checked_at: ago(2 * HOURS),
        },
        {
          order_id: 'o2',
          kind: 'rts',
          outcome: 'missing_items',
          checked_at: ago(2 * HOURS),
        },
        {
          order_id: 'o4',
          kind: 'rts',
          outcome: 'received',
          checked_at: ago(10 * 60 * 1000),
        },
      ],
    )
    const result = await deleteExpiredReturnedParcelVideos(admin)
    expect(result).toEqual({ notNeeded: 1, expired: 1 })
    expect(removed.sort()).toEqual(['o1/a', 'o5/e'])
  })
})
