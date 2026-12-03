import { useState } from 'react'
import { cn } from '../utils/cn'
import { claveDia } from '../utils/format'
import { ChevronRightIcon } from './icons'

export const MESES = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
]

const DIAS_SEMANA = ['L', 'M', 'M', 'J', 'V', 'S', 'D']

const dosDigitos = (n: number) => String(n).padStart(2, '0')

interface CalendarioDiaProps {
  /** Día (yyyy-mm-dd) o mes entero (yyyy-mm) elegido, o null. */
  value: string | null
  /** Tocar de nuevo lo elegido lo saca. */
  onChange: (valor: string | null) => void
  /** Días que tienen algo (yyyy-mm-dd): son los únicos días que se tocan. */
  conActividad: Set<string>
  /** Día más viejo al que se puede llegar con las flechas (yyyy-mm-dd). */
  minimo: string
  /** Avisa qué mes quedó a la vista, para traer los datos si hace falta. */
  onMesVisible?: (mes: string) => void
}

/** { anio, mes (0-11) } a partir de yyyy-mm-dd o yyyy-mm. */
function mesDe(clave: string) {
  const [anio, mes] = clave.split('-').map(Number)
  return { anio, mes: mes - 1 }
}

/**
 * Calendario de un mes: se elige un día o, tocando el nombre del mes, el mes
 * entero. Las flechas van desde `minimo` hasta el mes actual. Los días sin
 * actividad quedan apagados.
 */
function CalendarioDia({
  value,
  onChange,
  conActividad,
  minimo,
  onMesVisible,
}: CalendarioDiaProps) {
  const hoy = claveDia(new Date().toISOString())
  const ultimaActividad = [...conActividad].sort().pop()

  const [visible, setVisible] = useState(() =>
    mesDe(value ?? ultimaActividad ?? hoy),
  )

  const indiceMes = (m: { anio: number; mes: number }) => m.anio * 12 + m.mes
  const actual = indiceMes(visible)
  const puedeAtras = actual > indiceMes(mesDe(minimo))
  const puedeAdelante = actual < indiceMes(mesDe(hoy))

  function mover(delta: number) {
    const total = actual + delta
    const nuevo = { anio: Math.floor(total / 12), mes: total % 12 }
    setVisible(nuevo)
    onMesVisible?.(`${nuevo.anio}-${dosDigitos(nuevo.mes + 1)}`)
  }

  const claveMes = `${visible.anio}-${dosDigitos(visible.mes + 1)}`
  const mesElegido = value === claveMes
  const nombreMes = `${MESES[visible.mes]} ${visible.anio}`

  // Semanas que arrancan el lunes; huecos antes del día 1.
  const huecos = (new Date(visible.anio, visible.mes, 1).getDay() + 6) % 7
  const diasEnMes = new Date(visible.anio, visible.mes + 1, 0).getDate()

  const botonFlecha =
    'flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-gray-dark transition-colors hover:bg-background-page disabled:pointer-events-none disabled:opacity-30'

  return (
    <div className="flex flex-col gap-xs">
      <div className="flex items-center justify-between gap-sm">
        <button
          type="button"
          aria-label="Mes anterior"
          disabled={!puedeAtras}
          onClick={() => mover(-1)}
          className={botonFlecha}
        >
          <ChevronRightIcon className="h-4 w-4 rotate-180" />
        </button>
        <button
          type="button"
          aria-pressed={mesElegido}
          title={mesElegido ? 'Quitar el filtro del mes' : 'Ver el mes entero'}
          onClick={() => onChange(mesElegido ? null : claveMes)}
          className={cn(
            'cursor-pointer rounded-full px-md py-xxs text-bodySmall font-semibold transition-colors',
            mesElegido
              ? 'bg-primary-dark text-white'
              : 'text-gray-darkest hover:bg-primary-lightest hover:text-primary-dark',
          )}
        >
          {nombreMes}
        </button>
        <button
          type="button"
          aria-label="Mes siguiente"
          disabled={!puedeAdelante}
          onClick={() => mover(1)}
          className={botonFlecha}
        >
          <ChevronRightIcon className="h-4 w-4" />
        </button>
      </div>

      <div
        className={cn(
          'grid grid-cols-7 gap-y-xxs rounded-xl text-center transition-colors',
          mesElegido && 'bg-primary-lightest/60',
        )}
      >
        {DIAS_SEMANA.map((dia, i) => (
          <span
            key={i}
            className="py-xxs text-caption font-semibold text-gray-medium"
          >
            {dia}
          </span>
        ))}

        {Array.from({ length: huecos }, (_, i) => (
          <span key={`hueco-${i}`} />
        ))}

        {Array.from({ length: diasEnMes }, (_, i) => {
          const numero = i + 1
          const clave = `${claveMes}-${dosDigitos(numero)}`
          const activo = conActividad.has(clave)
          const elegido = value === clave
          const esHoy = clave === hoy
          return (
            <span key={clave} className="flex justify-center">
              <button
                type="button"
                disabled={!activo}
                aria-pressed={elegido}
                aria-label={`${numero} de ${MESES[visible.mes].toLowerCase()}`}
                onClick={() => onChange(elegido ? null : clave)}
                className={cn(
                  'relative flex h-9 w-9 items-center justify-center rounded-full text-bodySmall tabular-nums transition-colors',
                  elegido
                    ? 'cursor-pointer bg-primary-dark font-semibold text-white'
                    : activo
                      ? 'cursor-pointer font-semibold text-gray-darkest hover:bg-primary-lightest'
                      : 'cursor-default text-gray-medium/50',
                  esHoy && !elegido && 'ring-1 ring-background-border',
                )}
              >
                {numero}
                {activo && !elegido && (
                  <span className="absolute bottom-1 h-1 w-1 rounded-full bg-primary-default" />
                )}
              </button>
            </span>
          )
        })}
      </div>

      <p className="text-caption text-gray-medium">
        Tocá un día, o el nombre del mes para ver el mes entero.
      </p>
    </div>
  )
}

export default CalendarioDia
