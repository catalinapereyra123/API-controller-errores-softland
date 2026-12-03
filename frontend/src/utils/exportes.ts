import { esDiferencia, esExcluida, estadoLabels } from '../constants/estados'
import { colors } from '../styles'
import type {
  ErrorCierre,
  ErrorEstado,
  ErrorTransaccion,
  HistorialEvento,
  TrazabilidadTipo,
} from '../types'
import {
  descargarExcel,
  fechaArchivo,
  fechaLarga,
  type ColorCelda,
  type ColumnaExcel,
} from './excel'
import { formatDuracion, minutesSince } from './format'

/** Los mismos colores que las etiquetas de estado de la app. */
const COLOR_ESTADO: Record<ErrorEstado, ColorCelda> = {
  ERROR: { fondo: colors.label.red.background, texto: colors.label.red.text },
  ASIGNADO: {
    fondo: colors.label.blue.background,
    texto: colors.label.blue.text,
  },
  EN_PROGRESO: {
    fondo: colors.label.orange.background,
    texto: colors.label.orange.text,
  },
  REPROCESANDO: {
    fondo: colors.label.purple.background,
    texto: colors.label.purple.text,
  },
  REQUIERE_CORRECCION: {
    fondo: colors.label.red.background,
    texto: colors.label.red.text,
  },
  RESUELTO: {
    fondo: colors.label.green.background,
    texto: colors.label.green.text,
  },
  DESCARTADO: {
    fondo: colors.label.gray.background,
    texto: colors.label.gray.text,
  },
}

/** Etiqueta y color como en la bandeja: X y D se ven aparte del estado. */
function estadoDe(error: ErrorTransaccion): {
  texto: string
  color: ColorCelda
} {
  if (esExcluida(error) && error.estado !== 'REPROCESANDO') {
    return {
      texto: 'Excluida',
      color: { fondo: colors.background.subtle, texto: colors.gray.medium },
    }
  }
  if (esDiferencia(error)) {
    return {
      texto: 'Diferencia',
      color: {
        fondo: colors.label.orange.background,
        texto: colors.label.orange.text,
      },
    }
  }
  return {
    texto:
      error.estado === 'REPROCESANDO'
        ? 'Reprocesando · esperando resultado'
        : estadoLabels[error.estado],
    color: COLOR_ESTADO[error.estado],
  }
}

const fecha = (iso: string | null) => (iso ? new Date(iso) : null)

/** "Errores de AM CARGAS S.A." o "Errores". */
const conEmpresa = (base: string, empresa: string | null) =>
  empresa ? `${base} de ${empresa}` : base

// ---------------------------------------------------------------------------
//  Bandeja
// ---------------------------------------------------------------------------

export const TITULO_VISTA_BANDEJA = {
  errores: 'Errores',
  diferencias: 'Diferencias',
  excluidas: 'Transacciones excluidas',
} as const

export function exportarBandeja({
  filas,
  vista,
  empresa,
  responsable,
  filtros,
}: {
  filas: ErrorTransaccion[]
  vista: keyof typeof TITULO_VISTA_BANDEJA
  /** Nombre de la empresa si se filtró por una. */
  empresa: string | null
  responsable: (id: string | null) => string | null
  /** Filtros aplicados, ya en texto ("Proceso: Compras"). */
  filtros: string[]
}) {
  const base = TITULO_VISTA_BANDEJA[vista]
  const nombre = conEmpresa(base, empresa)
  const cantidad = `${filas.length} ${filas.length === 1 ? 'registro' : 'registros'}`

  const columnas: ColumnaExcel<ErrorTransaccion>[] = [
    {
      titulo: 'Estado',
      ancho: 12,
      valor: (e) => estadoDe(e).texto,
      color: (e) => estadoDe(e).color,
    },
    { titulo: 'ID', ancho: 10, tipo: 'id', valor: (e) => e.codigo },
    { titulo: 'Empresa', ancho: 14, valor: (e) => e.empresaNombre },
    { titulo: 'Proceso', ancho: 10, valor: (e) => e.modulo },
    {
      titulo: 'Status Softland',
      ancho: 8,
      tipo: 'numero',
      valor: (e) => e.statusSoftland,
    },
    {
      titulo: 'Responsable',
      ancho: 12,
      valor: (e) => responsable(e.responsableId) ?? 'Sin asignar',
    },
    {
      titulo: 'Detectado',
      ancho: 18,
      tipo: 'fecha',
      valor: (e) => fecha(e.abiertoDesde),
    },
    {
      titulo: 'Días abierto',
      ancho: 8,
      tipo: 'numero',
      valor: (e) =>
        e.estado === 'RESUELTO' || e.estado === 'DESCARTADO'
          ? null
          : Math.floor(minutesSince(e.abiertoDesde) / (60 * 24)),
    },
    { titulo: 'Intentos', ancho: 8, tipo: 'numero', valor: (e) => e.intentos },
    { titulo: 'Cuenta', ancho: 10, valor: (e) => e.cuenta?.trim() || null },
    {
      titulo: 'Fecha movimiento',
      ancho: 18,
      tipo: 'fecha',
      valor: (e) => fecha(e.fechaMovimiento),
    },
    // Al final: es la más larga y así las demás entran en pantalla.
    {
      titulo: 'Mensaje de error',
      ancho: 50,
      tipo: 'largo',
      valor: (e) => e.descripcion,
    },
  ]

  return descargarExcel({
    archivo: `IRIS - ${nombre} - ${fechaArchivo()}`,
    hoja: base,
    titulo: `${nombre} en IRIS al ${fechaLarga()}`,
    detalles: [cantidad, ...filtros, descargadoEl()],
    columnas,
    filas,
  })
}

// ---------------------------------------------------------------------------
//  Historial
// ---------------------------------------------------------------------------

const TIPO_EVENTO: Record<
  TrazabilidadTipo,
  { texto: string; color: ColorCelda }
> = {
  error: {
    texto: 'Error',
    color: {
      fondo: colors.label.red.background,
      texto: colors.label.red.text,
    },
  },
  asignacion: {
    texto: 'Asignación',
    color: {
      fondo: colors.label.blue.background,
      texto: colors.label.blue.text,
    },
  },
  observacion: {
    texto: 'Observación',
    color: {
      fondo: colors.label.orange.background,
      texto: colors.label.orange.text,
    },
  },
  reproceso: {
    texto: 'Reproceso',
    color: {
      fondo: colors.label.green.background,
      texto: colors.label.green.text,
    },
  },
  descarte: {
    texto: 'Descarte',
    color: {
      fondo: colors.label.gray.background,
      texto: colors.label.gray.text,
    },
  },
}

const descargadoEl = () => {
  const ahora = new Date()
  const hora = ahora.toLocaleTimeString('es-AR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  return `Descargado el ${fechaArchivo(ahora).replaceAll('-', '/')} a las ${hora}`
}

export function exportarCierres({
  filas,
  periodo,
  empresa,
  filtros,
}: {
  filas: ErrorCierre[]
  /** "Noviembre 2026", "05/11/2026", "Últimos 7 días"… */
  periodo: string
  empresa: string | null
  filtros: string[]
}) {
  const nombre = conEmpresa('Resueltos y corregidos', empresa)
  const resueltos = filas.filter((c) => c.tipoCierre === 'resuelto').length

  const columnas: ColumnaExcel<ErrorCierre>[] = [
    {
      titulo: 'Cómo se cerró',
      ancho: 20,
      valor: (c) =>
        c.tipoCierre === 'resuelto' ? 'Resuelto' : 'Mandado a reprocesar',
      color: (c) =>
        c.tipoCierre === 'resuelto'
          ? {
              fondo: colors.label.green.background,
              texto: colors.label.green.text,
            }
          : {
              fondo: colors.label.blue.background,
              texto: colors.label.blue.text,
            },
    },
    { titulo: 'ID', ancho: 14, tipo: 'id', valor: (c) => c.codigo },
    { titulo: 'Empresa', ancho: 26, valor: (c) => c.empresaNombre },
    { titulo: 'Proceso', ancho: 14, valor: (c) => c.modulo },
    {
      titulo: 'Quién lo cerró',
      ancho: 24,
      valor: (c) => c.cerradoPor ?? 'Verificación automática',
    },
    {
      titulo: 'Fecha de cierre',
      ancho: 17,
      tipo: 'fecha',
      valor: (c) => fecha(c.fechaCierre),
    },
    {
      titulo: 'Detectado',
      ancho: 17,
      tipo: 'fecha',
      valor: (c) => fecha(c.abiertoDesde),
    },
    {
      titulo: 'Tiempo hasta resolverse',
      ancho: 22,
      valor: (c) =>
        c.minutosResolucion === null
          ? null
          : formatDuracion(c.minutosResolucion),
    },
    { titulo: 'Intentos', ancho: 10, tipo: 'numero', valor: (c) => c.intentos },
    {
      titulo: 'Mensaje de error',
      ancho: 60,
      tipo: 'largo',
      valor: (c) => c.descripcion,
    },
  ]

  return descargarExcel({
    archivo: `IRIS - ${nombre} - ${nombreArchivoPeriodo(periodo)}`,
    hoja: 'Resueltos y corregidos',
    titulo: `${nombre} en IRIS · ${periodo}`,
    detalles: [
      `${resueltos} resueltos · ${filas.length - resueltos} mandados a reprocesar`,
      ...filtros,
      descargadoEl(),
    ],
    columnas,
    filas,
  })
}

export function exportarActividad({
  filas,
  periodo,
  empresa,
  filtros,
}: {
  filas: HistorialEvento[]
  periodo: string
  empresa: string | null
  filtros: string[]
}) {
  const nombre = conEmpresa('Actividad del equipo', empresa)

  const columnas: ColumnaExcel<HistorialEvento>[] = [
    {
      titulo: 'Fecha y hora',
      ancho: 17,
      tipo: 'fecha',
      valor: (e) => fecha(e.hora),
    },
    {
      titulo: 'Tipo',
      ancho: 15,
      valor: (e) => TIPO_EVENTO[e.tipo]?.texto ?? e.tipo,
      color: (e) => TIPO_EVENTO[e.tipo]?.color ?? null,
    },
    { titulo: 'Qué pasó', ancho: 34, valor: (e) => e.titulo },
    { titulo: 'ID', ancho: 14, tipo: 'id', valor: (e) => e.codigo },
    { titulo: 'Empresa', ancho: 26, valor: (e) => e.empresa },
    { titulo: 'Detalle', ancho: 60, tipo: 'largo', valor: (e) => e.detalle },
  ]

  return descargarExcel({
    archivo: `IRIS - ${nombre} - ${nombreArchivoPeriodo(periodo)}`,
    hoja: 'Actividad',
    titulo: `${nombre} en IRIS · ${periodo}`,
    detalles: [
      `${filas.length} ${filas.length === 1 ? 'evento' : 'eventos'}`,
      ...filtros,
      descargadoEl(),
    ],
    columnas,
    filas,
  })
}

/** "05/11/2026" -> "05-11-2026"; "Últimos 7 días" -> "Últimos 7 días al 03-12-2026". */
function nombreArchivoPeriodo(periodo: string) {
  if (/^\d\d\/\d\d\/\d{4}$/.test(periodo)) return periodo.replaceAll('/', '-')
  if (/\d{4}$/.test(periodo)) return periodo
  return `${periodo} al ${fechaArchivo()}`
}
