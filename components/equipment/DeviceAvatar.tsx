import { equipmentPicture } from '@/lib/equipment/pictures'

/**
 * A piece of equipment's picture in a fixed box, or nothing when there is no
 * picture for its model: never stretched, loaded only
 * when it scrolls into view. Status is shown beside it by whoever uses it,
 * never on the picture: the picture's lights are drawn, not read.
 */
export function DeviceAvatar({
  kind, brand, model, serial, size = 'md', className = '',
}: {
  kind: string
  brand?: string | null
  model?: string | null
  serial?: string | null
  size?: 'sm' | 'md' | 'lg'
  className?: string
}) {
  const p = equipmentPicture({ kind, brand, model, serial })
  if (!p) return null
  const box = size === 'sm' ? 'h-10 w-14' : size === 'md' ? 'h-16 w-24' : 'h-32 w-full max-w-md'
  return (
    // eslint-disable-next-line @next/next/no-img-element -- fixed-size static artwork; next/image adds nothing here
    <img
      src={size === 'lg' ? p.src : p.small}
      alt={p.label}
      title={p.label + ' (illustration)'}
      loading="lazy"
      decoding="async"
      className={box + ' shrink-0 object-contain ' + className}
    />
  )
}
