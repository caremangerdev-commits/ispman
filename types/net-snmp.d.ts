// The parts of net-snmp ISPMan uses. The package ships no types.
declare module 'net-snmp' {
  export type Varbind = { oid: string; type: number; value: unknown }
  export interface Session {
    get(oids: string[], cb: (error: Error | null, varbinds: Varbind[]) => void): void
    subtree(
      oid: string,
      maxRepetitions: number,
      feed: (varbinds: Varbind[]) => boolean | void,
      done: (error: Error | null) => void
    ): void
    close(): void
    on(event: 'error', cb: (err: Error) => void): void
  }
  export const Version1: number
  export function createSession(
    target: string,
    community: string,
    options?: { port?: number; retries?: number; timeout?: number; version?: number }
  ): Session
  export function isVarbindError(vb: Varbind): boolean
  const snmp: {
    Version1: number
    createSession: typeof createSession
    isVarbindError: typeof isVarbindError
  }
  export default snmp
}
