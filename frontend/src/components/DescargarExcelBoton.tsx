import { useState } from 'react'
import { cn } from '../utils/cn'
import { DownloadIcon } from './icons'

interface DescargarExcelBotonProps {
  /** Arma y baja el archivo. */
  onDescargar: () => Promise<void>
  /** Cuántas filas va a tener: con 0 no hay nada que bajar. */
  cantidad: number
  className?: string
}

/** Botón "Descargar Excel" con el mismo aspecto que el de Filtros. */
function DescargarExcelBoton({
  onDescargar,
  cantidad,
  className,
}: DescargarExcelBotonProps) {
  const [armando, setArmando] = useState(false)
  const [fallo, setFallo] = useState(false)

  async function descargar() {
    setArmando(true)
    setFallo(false)
    try {
      await onDescargar()
    } catch {
      setFallo(true)
    } finally {
      setArmando(false)
    }
  }

  return (
    <button
      type="button"
      onClick={descargar}
      disabled={armando || cantidad === 0}
      title={
        cantidad === 0
          ? 'No hay nada para descargar con estos filtros'
          : `Descargar ${cantidad} ${cantidad === 1 ? 'fila' : 'filas'} en Excel`
      }
      className={cn(
        'inline-flex cursor-pointer items-center gap-sm rounded-full border border-background-border bg-background-surface px-md py-sm text-body font-semibold text-gray-dark shadow-xs transition-shadow hover:shadow-soft',
        'focus-visible:ring-4 focus-visible:ring-primary-light/60 focus-visible:outline-none',
        'disabled:cursor-default disabled:opacity-50 disabled:hover:shadow-xs',
        fallo && 'border-label-red-outline text-label-red-text',
        className,
      )}
    >
      <DownloadIcon className={cn('h-5 w-5', armando && 'animate-pulse')} />
      {armando
        ? 'Armando Excel…'
        : fallo
          ? 'No se pudo, reintentar'
          : 'Descargar Excel'}
    </button>
  )
}

export default DescargarExcelBoton
