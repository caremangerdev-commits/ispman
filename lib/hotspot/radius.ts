import 'server-only'

import { radiusPool } from '@/lib/radius-db'
import { RATE_ATTRIBUTE, rateFor } from '@/lib/radius/speeds'

/**
 * Hotspot codes in the RADIUS database.
 *
 * A code is a RADIUS user whose password is the code itself. Its plan lives in
 * ispman_voucher: how many seconds it lasts from its first sign-in, and an
 * optional data allowance. The FreeRADIUS policy `ispman_hotspot`
 * (server/freeradius/ispman-hotspot) reads that row at every sign-in, refuses a
 * code that has run out, and tells the router how much time and data is left.
 * The router counts down during the session; RADIUS remembers between them.
 *
 * Its first sign-in is stamped by the same policy in post-auth, so the clock
 * starts when the customer first gets online, not when the code was printed.
 */

export type VoucherSpec = {
  minutes: number
  dataMb: number | null
  speedDownMbps: number | null
  speedUpMbps: number | null
}

/** Codes from this list that are already a RADIUS user of any company. */
export async function codesTaken(codes: string[]): Promise<Set<string>> {
  const taken = new Set<string>()
  if (codes.length === 0) return taken
  const [rows] = await radiusPool().query(
    'SELECT DISTINCT username FROM radcheck WHERE username IN (?)',
    [codes]
  )
  for (const r of rows as { username: string }[]) taken.add(r.username)
  return taken
}

/** Puts every code on the network at once. One transaction: all or none. */
export async function writeVouchers(companyId: number, codes: string[], spec: VoucherSpec): Promise<void> {
  if (codes.length === 0) return
  const conn = await radiusPool().getConnection()
  try {
    await conn.beginTransaction()
    await conn.query(
      'INSERT INTO ispman_voucher (username, company_id, duration_secs, data_bytes) VALUES ?',
      [codes.map((c) => [c, companyId, spec.minutes * 60, spec.dataMb ? spec.dataMb * 1024 * 1024 : null])]
    )
    await conn.query(
      'INSERT INTO radcheck (username, attribute, op, value) VALUES ?',
      [codes.map((c) => [c, 'Cleartext-Password', ':=', c])]
    )
    const rate = rateFor(spec.speedDownMbps, spec.speedUpMbps)
    if (rate) {
      await conn.query(
        'INSERT INTO radreply (username, attribute, op, value) VALUES ?',
        [codes.map((c) => [c, RATE_ATTRIBUTE, ':=', rate])]
      )
    }
    await conn.commit()
  } catch (err) {
    await conn.rollback()
    throw err
  } finally {
    conn.release()
  }
}

/** Stops codes working at once. The rows stay, so their history can still be read. */
export async function voidVouchers(codes: string[]): Promise<void> {
  if (codes.length === 0) return
  await radiusPool().query('UPDATE ispman_voucher SET voided = 1 WHERE username IN (?)', [codes])
}

export type VoucherState = {
  /** Epoch ms of the first sign-in, or null when never used. */
  firstUsedAt: number | null
  /** Epoch ms when it runs out, or null when never used. */
  expiresAt: number | null
  voided: boolean
  bytesUsed: number
  dataBytes: number | null
  online: boolean
}

/** What RADIUS knows about each code: used yet, runs out when, data used, online now. */
export async function voucherStates(codes: string[]): Promise<Map<string, VoucherState>> {
  const out = new Map<string, VoucherState>()
  const pool = radiusPool()
  for (let i = 0; i < codes.length; i += 500) {
    const chunk = codes.slice(i, i + 500)
    const [rows] = await pool.query(
      'SELECT v.username, v.voided, v.data_bytes, ' +
        'UNIX_TIMESTAMP(v.first_used_at) AS first_ts, ' +
        'UNIX_TIMESTAMP(v.first_used_at + INTERVAL v.duration_secs SECOND) AS end_ts, ' +
        'COALESCE(a.used, 0) AS used, COALESCE(a.open_rows, 0) AS open_rows ' +
        'FROM ispman_voucher v LEFT JOIN (' +
        '  SELECT username, SUM(acctinputoctets + acctoutputoctets) AS used, ' +
        '  SUM(acctstoptime IS NULL AND COALESCE(acctupdatetime, acctstarttime) > NOW() - INTERVAL 15 MINUTE) AS open_rows ' +
        '  FROM radacct WHERE username IN (?) GROUP BY username' +
        ') a ON a.username = v.username WHERE v.username IN (?)',
      [chunk, chunk]
    )
    for (const r of rows as {
      username: string; voided: number; data_bytes: number | string | null
      first_ts: number | string | null; end_ts: number | string | null; used: number | string; open_rows: number | string
    }[]) {
      out.set(r.username, {
        firstUsedAt: r.first_ts == null ? null : Number(r.first_ts) * 1000,
        expiresAt: r.end_ts == null ? null : Number(r.end_ts) * 1000,
        voided: Number(r.voided) === 1,
        bytesUsed: Number(r.used) || 0,
        dataBytes: r.data_bytes == null ? null : Number(r.data_bytes),
        online: Number(r.open_rows) > 0,
      })
    }
  }
  return out
}

export type HotspotSession = {
  username: string
  ip: string | null
  mac: string | null
  startedAt: number
  lastSeenAt: number
  bytes: number
  router: string
}

/**
 * Sessions still open for these usernames, heard from in the last 15 minutes.
 * The hotspot sends an update every 5 minutes once set up by ISPMan, so a
 * session that has gone quiet for longer is a device that left without the
 * router saying so.
 */
export async function openSessions(usernames: string[]): Promise<HotspotSession[]> {
  const out: HotspotSession[] = []
  if (usernames.length === 0) return out
  const pool = radiusPool()
  for (let i = 0; i < usernames.length; i += 500) {
    const chunk = usernames.slice(i, i + 500)
    const [rows] = await pool.query(
      'SELECT username, framedipaddress, callingstationid, nasipaddress, ' +
        'UNIX_TIMESTAMP(acctstarttime) AS start_ts, UNIX_TIMESTAMP(COALESCE(acctupdatetime, acctstarttime)) AS seen_ts, ' +
        'acctinputoctets + acctoutputoctets AS bytes ' +
        'FROM radacct WHERE username IN (?) AND acctstoptime IS NULL ' +
        'AND COALESCE(acctupdatetime, acctstarttime) > NOW() - INTERVAL 15 MINUTE ' +
        'ORDER BY acctstarttime DESC',
      [chunk]
    )
    for (const r of rows as {
      username: string; framedipaddress: string | null; callingstationid: string | null; nasipaddress: string
      start_ts: number | string; seen_ts: number | string; bytes: number | string
    }[]) {
      out.push({
        username: r.username,
        ip: r.framedipaddress || null,
        mac: r.callingstationid || null,
        startedAt: Number(r.start_ts) * 1000,
        lastSeenAt: Number(r.seen_ts) * 1000,
        bytes: Number(r.bytes) || 0,
        router: r.nasipaddress,
      })
    }
  }
  return out
}

/**
 * Sets or clears the password a username customer (PPPoE, or hotspot with a
 * login) must give.
 *
 * With a password: a Cleartext-Password row, and no Auth-Type := Accept, which
 * would let any password through. Without one: the Accept row comes back, but
 * only for a customer already on the network (one with an Expiration row) —
 * this never puts anybody on the network by itself.
 */
export async function setLoginPassword(identity: string, password: string | null): Promise<void> {
  const conn = await radiusPool().getConnection()
  try {
    await conn.beginTransaction()
    await conn.execute(
      "DELETE FROM radcheck WHERE username = ? AND attribute IN ('Cleartext-Password', 'Auth-Type')",
      [identity]
    )
    if (password) {
      await conn.execute(
        "INSERT INTO radcheck (username, attribute, op, value) VALUES (?, 'Cleartext-Password', ':=', ?)",
        [identity, password]
      )
    } else {
      const [rows] = await conn.execute(
        "SELECT 1 FROM radcheck WHERE username = ? AND attribute = 'Expiration' LIMIT 1",
        [identity]
      )
      if ((rows as unknown[]).length > 0) {
        await conn.execute(
          "INSERT INTO radcheck (username, attribute, op, value) VALUES (?, 'Auth-Type', ':=', 'Accept')",
          [identity]
        )
      }
    }
    await conn.commit()
  } catch (err) {
    await conn.rollback()
    throw err
  } finally {
    conn.release()
  }
}
