'use client'

import { Trash2 } from 'lucide-react'
import { useState } from 'react'
import { createPortal, useFormStatus } from 'react-dom'

import { deleteCustomer } from '@/app/actions/customers'
import { Modal } from '@/components/settings/Modal'

/**
 * Delete, confirmed in ISPMan's own pop-up.
 *
 * It used the browser's confirm() box until 8 Dec 2026. Some phones never
 * show that box (iPhone home-screen apps, browsers inside other apps, a
 * Safari that has been told to stop showing dialogs): it answers "no" by
 * itself, and Delete silently did nothing. JMEDIA could not delete a test
 * customer that way.
 *
 * The form is its own, in a portal, so the customer page's edit form is not
 * submitted with it.
 */
function Confirm() {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      disabled={pending}
      className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-500 disabled:opacity-60"
    >
      {pending ? 'Deleting…' : 'Delete for good'}
    </button>
  )
}

export function DeleteCustomerButton({ customerId, name, toll }: { customerId: number; name: string; toll: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1 rounded-lg bg-gray-800 px-3 py-1.5 text-xs font-semibold text-gray-400 transition hover:bg-red-500/20 hover:text-red-400"
      >
        <Trash2 className="h-3.5 w-3.5" aria-hidden />
        Delete
      </button>
      {open
        ? createPortal(
          <Modal title={'Delete ' + name + '?'} onClose={() => setOpen(false)}>
            <form action={deleteCustomer} className="space-y-4">
              <input type="hidden" name="id" value={customerId} />
              <p className="text-sm text-gray-300">
                This permanently destroys {toll}. It cannot be undone.
              </p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="rounded-lg bg-gray-800 px-4 py-2 text-sm font-semibold text-gray-300 hover:bg-gray-700"
                >
                  Cancel
                </button>
                <Confirm />
              </div>
            </form>
          </Modal>,
          document.body
        )
        : null}
    </>
  )
}
