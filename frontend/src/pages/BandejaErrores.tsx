import { useMemo, useState } from 'react'
import ChevronButton from '../components/ChevronButton'
import DescargarExcelBoton from '../components/DescargarExcelBoton'
import Dropdown, { type DropdownOption } from '../components/Dropdown'
import FiltrosPopover from '../components/FiltrosPopover'
import { SearchIcon, XIcon } from '../components/icons'
import Input from '../components/Input'
import AppLayout from '../components/AppLayout'
import PageHeader from '../components/PageHeader'
import ProximaActualizacion from '../components/ProximaActualizacion'
import { MINUTO_SYNC } from '../constants/sincronizacion'
import Table from '../components/Table'
import { DiferenciaTag, ExcluidaTag } from '../components/Tag'
import Tabs, { type TabItem } from '../components/Tabs'
import { cn } from '../utils/cn'
import {
  ESTADOS_CERRADOS,
  cuentaComoError,
  esDiferencia,
  esExcluida,
  estadoLabels,
  estadoOrder,
  estadoTagByEstado,
} from '../constants/estados'
import {
  FILTROS_INICIALES,
  guardarVistaBandeja,
  useBandejaErrores,
  vistaBandeja,
  type BandejaFilters,
  type VistaBandeja,
} from '../hooks/useBandejaErrores'
import { colors, fontFamily, fontWeight, textStyles } from '../styles'
import type { AppPage, ErrorTransaccion, Usuario } from '../types'
import { usuarioNombre } from '../utils/labels'
import { exportarBandeja } from '../utils/exportes'
import { formatDetectedAt, formatElapsedSince } from '../utils/format'

const VACIO_POR_VISTA: Record<VistaBandeja, string> = {
  errores: 'No hay errores que coincidan con los filtros.',
  diferencias: 'No hay diferencias con estos filtros.',
  excluidas: 'No hay transacciones excluidas con estos filtros.',
}

const BANDEJA_GRID_COLS =
  'grid-cols-[150px_100px_minmax(120px,1fr)_minmax(110px,1fr)_minmax(130px,1fr)_minmax(110px,1fr)_minmax(90px,1fr)_80px_56px]'

const BANDEJA_COLUMNS = [
  'Estado',
  'ID',
  'Empresa',
  'Proceso',
  'Responsable',
  'Detectado',
  'Abierto',
  'Intentos',
  '',
]

function BandejaTableHeader() {
  return (
    <div
      className={`hidden ${BANDEJA_GRID_COLS} gap-md px-md pt-sm pb-xs @6xl:grid`}
    >
      {BANDEJA_COLUMNS.map((label, index) => (
        <span
          key={label || index}
          style={{
            ...textStyles.overline,
            fontWeight: fontWeight.semibold,
            color: colors.gray.medium,
          }}
          className={cn('uppercase', label === 'Intentos' && 'text-center')}
        >
          {label}
        </span>
      ))}
    </div>
  )
}

function BandejaRow({
  error,
  usuarios,
  onOpen,
}: {
  error: ErrorTransaccion
  usuarios: Usuario[]
  onOpen: () => void
}) {
  const excluida = esExcluida(error)
  const diferencia = esDiferencia(error)
  // Un reproceso en curso sigue mostrando "Reprocesando" aunque venga de X.
  const EstadoTag =
    excluida && error.estado !== 'REPROCESANDO'
      ? ExcluidaTag
      : diferencia
        ? DiferenciaTag
        : estadoTagByEstado[error.estado]
  const responsable = usuarioNombre(usuarios, error.responsableId)
  const abierto = ESTADOS_CERRADOS.includes(error.estado)
    ? '—'
    : formatElapsedSince(error.abiertoDesde)
  const sinAsignar = (
    <span
      className={cn(
        'w-fit rounded-full px-sm py-xxs text-caption font-semibold',
        excluida || diferencia
          ? 'bg-background-subtle text-gray-medium'
          : 'bg-label-red-background text-label-red-text',
      )}
    >
      Sin asignar
    </span>
  )

  return (
    <div
      onClick={onOpen}
      className={cn(
        // Cada fila es su propia tarjeta: separadas se leen mejor que pegadas.
        'group cursor-pointer rounded-2xl bg-background-surface px-md py-md ring-1 ring-background-border transition-all hover:bg-primary-lightest/40 hover:shadow-soft hover:ring-primary-light',
        excluida && 'bg-background-subtle/60 hover:bg-background-subtle',
      )}
    >
      {/* Angosto: tarjeta compacta en tres líneas. */}
      <div className="flex flex-col gap-sm @6xl:hidden">
        <div className="flex items-center justify-between gap-sm">
          <span className="flex min-w-0 flex-wrap items-center gap-sm">
            <EstadoTag />
            <span className="font-mono text-bodySmall font-semibold text-gray-medium">
              {error.codigo}
            </span>
          </span>
          <ChevronButton
            color={colors.primary.dark}
            borderColor={colors.background.border}
            aria-label={`Abrir ${error.codigo}`}
            onClick={(event) => {
              event.stopPropagation()
              onOpen()
            }}
          />
        </div>
        <span className="min-w-0 truncate text-body font-semibold text-gray-darkest">
          {error.empresaNombre}
          <span className="font-normal text-gray-medium">
            {' '}
            · {error.modulo}
          </span>
        </span>
        <span className="flex flex-wrap items-center gap-x-md gap-y-xs text-bodySmall text-gray-medium">
          {responsable ? (
            <span className="font-semibold text-gray-darkest">
              {responsable}
            </span>
          ) : (
            sinAsignar
          )}
          <span>
            Abierto <b className="font-semibold text-gray-darkest">{abierto}</b>
          </span>
          <span>{formatDetectedAt(error.abiertoDesde)}</span>
          {error.intentos > 0 && (
            <span>
              {error.intentos} {error.intentos === 1 ? 'intento' : 'intentos'}
            </span>
          )}
          {error.estado === 'REPROCESANDO' && (
            <span className="text-label-purple-text">Esperando resultado</span>
          )}
        </span>
      </div>

      {/* Ancho: la fila de la tabla. */}
      <div
        className={`hidden ${BANDEJA_GRID_COLS} items-center gap-md @6xl:grid`}
      >
        <div className="flex flex-col gap-xxs">
          <EstadoTag />
          {error.estado === 'REPROCESANDO' && (
            <span
              style={{ ...textStyles.caption, color: colors.label.purple.text }}
            >
              Esperando resultado
            </span>
          )}
        </div>
        <span
          style={{
            ...textStyles.bodySmall,
            fontFamily: fontFamily.mono.join(', '),
            fontWeight: fontWeight.semibold,
            color: colors.gray.medium,
          }}
        >
          {error.codigo}
        </span>
        <span
          style={{
            ...textStyles.body,
            fontWeight: fontWeight.semibold,
            color: colors.gray.darkest,
          }}
        >
          {error.empresaNombre}
        </span>
        <span style={{ ...textStyles.bodySmall, color: colors.gray.medium }}>
          {error.modulo}
        </span>
        {responsable ? (
          <span
            style={{
              ...textStyles.bodySmall,
              fontWeight: fontWeight.semibold,
              color: colors.gray.darkest,
            }}
          >
            {responsable}
          </span>
        ) : (
          sinAsignar
        )}
        <span style={{ ...textStyles.bodySmall, color: colors.gray.medium }}>
          {formatDetectedAt(error.abiertoDesde)}
        </span>
        <span
          style={{
            ...textStyles.bodySmall,
            fontWeight: fontWeight.semibold,
            color: colors.gray.darkest,
          }}
        >
          {abierto}
        </span>
        <span
          style={{ ...textStyles.bodySmall, color: colors.gray.medium }}
          className="text-center"
        >
          {error.intentos}
        </span>
        <ChevronButton
          color={colors.primary.dark}
          borderColor={colors.background.border}
          aria-label={`Abrir ${error.codigo}`}
          onClick={(event) => {
            event.stopPropagation()
            onOpen()
          }}
          className="justify-self-end"
        />
      </div>
    </div>
  )
}

function BandejaErrores({
  onNavigate,
  onOpenError,
}: {
  onNavigate: (page: AppPage) => void
  onOpenError: (id: string) => void
}) {
  const {
    data,
    erroresFiltrados,
    conteoPorEmpresa,
    error,
    refetch,
    filters,
    setFilters,
  } = useBandejaErrores()

  // Las diferencias (D) y las excluidas (X) no se mezclan con los errores:
  // cada grupo se ve por separado con el selector de arriba de la lista.
  const grupos: Record<VistaBandeja, ErrorTransaccion[]> = {
    errores: erroresFiltrados.filter(cuentaComoError),
    diferencias: erroresFiltrados.filter(esDiferencia),
    excluidas: erroresFiltrados.filter(esExcluida),
  }
  const [vista, setVistaState] = useState<VistaBandeja>(vistaBandeja)
  const setVista = (nueva: VistaBandeja) => {
    guardarVistaBandeja(nueva)
    setVistaState(nueva)
  }
  const visibles = grupos[vista]

  // Los módulos salen de los errores que llegaron: se filtra por código
  // (FACTURACION, COMPRAS…) y se muestra la etiqueta legible.
  const modulos = useMemo(() => {
    const porCodigo = new Map<string, string>()
    for (const item of data?.errores ?? []) {
      porCodigo.set(item.moduloCodigo, item.modulo)
    }
    return [...porCodigo.entries()].sort((a, b) => a[1].localeCompare(b[1]))
  }, [data])

  // La empresa va a la vista como pestañas; el resto, detrás de "Filtros".
  const empresaTabs: TabItem[] = [
    { id: 'todas', label: 'Todas', badge: conteoPorEmpresa.todas ?? 0 },
    ...(data?.empresas ?? []).map((empresa) => ({
      id: empresa.id,
      label: empresa.nombre,
      badge: conteoPorEmpresa[empresa.id] ?? 0,
    })),
  ]

  const moduloOptions: DropdownOption[] = [
    { value: 'todos', label: 'Proceso: Todos' },
    ...modulos.map(([codigo, label]) => ({
      value: codigo,
      label: `Proceso: ${label}`,
    })),
  ]

  const estadoOptions: DropdownOption[] = [
    { value: 'abiertos', label: 'Estado: Abiertos' },
    { value: 'todos', label: 'Estado: Todos' },
    ...estadoOrder.map((estado) => ({
      value: estado,
      label: `Estado: ${estadoLabels[estado]}`,
    })),
  ]

  const responsableOptions: DropdownOption[] = [
    { value: 'todos', label: 'Responsable: Todos' },
    { value: 'sin-asignar', label: 'Responsable: Sin asignar' },
    ...(data?.usuarios ?? []).map((usuario) => ({
      value: usuario.id,
      label: `Responsable: ${usuario.nombre}`,
    })),
  ]

  const periodoOptions: DropdownOption[] = [
    { value: 'todos', label: 'Fecha: Todo el historial' },
    { value: '24h', label: 'Fecha: Últimas 24 horas' },
    { value: '7d', label: 'Fecha: Últimos 7 días' },
    { value: '30d', label: 'Fecha: Últimos 30 días' },
  ]

  const filtrosSecundarios: {
    key: Exclude<keyof BandejaFilters, 'busqueda' | 'empresaId'>
    text: string
    options: DropdownOption[]
  }[] = [
    { key: 'modulo', text: 'Proceso: Todos', options: moduloOptions },
    {
      key: 'responsableId',
      text: 'Responsable: Todos',
      options: responsableOptions,
    },
    {
      key: 'periodo',
      text: 'Fecha: Todo el historial',
      options: periodoOptions,
    },
    { key: 'estado', text: 'Estado: Abiertos', options: estadoOptions },
  ]

  const filtrosActivos = filtrosSecundarios.filter(
    ({ key }) => filters[key] !== FILTROS_INICIALES[key],
  )

  /** Baja lo que se ve: misma pestaña, empresa, filtros y búsqueda. */
  function descargarExcel() {
    const empresa =
      filters.empresaId === 'todas'
        ? null
        : (data?.empresas.find((e) => e.id === filters.empresaId)?.nombre ??
          null)
    // El estado va siempre: aclara si son sólo los abiertos.
    const filtros = filtrosSecundarios
      .filter(
        ({ key }) =>
          key === 'estado' || filters[key] !== FILTROS_INICIALES[key],
      )
      .map(
        ({ key, text, options }) =>
          options.find((option) => option.value === filters[key])?.label ??
          text,
      )
    const busqueda = filters.busqueda.trim()
    if (busqueda) filtros.push(`Búsqueda: "${busqueda}"`)

    return exportarBandeja({
      filas: visibles,
      vista,
      empresa,
      responsable: (id) => usuarioNombre(data?.usuarios ?? [], id),
      filtros,
    })
  }

  function limpiarFiltros() {
    setFilters(
      Object.fromEntries(
        filtrosSecundarios.map(({ key }) => [key, FILTROS_INICIALES[key]]),
      ),
    )
  }

  return (
    <AppLayout
      activeItem="bandeja"
      onNavigate={onNavigate}
      recordarScroll="bandeja"
      migas={[
        { label: 'Inicio', page: 'home' },
        { label: 'Bandeja de errores' },
      ]}
    >
      <PageHeader
        titulo="Bandeja de errores"
        descripcion="Las transacciones que Softland no pudo procesar y hay que corregir"
        acciones={<ProximaActualizacion minuto={MINUTO_SYNC.errores} />}
      />

      {error && (
        <div
          style={{
            ...textStyles.bodySmall,
            fontWeight: fontWeight.semibold,
            backgroundColor: colors.label.red.background,
            color: colors.label.red.text,
            borderColor: colors.label.red.outline,
          }}
          className="flex items-center justify-between gap-md rounded-xxl border px-lg py-md"
        >
          {error}
          <button type="button" className="underline" onClick={refetch}>
            Reintentar
          </button>
        </div>
      )}

      <div className="flex flex-col gap-md">
        <Tabs
          variant="underline"
          items={empresaTabs}
          value={filters.empresaId}
          onChange={(id) => setFilters({ empresaId: id })}
          activeColor={colors.primary.dark}
          inactiveColor={colors.gray.medium}
          dividerColor={colors.background.border}
        />

        <div className="flex flex-wrap items-stretch gap-sm">
          <Input
            icon={
              <SearchIcon
                className="h-4 w-4"
                style={{ color: colors.gray.default }}
              />
            }
            color={colors.gray.darkest}
            borderColor={colors.background.border}
            backgroundColor={colors.background.surface}
            placeholder="Buscar por ID..."
            value={filters.busqueda}
            onChange={(event) => setFilters({ busqueda: event.target.value })}
            className="max-w-[26rem] min-w-[13rem] flex-1"
          />

          <FiltrosPopover
            activos={filtrosActivos.length}
            onLimpiar={limpiarFiltros}
          >
            {filtrosSecundarios.map(({ key, text, options }) => (
              <Dropdown
                key={key}
                text={text}
                options={options}
                color={colors.background.border}
                textColor={colors.gray.dark}
                backgroundColor={colors.background.surface}
                value={filters[key]}
                onChange={(value) => setFilters({ [key]: value })}
              />
            ))}
          </FiltrosPopover>

          {/* Filtros aplicados a la vista, cada uno se saca con su cruz. */}
          {filtrosActivos.map(({ key, text, options }) => (
            <span
              key={key}
              className="inline-flex animate-aparecer items-center gap-xs self-center rounded-full bg-primary-lightest py-xxs pr-xxs pl-sm text-bodySmall font-semibold text-primary-dark"
            >
              {options.find((option) => option.value === filters[key])?.label ??
                text}
              <button
                type="button"
                aria-label={`Quitar filtro ${text.split(':')[0]}`}
                onClick={() => setFilters({ [key]: FILTROS_INICIALES[key] })}
                className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-primary-light"
              >
                <XIcon className="h-3 w-3" />
              </button>
            </span>
          ))}

          <DescargarExcelBoton
            cantidad={data ? visibles.length : 0}
            onDescargar={descargarExcel}
            className="ml-auto"
          />
        </div>
      </div>

      {/* Con datos guardados de la visita anterior no se muestra el esqueleto
          mientras se refrescan: así se vuelve al mismo lugar de la lista. */}
      {!data ? (
        <Table
          title="Bandeja de errores"
          subtitle="Cargando transacciones…"
          actionText=""
          actionColor={colors.primary.dark}
          rows={6}
          columns={9}
          backgroundColor={colors.background.surface}
          titleColor={colors.gray.darkest}
          subtitleColor={colors.gray.medium}
          dividerColor={colors.background.border}
          cellPlaceholderColor={colors.background.page}
        />
      ) : (
        <div
          style={{ backgroundColor: colors.background.surface }}
          className="@container w-full overflow-x-auto rounded-xxl p-md shadow-soft ring-1 ring-slate-900/[0.04]"
        >
          {/* Errores de verdad por un lado; diferencias (D) y excluidas (X),
              cada una por su lado. */}
          <div className="mb-md px-xs">
            <Tabs
              items={[
                {
                  id: 'errores',
                  label: 'Con error (E)',
                  badge: grupos.errores.length,
                },
                {
                  id: 'diferencias',
                  label: 'Diferencias (D)',
                  badge: grupos.diferencias.length,
                },
                {
                  id: 'excluidas',
                  label: 'Excluidas (X)',
                  badge: grupos.excluidas.length,
                },
              ]}
              value={vista}
              onChange={(id) => setVista(id as VistaBandeja)}
              activeColor={colors.gray.darkest}
              inactiveColor={colors.gray.medium}
            />
          </div>

          <BandejaTableHeader />
          {visibles.length === 0 ? (
            <div
              style={{ ...textStyles.body, color: colors.gray.medium }}
              className="flex flex-col items-center gap-sm px-lg py-xxl text-center"
            >
              <span
                style={{
                  color: colors.gray.default,
                  backgroundColor: colors.background.subtle,
                }}
                className="flex h-12 w-12 items-center justify-center rounded-full"
              >
                <SearchIcon className="h-5 w-5" />
              </span>
              {VACIO_POR_VISTA[vista]}
            </div>
          ) : (
            <div className="flex flex-col gap-sm">
              {visibles.map((item) => (
                <BandejaRow
                  key={item.id}
                  error={item}
                  usuarios={data.usuarios}
                  onOpen={() => onOpenError(item.id)}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </AppLayout>
  )
}

export default BandejaErrores
