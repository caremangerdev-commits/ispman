'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Tag } from 'lucide-react'

import { setDeviceModel } from '@/app/actions/devices'
import { Modal } from '@/components/settings/Modal'
import { knownModels } from '@/lib/equipment/pictures'

/** Pick the exact model of a device ISPMan could not identify. */
export function SetModel({ deviceId, kind, current }: { deviceId: number; kind: string; current: string | null }) {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState(current && current.toUpperCase() !== 'GENERIC' ? current : '')
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const router = useRouter()
  const models = knownModels(kind)
  const listId = 'models-' + deviceId

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1 rounded-md bg-gray-800 px-2.5 py-1 text-xs font-semibold text-gray-300 transition hover:bg-gray-700"
      >
        <Tag className="h-3.5 w-3.5" aria-hidden />
        {current && current.toUpperCase() !== 'GENERIC' ? 'Change model' : 'Set model'}
      </button>
      {open ? (
        <Modal title="Device model" onClose={() => setOpen(false)}>
          <div className="space-y-3">
            <label className="block text-xs font-medium text-gray-400" htmlFor={listId + '-in'}>
              Model
            </label>
            <input
              id={listId + '-in'}
              list={listId}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="Choose or type the model on its label"
              maxLength={80}
              className="w-full rounded-md border border-gray-700 bg-gray-800 px-2.5 py-1.5 text-sm text-white outline-none focus:border-blue-500"
            />
            <datalist id={listId}>
              {models.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
            <p className="text-[11px] text-gray-500">
              Pick from the list to get its picture, or type the model printed on the device.
            </p>
            {error ? <p className="text-xs text-red-400">{error}</p> : null}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-lg bg-gray-800 px-3 py-1.5 text-xs font-semibold text-gray-300 hover:bg-gray-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    const res = await setDeviceModel(deviceId, value)
                    if (!res.ok) {
                      setError(res.error)
                      return
                    }
                    setOpen(false)
                    router.refresh()
                  })
                }
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-[#ffffff] hover:bg-blue-500 disabled:opacity-60"
              >
                {pending ? 'Saving…' : 'Save model'}
              </button>
            </div>
          </div>
        </Modal>
      ) : null}
    </>
  )
}
