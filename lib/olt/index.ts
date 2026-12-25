import 'server-only'

import type { OltDriver } from '@/lib/olt/types'
import { cdata } from '@/lib/olt/cdata'
import { gcom } from '@/lib/olt/gcom'
import { huawei } from '@/lib/olt/huawei'
import { vsol } from '@/lib/olt/vsol'
import { zte } from '@/lib/olt/zte'
import { demoOltDriver, isDemoTarget } from '@/lib/olt/demo'

/** Every brand ISPMan can talk to. A new brand is one more entry here. */
const DRIVERS: Record<string, OltDriver> = { zte, huawei, vsol, cdata, gcom }

/**
 * The brand's driver, except that a call aimed at the demo company's OLT (see
 * lib/olt/demo.ts) is answered by the demo instead, whatever the brand.
 */
export function oltDriver(brand: string): OltDriver | null {
  const real = DRIVERS[brand]
  if (!real) return null
  return new Proxy(real, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver)
      const demo = (demoOltDriver as Record<string | symbol, unknown>)[prop]
      if (typeof value !== 'function' || typeof demo !== 'function') return value
      return (t: { host: string; port: number }, ...rest: unknown[]) =>
        t && isDemoTarget(t) ? (demo as (...a: unknown[]) => unknown)(t, ...rest) : (value as (...a: unknown[]) => unknown).call(target, t, ...rest)
    },
  })
}

export const OLT_BRANDS = Object.values(DRIVERS).map((d) => ({ brand: d.brand, label: d.label }))
