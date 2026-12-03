import type { Borders, Fill, Font, Worksheet } from 'exceljs'
import { colors } from '../styles'

/**
 * Excel con la cara de IRIS: título con la fecha, línea con los filtros que
 * se aplicaron, encabezado verde fijo con filtros de Excel y estados con el
 * mismo color que las etiquetas de la app. exceljs se baja recién al tocar
 * el botón, así no pesa en la carga de la app.
 */

/**
 * La de Windows: un Excel no lleva la fuente adentro, y la de la app (Plus
 * Jakarta Sans) no suele estar instalada, así que Excel la cambiaba por Arial.
 * Segoe UI la tienen todos y se ve igual en cualquier PC.
 */
const FUENTE = 'Segoe UI'

/** ARGB sin el #, como lo pide Excel. */
const argb = (hex: string) => `FF${hex.replace('#', '').toUpperCase()}`

export interface ColorCelda {
  /** Fondo, como el de las etiquetas de la app. */
  fondo: string
  texto: string
}

export interface ColumnaExcel<T> {
  titulo: string
  /** Ancho mínimo en caracteres: se agranda solo si el contenido lo pide. */
  ancho: number
  valor: (fila: T) => string | number | Date | null
  /** fecha: dd/mm/aaaa hh:mm · numero: centrado · id: negrita gris · largo: con salto de línea. */
  tipo?: 'texto' | 'fecha' | 'numero' | 'id' | 'largo'
  /** Pinta la celda como una etiqueta (estado, tipo de evento). */
  color?: (fila: T) => ColorCelda | null
}

export interface ExcelIris<T> {
  /** Sin extensión: "IRIS - Errores - 03-12-2026". */
  archivo: string
  hoja: string
  titulo: string
  /** Filtros aplicados, empresa, período… Se muestran debajo del título. */
  detalles: string[]
  columnas: ColumnaExcel<T>[]
  filas: T[]
}

/**
 * Excel guarda las fechas sin zona horaria y exceljs las escribe en UTC: se
 * pasa la hora local como si fuera UTC para que se vea igual que en IRIS.
 */
function fechaParaExcel(fecha: Date) {
  return new Date(
    Date.UTC(
      fecha.getFullYear(),
      fecha.getMonth(),
      fecha.getDate(),
      fecha.getHours(),
      fecha.getMinutes(),
    ),
  )
}

/** "3 de diciembre de 2026". */
export function fechaLarga(fecha = new Date()) {
  return fecha.toLocaleDateString('es-AR', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

/** "03-12-2026", para el nombre del archivo. */
export function fechaArchivo(fecha = new Date()) {
  return fecha
    .toLocaleDateString('es-AR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    })
    .replaceAll('/', '-')
}

/** Saca lo que Windows no deja en un nombre de archivo. */
const nombreSeguro = (texto: string) =>
  texto
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const fuente = (extra: Partial<Font> = {}): Partial<Font> => ({
  name: FUENTE,
  size: 10,
  color: { argb: argb(colors.gray.darkest) },
  ...extra,
})

const relleno = (hex: string): Fill => ({
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: argb(hex) },
})

const lineaAbajo = (hex: string): Partial<Borders> => ({
  bottom: { style: 'thin', color: { argb: argb(hex) } },
})

/** Largo en caracteres de lo que muestra la celda (una fecha ocupa 16). */
function largoTexto(valor: string | number | Date | null) {
  return valor instanceof Date ? 16 : String(valor ?? '').length
}

/**
 * Ancho de la columna según lo que tiene: entra el encabezado en negrita con
 * la flechita del filtro y el dato más largo, con tope para que el mensaje de
 * error no ocupe media pantalla (ese baja de renglón).
 */
function anchoColumna<T>(c: ColumnaExcel<T>, filas: T[]) {
  const contenido = filas.reduce(
    (max, fila) => Math.max(max, largoTexto(c.valor(fila))),
    0,
  )
  const encabezado = c.titulo.length * 1.05 + 4
  const tope = c.tipo === 'largo' ? 90 : 45
  return Math.ceil(Math.min(tope, Math.max(c.ancho, encabezado, contenido + 3)))
}

/** Alto de la fila: un renglón, o los que necesite el texto que baja de línea. */
function altoFila(renglones: number) {
  return Math.max(22, renglones * 15 + 7)
}

function armarHoja<T>(hoja: Worksheet, excel: ExcelIris<T>) {
  const { columnas, filas } = excel
  const ultimaColumna = columnas.length
  const anchos = columnas.map((c) => anchoColumna(c, filas))

  hoja.columns = anchos.map((width) => ({ width }))
  hoja.properties.defaultRowHeight = 20

  // 1: título · 2: detalles · 3: aire · 4: encabezado · 5+: datos
  hoja.mergeCells(1, 1, 1, ultimaColumna)
  const titulo = hoja.getCell(1, 1)
  titulo.value = excel.titulo
  titulo.font = fuente({
    size: 16,
    bold: true,
    color: { argb: argb(colors.primary.darkest) },
  })
  titulo.alignment = { vertical: 'middle' }
  hoja.getRow(1).height = 30

  hoja.mergeCells(2, 1, 2, ultimaColumna)
  const detalles = hoja.getCell(2, 1)
  detalles.value = excel.detalles.join('   ·   ')
  detalles.font = fuente({ color: { argb: argb(colors.gray.medium) } })
  detalles.alignment = { vertical: 'top', wrapText: true }
  hoja.getRow(2).height = 20

  hoja.getRow(3).height = 8

  const encabezado = hoja.getRow(4)
  encabezado.height = 26
  columnas.forEach((c, i) => {
    const celda = encabezado.getCell(i + 1)
    celda.value = c.titulo
    celda.font = fuente({
      bold: true,
      color: { argb: argb(colors.gray.white) },
    })
    celda.fill = relleno(colors.primary.dark)
    celda.alignment = {
      vertical: 'middle',
      horizontal: c.tipo === 'numero' ? 'center' : 'left',
      indent: c.tipo === 'numero' ? 0 : 1,
    }
  })

  filas.forEach((dato, indice) => {
    const fila = hoja.getRow(5 + indice)
    const renglones = columnas.reduce(
      (max, c, i) =>
        c.tipo === 'largo'
          ? Math.max(
              max,
              Math.ceil(largoTexto(c.valor(dato)) / (anchos[i] - 2)),
            )
          : max,
      1,
    )
    fila.height = altoFila(renglones)
    const cebra = indice % 2 === 1

    columnas.forEach((c, i) => {
      const celda = fila.getCell(i + 1)
      const valor = c.valor(dato)
      celda.value =
        valor instanceof Date ? fechaParaExcel(valor) : (valor ?? '')
      celda.font = fuente(
        c.tipo === 'id'
          ? { bold: true, color: { argb: argb(colors.gray.medium) } }
          : {},
      )
      celda.border = lineaAbajo(colors.background.border)
      if (cebra) celda.fill = relleno(colors.gray.lightest)
      celda.alignment = {
        vertical: 'middle',
        horizontal: c.tipo === 'numero' ? 'center' : 'left',
        indent: c.tipo === 'numero' ? 0 : 1,
        wrapText: c.tipo === 'largo',
      }
      if (c.tipo === 'fecha') celda.numFmt = 'dd/mm/yyyy hh:mm'

      const color = c.color?.(dato)
      if (color) {
        celda.fill = relleno(color.fondo)
        celda.font = fuente({ bold: true, color: { argb: argb(color.texto) } })
      }
    })
  })

  // Encabezado fijo al bajar y filtros de Excel en cada columna.
  hoja.views = [{ state: 'frozen', ySplit: 4, showGridLines: false }]
  if (filas.length > 0) {
    hoja.autoFilter = {
      from: { row: 4, column: 1 },
      to: { row: 4 + filas.length, column: ultimaColumna },
    }
  }

  // Si lo imprimen: apaisado, todo el ancho en una hoja, encabezado repetido.
  hoja.pageSetup = {
    orientation: 'landscape',
    paperSize: 9,
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    printTitlesRow: '4:4',
    margins: {
      left: 0.4,
      right: 0.4,
      top: 0.5,
      bottom: 0.5,
      header: 0.3,
      footer: 0.3,
    },
  }
  hoja.headerFooter.oddFooter = `&L&"${FUENTE}"&8IRIS · iFlow&R&"${FUENTE}"&8Página &P de &N`
}

export async function descargarExcel<T>(excel: ExcelIris<T>) {
  const { default: ExcelJS } = await import('exceljs')
  const libro = new ExcelJS.Workbook()
  libro.creator = 'IRIS'
  libro.created = new Date()
  libro.title = excel.titulo

  armarHoja(
    libro.addWorksheet(excel.hoja.slice(0, 31), {
      properties: { tabColor: { argb: argb(colors.primary.default) } },
    }),
    excel,
  )

  const buffer = await libro.xlsx.writeBuffer()
  const url = URL.createObjectURL(
    new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
  )
  const enlace = document.createElement('a')
  enlace.href = url
  enlace.download = `${nombreSeguro(excel.archivo)}.xlsx`
  document.body.appendChild(enlace)
  enlace.click()
  enlace.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
