import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type {
  EventoMetrica,
  Prisma,
  TransaccionError,
} from '../../generated/prisma/client';
import {
  ClaseMetrica,
  EstadoApp,
  Modulo,
  OrigenCierre,
  TipoMetrica,
  TipoTransaccion,
} from '../../generated/prisma/client';
import {
  AsignarDto,
  CambiarEstadoDto,
  CrearObservacionDto,
  SolicitarReprocesoDto,
} from './dto/mutaciones.dto';
import { ResultadoReprocesoDto } from './dto/resultado-reproceso.dto';
import { SyncCaeComprobanteDto, SyncCaeResultadoDto } from './dto/sync-cae.dto';
import { SyncErrorDto } from './dto/sync-error.dto';
import { VerificacionDto } from './dto/verificacion.dto';
import {
  ReprocesoPendienteDto,
  ResultadoReprocesoResultadoDto,
  SyncResultadoDto,
  VerificacionPendienteDto,
  VerificacionResultadoDto,
} from './dto/sync-resultado.dto';
import { QueryErroresDto } from './dto/query-errores.dto';
import {
  ErrorCierreDto,
  HistorialDiaDto,
  HistorialResumenDto,
  MiEspacioDto,
} from './dto/historial.dto';
import { MetricasDto, TotalesMetricasDto } from './dto/metricas.dto';
import { ErroresRepository } from './errores.repository';
import {
  armarSerie,
  ErrorTransaccionDto,
  ESTADO_LABEL,
  ESTADOS_ABIERTOS,
  ESTADOS_MANUALES,
  MODULO_LABEL,
  extractArchivoLog,
  claseCae,
  claseMetrica,
  identiSinCae,
  parseModulo,
  resueltoPorReproceso,
  SinCaeListaDto,
  STATUS_FUERA_DE_CONTADORES,
  statusEsError,
  tipoEventoPorEstado,
  claveDia,
  etiquetaDia,
  formatoFecha,
  promedio,
  toErrorCierre,
  toErrorTransaccion,
} from './errores.mapper';

const ORDEN_MODULOS: Modulo[] = [
  Modulo.FACTURACION,
  Modulo.COMPRAS,
  Modulo.COBRANZAS,
];

/**
 * Respuesta de los GET de a uno cuando no hay nada: siempre un objeto, nunca
 * null (Nest lo manda como 200 sin body y iFlow no lo acepta).
 */
function sinPendiente(): ReprocesoPendienteDto {
  return {
    hayPendiente: false,
    id: null,
    empresa: null,
    modulo: null,
    moduloOrigen: null,
    identi: null,
    solicitadoEn: null,
    notificado: null,
    intentos: null,
  };
}

/** 00:00 del primer día de un período de `dias` días que termina hoy. */
function inicioPeriodo(dias: number): Date {
  const desde = new Date();
  desde.setHours(0, 0, 0, 0);
  desde.setDate(desde.getDate() - (dias - 1));
  return desde;
}

function etiquetaPeriodo(dias: number): string {
  return dias === 1 ? 'Hoy' : `Últimos ${dias} días`;
}

/** El cierre más reciente primero (fechas ISO: se comparan como texto). */
function ordenarCierres(cierres: ErrorCierreDto[]): ErrorCierreDto[] {
  return cierres.sort((a, b) => b.fechaCierre.localeCompare(a.fechaCierre));
}

/** Cuándo se mandó a reprocesar cada uno, si fue dentro del período. */
function fechasDeCorreccion(
  transacciones: TransaccionError[],
  desde: Date,
): Date[] {
  return transacciones
    .map((t) => t.fechaCorreccion)
    .filter((f): f is Date => f !== null && f >= desde);
}

function fechasDeResolucion(cierres: ErrorCierreDto[]): Date[] {
  return cierres
    .filter((c) => c.tipoCierre === 'resuelto')
    .map((c) => new Date(c.fechaCierre));
}

/** De detección a resolución, sólo sobre los resueltos. */
function promedioResolucion(cierres: ErrorCierreDto[]): number {
  return promedio(
    cierres.flatMap((c) =>
      c.tipoCierre === 'resuelto' && c.minutosResolucion !== null
        ? [c.minutosResolucion]
        : [],
    ),
  );
}

/**
 * Fecha y hora que manda Studio desde SQL ("2026-10-23 11:35:07.000" o ISO).
 * Sin zona horaria es hora de Argentina, la del servidor de Softland. null si
 * no viene o no se entiende.
 */
function fechaSql(valor?: string | null): Date | null {
  if (!valor) return null;
  const conZona = /([zZ]|[+-]\d{2}:?\d{2})$/.test(valor);
  const iso = valor.replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T');
  const fecha = new Date(conZona || !iso.includes('T') ? iso : `${iso}-03:00`);
  return Number.isNaN(fecha.getTime()) ? null : fecha;
}

/**
 * Una fecha sin hora (FCHMOV), guardada a las 12:00 UTC: así se ve el mismo
 * día en cualquier zona horaria, en vez del día anterior en Argentina.
 */
function fechaDia(valor?: string | null): Date | null {
  const partes = valor ? /^(\d{4})-(\d{2})-(\d{2})/.exec(valor) : null;
  if (!partes) return null;
  const [, anio, mes, dia] = partes.map(Number);
  return new Date(Date.UTC(anio, mes - 1, dia, 12));
}

function minutosEntre(desde: Date, hasta: Date): number {
  return Math.max(0, Math.round((hasta.getTime() - desde.getTime()) / 60000));
}

function totalesMetricas(eventos: EventoMetrica[]): TotalesMetricasDto {
  const cuenta = (tipo: TipoMetrica) =>
    eventos.filter((e) => e.tipo === tipo).length;
  return {
    llegadas: cuenta(TipoMetrica.LLEGADA),
    asignaciones: cuenta(TipoMetrica.ASIGNACION),
    correcciones: cuenta(TipoMetrica.CORRECCION),
    resoluciones: cuenta(TipoMetrica.RESOLUCION),
    resolucionesAutomaticas: eventos.filter(
      (e) =>
        e.tipo === TipoMetrica.RESOLUCION &&
        e.origenCierre === OrigenCierre.VERIFICACION_AUTOMATICA,
    ).length,
    fallos: cuenta(TipoMetrica.FALLO_REPROCESO),
    reapariciones: cuenta(TipoMetrica.REAPARICION),
    descartes: cuenta(TipoMetrica.DESCARTE),
  };
}

function agrupar<T>(items: T[], clave: (item: T) => string): Map<string, T[]> {
  const grupos = new Map<string, T[]>();
  for (const item of items) {
    const k = clave(item);
    grupos.set(k, [...(grupos.get(k) ?? []), item]);
  }
  return grupos;
}

/** Minutos del primer hito de cada error (los eventos vienen en orden). */
function primerosMinutos(eventos: EventoMetrica[]): number[] {
  return [...agrupar(eventos, (e) => e.transaccionId).values()].flatMap(
    ([primero]) =>
      primero.minutosDesdeDeteccion === null
        ? []
        : [primero.minutosDesdeDeteccion],
  );
}

function promedioONull(valores: number[]): number | null {
  return valores.length ? promedio(valores) : null;
}

const fechasDe = (eventos: EventoMetrica[]) => eventos.map((e) => e.createdAt);

/** Quién mandó a reprocesar: a esa persona se le cuenta el resultado. */
function corrector(t: TransaccionError) {
  return { usuarioId: t.corregidoPorId, usuarioNombre: t.corregidoPorNombre };
}

/** Endpoint de iFlow Studio para disparar un nodo desde afuera. */
const IFLOW_EXECUTE_URL =
  'https://api-studio.iflow21.com/api/v1/spOrchestrator/execute';

@Injectable()
export class ErroresService {
  private readonly logger = new Logger(ErroresService.name);

  constructor(private readonly repo: ErroresRepository) {}

  // ==========================================================================
  //  FLUJO 1 — SYNC (n8n manda TODOS los errores en un POST, cada 3 h)
  // ==========================================================================
  /**
   * `parcial`: los registros NO son la foto completa de las empresas (iFlow
   * manda un POST por error, en paralelo). Entonces no se marca nada como
   * "no visto" ni se dispara la alarma de desaparecidos: con un solo error por
   * llamada todo lo demás parecería desaparecido, y el updateMany sobre toda
   * la empresa bloqueaba las llamadas concurrentes hasta el timeout (500).
   */
  async sync(
    registros: SyncErrorDto[],
    empresasConsultadas: string[] = [],
    { parcial = false }: { parcial?: boolean } = {},
  ): Promise<SyncResultadoDto> {
    const empresas = new Map<string, string>();
    for (const r of registros) {
      empresas.set(r.empresa, r.empresaNombre ?? r.empresa);
    }
    const empresaCodigos = [
      ...new Set([
        ...empresasConsultadas.map((codigo) => codigo.trim()).filter(Boolean),
        ...empresas.keys(),
      ]),
    ];

    let creados = 0;
    let actualizados = 0;
    let reaparecidos = 0;
    let reprocesadosOk = 0;
    let regresiones = 0;
    let reprocesandoSinConfirmar = 0;
    let desaparecidos = 0;
    const detalleIgnorados: SyncResultadoDto['detalleIgnorados'] = [];

    await this.repo.transaction(async (tx) => {
      for (const [codigo, nombre] of empresas) {
        await this.repo.upsertEmpresa(codigo, nombre, tx);
      }

      // Todo lo de estas empresas pasa a "no visto"; abajo se re-marca lo que llegó.
      if (!parcial) await this.repo.marcarNoPresentes(empresaCodigos, tx);

      for (const r of registros) {
        let modulo: Modulo;
        try {
          modulo = parseModulo(r.modulo);
        } catch {
          detalleIgnorados.push({
            identi: r.identi,
            empresa: r.empresa,
            motivo: `Módulo no reconocido: "${r.modulo}"`,
          });
          continue;
        }

        const ahora = new Date();
        const fechaMovimiento = r.fecha ? new Date(r.fecha) : null;
        const archivoLog = extractArchivoLog(r.error);

        const existente = await this.repo.buscarPorOrigen(
          r.empresa,
          modulo,
          r.identi,
          tx,
        );

        if (!existente) {
          const creado = await this.repo.crearTransaccion(
            {
              empresa: { connect: { codigo: r.empresa } },
              modulo,
              moduloOrigen: r.modulo,
              identi: r.identi,
              cuenta: r.cuenta ?? null,
              fechaMovimiento,
              statusSoftland: r.statusSoftland,
              errorMensaje: r.error ?? null,
              archivoLog,
              fechaDeteccion: ahora,
              ultimaDeteccion: ahora,
              presenteEnUltimaSync: true,
            },
            tx,
          );
          await this.repo.crearEvento(
            {
              transaccionId: creado.id,
              tipo: 'error',
              titulo: 'Error detectado',
              detalle: `Status Softland: ${r.statusSoftland}`,
            },
            tx,
          );
          await this.registrarMetrica(creado, TipoMetrica.LLEGADA, tx);
          creados++;
          continue;
        }

        const enReproceso = existente.estadoApp === EstadoApp.REPROCESANDO;
        // Mientras no se pasó a N, el E que trae el feed es el de antes de
        // corregirlo: Softland todavía no lo reprocesó. No es un fallo.
        const yaEnviadoASoftland = existente.reprocesoNotificadoAt !== null;
        const estabaResuelto = existente.estadoApp === EstadoApp.RESUELTO;
        const esError = statusEsError(r.statusSoftland);
        const esOk = r.statusSoftland === 'S';

        const data: Prisma.TransaccionErrorUpdateInput = {
          moduloOrigen: r.modulo,
          cuenta: r.cuenta ?? null,
          fechaMovimiento,
          statusSoftland: r.statusSoftland,
          errorMensaje: r.error ?? null,
          archivoLog,
          ultimaDeteccion: ahora,
          presenteEnUltimaSync: true,
        };
        let evento: { tipo: string; titulo: string; detalle: string } | null =
          null;

        if (enReproceso && esOk) {
          data.estadoApp = EstadoApp.RESUELTO;
          data.fechaResolucion = ahora;
          data.origenCierre = OrigenCierre.MANUAL;
          evento = {
            tipo: 'reproceso',
            titulo: 'Reproceso confirmado',
            detalle: 'Softland procesó la transacción (status S).',
          };
          await this.cerrarIntentoAbierto(existente.id, 'S', tx);
          await this.registrarMetrica(existente, TipoMetrica.RESOLUCION, tx, {
            ...corrector(existente),
            origenCierre: OrigenCierre.MANUAL,
          });
          reprocesadosOk++;
        } else if (enReproceso && esError && yaEnviadoASoftland) {
          data.estadoApp = EstadoApp.REQUIERE_CORRECCION;
          evento = {
            tipo: 'error',
            titulo: 'El reproceso no resolvió el error',
            detalle: `Volvió a status ${r.statusSoftland}.`,
          };
          await this.cerrarIntentoAbierto(existente.id, r.statusSoftland, tx);
          await this.registrarMetrica(
            existente,
            TipoMetrica.FALLO_REPROCESO,
            tx,
            corrector(existente),
          );
          regresiones++;
        } else if (
          estabaResuelto &&
          esError &&
          resueltoPorReproceso(existente)
        ) {
          // Se reprocesó y Softland dio S: sigue resuelto. Sólo queda
          // constancia la primera vez que Softland lo vuelve a mostrar con error.
          if (!statusEsError(existente.statusSoftland)) {
            evento = {
              tipo: 'error',
              titulo: 'Softland lo volvió a mostrar con error',
              detalle: `Status ${r.statusSoftland}. Sigue resuelto: el reproceso ya había dado S.`,
            };
          }
          actualizados++;
        } else if (estabaResuelto && esError) {
          data.estadoApp = EstadoApp.ERROR;
          data.fechaResolucion = null;
          data.origenCierre = null;
          evento = {
            tipo: 'error',
            titulo: 'El error volvió a aparecer en Softland',
            detalle: `Status Softland: ${r.statusSoftland}`,
          };
          await this.registrarMetrica(existente, TipoMetrica.REAPARICION, tx, {
            status: r.statusSoftland,
          });
          reaparecidos++;
        } else {
          // en cola (N), excluida sin reproceso, corregido que todavía no se
          // pasó a N (sigue esperando resultado), o simple refresco de datos
          actualizados++;
        }

        await this.repo.actualizarTransaccion(existente.id, data, tx);
        if (evento) {
          await this.repo.crearEvento(
            { transaccionId: existente.id, ...evento },
            tx,
          );
        }
      }

      // Reproceso en curso cuyo error ya no figura en el feed. NO se resuelve
      // solo: desaparecer del listado de errores no prueba status S (pudo pasar
      // a N u otro estado fuera del WHERE). Es una ALARMA; la verdad la trae el
      // flujo 4 (POST /errores/resultado-reproceso) consultando el IDENTI.
      if (parcial) return;
      for (const t of await this.repo.reprocesandoDesaparecidos(
        empresaCodigos,
        tx,
      )) {
        await this.repo.actualizarTransaccion(
          t.id,
          { reprocesoDesaparecioAt: new Date() },
          tx,
        );
        await this.repo.crearEvento(
          {
            transaccionId: t.id,
            tipo: 'reproceso',
            titulo: 'El error dejó de figurar en Softland',
            detalle:
              'Sin confirmación de reproceso. Verificar el IDENTI (flujo 4).',
          },
          tx,
        );
        reprocesandoSinConfirmar++;
      }

      desaparecidos = await this.repo.contarDesaparecidos(empresaCodigos, tx);
    });

    const resultado: SyncResultadoDto = {
      recibidos: registros.length,
      empresas: empresaCodigos.length,
      creados,
      actualizados,
      reaparecidos,
      reprocesadosOk,
      regresiones,
      reprocesandoSinConfirmar,
      ignorados: detalleIgnorados.length,
      desaparecidos,
      detalleIgnorados,
      procesadoEn: new Date().toISOString(),
    };

    this.logger.log(
      `Sync: ${resultado.recibidos} recibidos · ${creados} nuevos · ${actualizados} act. · ${reaparecidos} reaparecidos · ${reprocesadosOk} reproc. OK · ${regresiones} regresiones · ${reprocesandoSinConfirmar} alarmas · ${resultado.ignorados} ignorados`,
    );

    return resultado;
  }

  // ==========================================================================
  //  FLUJO 2 — REPROCESAR (acción de la app: guarda y avisa a n8n)
  // ==========================================================================
  async solicitarReproceso(
    id: string,
    dto: SolicitarReprocesoDto,
    autorId?: string,
  ) {
    const t = await this.requerir(id);
    this.rechazarSinCae(t);
    if (t.estadoApp === EstadoApp.DESCARTADO) {
      throw new BadRequestException(
        'El error está descartado: reabrilo antes de marcarlo como corregido.',
      );
    }
    // El flujo de reproceso sólo pasa a N los E (y X en Facturación): una D
    // quedaría igual y volvería como REQUIERE_CORRECCION. Las D sólo se miran.
    if (t.statusSoftland === 'D') {
      throw new BadRequestException(
        'Las diferencias (status D) no se reprocesan desde IRIS: corregila en Softland.',
      );
    }
    const autor = await this.resolverAutor(autorId);
    const numeroIntento = t.intentos + 1;

    await this.repo.transaction(async (tx) => {
      await this.repo.actualizarTransaccion(
        id,
        {
          estadoApp: EstadoApp.REPROCESANDO,
          origenCierre: null,
          ...(autor.id
            ? { corregidoPor: { connect: { id: autor.id } } }
            : { corregidoPor: { disconnect: true } }),
          corregidoPorNombre: autor.nombre,
          fechaCorreccion: new Date(),
          reprocesoNotificadoAt: null,
          reprocesoDesaparecioAt: null,
          resultadoSolicitadoAt: null,
          intentos: { increment: 1 },
        },
        tx,
      );
      await this.repo.crearIntento(
        {
          errorId: id,
          numeroIntento,
          statusAntes: t.statusSoftland,
          usuarioId: autor.id,
          usuarioNombre: autor.nombre,
          observacion: dto.observacion ?? null,
        },
        tx,
      );
      await this.repo.crearEvento(
        {
          transaccionId: id,
          tipo: 'reproceso',
          titulo: `Reproceso solicitado (intento ${numeroIntento})`,
          detalle: [dto.observacion, `Por ${autor.nombre}`]
            .filter(Boolean)
            .join(' · '),
        },
        tx,
      );
      await this.registrarMetrica(t, TipoMetrica.CORRECCION, tx, {
        usuarioId: autor.id,
        usuarioNombre: autor.nombre,
      });
      if (dto.observacion) {
        await this.repo.crearObservacion(
          {
            transaccionId: id,
            autor: autor.nombre,
            autorIniciales: autor.iniciales,
            texto: dto.observacion,
          },
          tx,
        );
      }
    });

    const notificado = await this.notificarN8nReproceso(t);
    if (notificado) {
      await this.repo.actualizarTransaccion(id, {
        reprocesoNotificadoAt: new Date(),
      });
    }

    return { ...(await this.detalle(id)), reprocesoNotificado: notificado };
  }

  /** Lista para que n8n levante qué reprocesar (fallback del webhook). */
  async reprocesoPendientes() {
    const items = await this.repo.listar({ estadoApp: EstadoApp.REPROCESANDO });
    return items.map((t) => this.aPendiente(t));
  }

  /**
   * Flujo 4, de a uno: entre los que ya se pasaron a N, el que hace más tiempo
   * que no se consulta en Softland. Cada resultado informado (aunque sea otro
   * N) actualiza `ultimaVerificacionAt` y lo manda al final, así uno que sigue
   * en cola no tapa a los demás. Los que todavía no se mandaron quedan afuera:
   * el flujo los vería en E y los marcaría "requiere corrección" sin haberse
   * reprocesado.
   *
   * Antes que nada va el que alguien pidió con "Consultar resultado"
   * (`resultadoSolicitadoAt`): esa corrida tiene que consultar ése.
   */
  async resultadoPendiente(): Promise<ReprocesoPendienteDto> {
    const t = await this.repo.primerPendiente(
      {
        estadoApp: EstadoApp.REPROCESANDO,
        reprocesoNotificadoAt: { not: null },
      },
      [
        { resultadoSolicitadoAt: { sort: 'desc', nulls: 'last' } },
        { ultimaVerificacionAt: { sort: 'asc', nulls: 'first' } },
        { fechaCorreccion: 'asc' },
      ],
    );
    return t ? { hayPendiente: true, ...this.aPendiente(t) } : sinPendiente();
  }

  /**
   * Botón "Consultar resultado" del detalle: dispara en iFlow el flujo que
   * consulta el status en Softland y lo informa (FSOF-0004 "Enviar resultado a
   * API"; su nodo 1 es GET resultado-pendiente). Antes marca el error con
   * `resultadoSolicitadoAt` para que ese GET lo devuelva primero y la corrida
   * consulte éste y no el siguiente de la cola.
   */
  async consultarResultado(id: string) {
    const t = await this.requerir(id);
    this.rechazarSinCae(t);
    if (t.estadoApp !== EstadoApp.REPROCESANDO) {
      throw new BadRequestException(
        'Sólo se puede consultar el resultado de un error que se está reprocesando.',
      );
    }
    if (!t.reprocesoNotificadoAt) {
      throw new BadRequestException(
        'Todavía no se pasó a N en Softland: no hay resultado para consultar.',
      );
    }
    const executionKey = process.env.IFLOW_RESULTADO_EXECUTION_KEY?.trim();
    if (!executionKey) {
      throw new ServiceUnavailableException(
        'Falta configurar IFLOW_RESULTADO_EXECUTION_KEY: no se puede disparar el flujo de resultado.',
      );
    }

    await this.repo.actualizarTransaccion(id, {
      resultadoSolicitadoAt: new Date(),
    });
    const falla = await this.ejecutarIflow(executionKey, {
      empresa: t.empresaCodigo,
      modulo: t.modulo,
      identi: t.identi,
    });
    if (falla) {
      this.logger.error(`Consultar resultado de ${t.identi}: ${falla}`);
      throw new BadGatewayException(
        `No se pudo disparar el flujo de resultado en iFlow (${falla}).`,
      );
    }

    // Si iFlow corrió la cadena entera antes de responder, el detalle ya trae
    // el resultado; si no, sigue REPROCESANDO hasta que llegue.
    return this.detalle(id);
  }

  /**
   * Lo mismo pero de a uno: el pendiente más viejo (FIFO) que todavía no se
   * pasó a N. Es el que consume el flujo 2 de iFlow, que mapea campos sueltos a
   * la query y no sabe recorrer un array.
   *
   * El error sigue en REPROCESANDO hasta que llega el resultado final, así que
   * sin el filtro por `reprocesoNotificadoAt` devolvería siempre el mismo y la
   * cola no avanzaría. Nunca devuelve null: Nest lo manda como 200 sin body y
   * iFlow no lo acepta.
   */
  async reprocesoPendiente(): Promise<ReprocesoPendienteDto> {
    const t = await this.repo.primerPendiente({
      estadoApp: EstadoApp.REPROCESANDO,
      reprocesoNotificadoAt: null,
    });
    return t ? { hayPendiente: true, ...this.aPendiente(t) } : sinPendiente();
  }

  /** Forma que ve el integrador: la clave de Softland + contexto del intento. */
  private aPendiente(t: TransaccionError) {
    return {
      id: t.id,
      empresa: t.empresaCodigo,
      modulo: t.modulo,
      moduloOrigen: t.moduloOrigen,
      identi: t.identi,
      solicitadoEn: t.fechaCorreccion?.toISOString() ?? null,
      notificado: t.reprocesoNotificadoAt !== null,
      intentos: t.intentos,
    };
  }

  // ==========================================================================
  //  FLUJO 4 — VERIFICAR RESULTADO (n8n consulta Softland y lo reporta acá)
  // ==========================================================================
  async registrarResultadoReproceso(
    dto: ResultadoReprocesoDto,
  ): Promise<ResultadoReprocesoResultadoDto> {
    const modulo = parseModulo(dto.modulo);
    const t = await this.repo.buscarPorOrigen(dto.empresa, modulo, dto.identi);
    if (!t) {
      throw new NotFoundException(
        `No existe el error ${dto.empresa} / ${dto.modulo} / ${dto.identi}`,
      );
    }

    // N con ERRMSG = Softland ya lo reprocesó y volvió a fallar (deja el N y
    // escribe el error). Para la app es un E. El flujo 2 consulta el resultado
    // una sola vez, justo después de pasarlo a N, así que no se puede esperar
    // a un segundo N: el UPDATE a N vacía el ERRMSG, y si vuelve con texto es
    // un fallo nuevo.
    if (
      dto.statusSoftland === 'N' &&
      dto.error &&
      t.estadoApp === EstadoApp.REPROCESANDO
    ) {
      dto = { ...dto, statusSoftland: 'E' };
    }

    // N = Softland lo tiene en cola pero todavía no hay resultado: sigue
    // REPROCESANDO y el intento queda abierto. La primera vez se registra que
    // ya se pasó a N, para que GET reproceso-pendiente pase al siguiente.
    if (dto.statusSoftland === 'N') {
      const primeraVez =
        t.estadoApp === EstadoApp.REPROCESANDO &&
        t.reprocesoNotificadoAt === null;

      const ahora = new Date();
      if (primeraVez) {
        await this.repo.transaction(async (tx) => {
          await this.repo.actualizarTransaccion(
            t.id,
            {
              reprocesoNotificadoAt: ahora,
              ultimaVerificacionAt: ahora,
              resultadoSolicitadoAt: null,
            },
            tx,
          );
          await this.repo.crearEvento(
            {
              transaccionId: t.id,
              tipo: 'reproceso',
              titulo: 'Enviado a reprocesar en Softland',
              detalle: 'Quedó en status N. Falta el resultado del reproceso.',
            },
            tx,
          );
        });
      } else {
        // Sin evento: sólo pasa al final de la cola de GET resultado-pendiente.
        await this.repo.actualizarTransaccion(t.id, {
          ultimaVerificacionAt: ahora,
          resultadoSolicitadoAt: null,
        });
      }

      return {
        ok: true,
        estadoApp: t.estadoApp,
        statusSoftland: 'N',
        mensaje: primeraVez
          ? 'En cola en Softland (status N): ya no sale como pendiente.'
          : 'Sigue en cola (status N), sin cambios.',
      };
    }

    // Descartado a mano (p. ej. un resto de pruebas): se guarda lo que devolvió
    // Softland y se cierra el intento, pero no vuelve a la bandeja.
    if (t.estadoApp === EstadoApp.DESCARTADO) {
      await this.repo.transaction(async (tx) => {
        await this.repo.actualizarTransaccion(
          t.id,
          { statusSoftland: dto.statusSoftland, resultadoSolicitadoAt: null },
          tx,
        );
        await this.cerrarIntentoAbierto(t.id, dto.statusSoftland, tx);
        await this.repo.crearEvento(
          {
            transaccionId: t.id,
            tipo: 'reproceso',
            titulo: 'Llegó el resultado del reproceso',
            detalle: `Status ${dto.statusSoftland}. Sigue descartado.`,
          },
          tx,
        );
      });
      return {
        ok: true,
        estadoApp: t.estadoApp,
        statusSoftland: dto.statusSoftland,
        mensaje: 'Está descartado: se guardó el status sin cambiar el estado.',
      };
    }

    const esOk = dto.statusSoftland === 'S';
    const data: Prisma.TransaccionErrorUpdateInput = {
      statusSoftland: dto.statusSoftland,
      ultimaVerificacionAt: new Date(),
      resultadoSolicitadoAt: null,
    };
    let evento: { tipo: string; titulo: string; detalle: string };

    if (esOk) {
      data.estadoApp = EstadoApp.RESUELTO;
      data.fechaResolucion = new Date();
      data.origenCierre = OrigenCierre.MANUAL;
      data.reprocesoDesaparecioAt = null;
      evento = {
        tipo: 'reproceso',
        titulo: 'Reproceso confirmado',
        detalle: 'n8n verificó status S en Softland.',
      };
    } else {
      data.estadoApp = EstadoApp.REQUIERE_CORRECCION;
      data.errorMensaje = dto.error ?? t.errorMensaje;
      data.origenCierre = null;
      data.reprocesoDesaparecioAt = null;
      evento = {
        tipo: 'error',
        titulo: 'El reproceso no resolvió el error',
        detalle: `Volvió a status ${dto.statusSoftland}.`,
      };
    }

    await this.repo.transaction(async (tx) => {
      await this.repo.actualizarTransaccion(t.id, data, tx);
      await this.cerrarIntentoAbierto(t.id, dto.statusSoftland, tx);
      await this.repo.crearEvento({ transaccionId: t.id, ...evento }, tx);
      await this.registrarMetrica(
        t,
        esOk ? TipoMetrica.RESOLUCION : TipoMetrica.FALLO_REPROCESO,
        tx,
        {
          ...corrector(t),
          ...(esOk ? { origenCierre: OrigenCierre.MANUAL } : {}),
        },
      );
    });

    return {
      ok: true,
      estadoApp: esOk ? EstadoApp.RESUELTO : EstadoApp.REQUIERE_CORRECCION,
      statusSoftland: dto.statusSoftland,
      mensaje: esOk
        ? 'Marcado como RESUELTO.'
        : 'Marcado como REQUIERE_CORRECCION.',
    };
  }

  // ==========================================================================
  //  FLUJO 5 — VERIFICACIÓN PERIÓDICA (cierra lo que se arregló por afuera)
  //  En la especificación figura como "FSOF-0003 · verificación de resueltos".
  // ==========================================================================

  /**
   * Claves que el integrador tiene que consultar en Softland: errores abiertos
   * sin reproceso en curso. Sólo la clave — el detalle no hace falta para el
   * chequeo.
   *
   * `limite` corta la corrida (p. ej. 200 por vez). Como el orden es "lo menos
   * verificado primero", la corrida siguiente arranca por donde quedó ésta.
   */
  async verificacionPendientes(
    limite?: number,
  ): Promise<VerificacionPendienteDto[]> {
    const items = await this.repo.listarParaVerificar(limite);
    return items.map((t) => ({
      id: t.id,
      empresa: t.empresaCodigo,
      modulo: t.modulo,
      moduloOrigen: t.moduloOrigen,
      identi: t.identi,
      statusConocido: t.statusSoftland,
      ultimaVerificacion: t.ultimaVerificacionAt?.toISOString() ?? null,
    }));
  }

  /**
   * El integrador reporta qué status tiene hoy esa transacción en Softland.
   * Nada de esto escribe en Softland: es solo lectura del lado de las empresas.
   *
   *  - sin status (la consulta no devolvió filas) => sólo queda la marca de
   *    verificación. Que no figure NO prueba que se haya resuelto.
   *  - REPROCESANDO => no se toca: lo cierra POST /errores/resultado-reproceso.
   *  - DESCARTADO   => se guarda el status, pero no vuelve a la bandeja.
   *  - S            => se cierra con origen VERIFICACION_AUTOMATICA.
   *  - E/D/B/X      => sigue abierto; y si estaba RESUELTO, se reabre, salvo
   *                    que lo haya resuelto un reproceso con S.
   *  - N o un status desconocido => sólo la marca de verificación.
   */
  async registrarVerificacion(
    dto: VerificacionDto,
  ): Promise<VerificacionResultadoDto> {
    const modulo = parseModulo(dto.modulo);
    const t = await this.repo.buscarPorOrigen(dto.empresa, modulo, dto.identi);
    if (!t) {
      throw new NotFoundException(
        `No existe el error ${dto.empresa} / ${dto.modulo} / ${dto.identi}`,
      );
    }

    const ahora = new Date();
    const status = dto.statusSoftland ?? null;

    /** Deja constancia de que se revisó, sin tocar el estado de gestión. */
    const soloVerificar = async (
      mensaje: string,
      extra: Prisma.TransaccionErrorUpdateInput = {},
    ): Promise<VerificacionResultadoDto> => {
      await this.repo.actualizarTransaccion(t.id, {
        ultimaVerificacionAt: ahora,
        ...extra,
      });
      return {
        ok: true,
        estadoApp: t.estadoApp,
        statusSoftland: status,
        cerrado: false,
        reabierto: false,
        mensaje,
      };
    };

    if (!status) {
      return soloVerificar(
        'La consulta no devolvió filas: se registró la verificación sin cerrar el error.',
      );
    }

    if (t.estadoApp === EstadoApp.REPROCESANDO) {
      return soloVerificar(
        'Tiene un reproceso en curso: el resultado lo reporta POST /errores/resultado-reproceso.',
      );
    }

    if (t.estadoApp === EstadoApp.DESCARTADO) {
      return soloVerificar(
        'Está descartado: se guardó el status sin cambiar el estado.',
        { statusSoftland: status },
      );
    }

    if (status === 'N') {
      return soloVerificar('En cola en Softland (status N), sin cambios.', {
        statusSoftland: status,
      });
    }

    if (statusEsError(status)) {
      // Sigue fallando. Si ya estaba cerrado, se reabre: no se silencia.
      if (t.estadoApp !== EstadoApp.RESUELTO) {
        return soloVerificar(`Sigue en error (status ${status}).`, {
          statusSoftland: status,
          ...(dto.error ? { errorMensaje: dto.error } : {}),
        });
      }

      if (resueltoPorReproceso(t)) {
        return soloVerificar(
          `Figura en status ${status}, pero sigue resuelto: el reproceso ya había dado S.`,
          { statusSoftland: status },
        );
      }

      const cerradoPor =
        t.origenCierre === OrigenCierre.VERIFICACION_AUTOMATICA
          ? 'la verificación automática'
          : 'un reproceso';

      await this.repo.transaction(async (tx) => {
        await this.repo.actualizarTransaccion(
          t.id,
          {
            estadoApp: EstadoApp.ERROR,
            statusSoftland: status,
            ...(dto.error ? { errorMensaje: dto.error } : {}),
            fechaResolucion: null,
            origenCierre: null,
            ultimaVerificacionAt: ahora,
          },
          tx,
        );
        await this.repo.crearEvento(
          {
            transaccionId: t.id,
            tipo: 'error',
            titulo: 'El error volvió a fallar en Softland',
            detalle: `Estaba cerrado por ${cerradoPor} y hoy figura en status ${status}.`,
          },
          tx,
        );
        await this.registrarMetrica(t, TipoMetrica.REAPARICION, tx, {
          status,
        });
      });

      return {
        ok: true,
        estadoApp: EstadoApp.ERROR,
        statusSoftland: status,
        cerrado: false,
        reabierto: true,
        mensaje: 'Volvió a fallar: se reabrió el error.',
      };
    }

    if (status !== 'S') {
      // Un status que no conocemos no es prueba de que Softland lo procesó
      // bien; se registra y se deja abierto.
      this.logger.warn(
        `Verificación de ${dto.empresa}/${dto.identi}: status desconocido "${status}", no se cierra.`,
      );
      return soloVerificar(
        `Status desconocido ("${status}"): se registró la verificación sin cerrar el error.`,
        { statusSoftland: status },
      );
    }

    // Status S y nadie tocó el botón: se arregló por afuera => cierre automático.
    await this.repo.transaction(async (tx) => {
      await this.repo.actualizarTransaccion(
        t.id,
        {
          estadoApp: EstadoApp.RESUELTO,
          statusSoftland: status,
          fechaResolucion: ahora,
          origenCierre: OrigenCierre.VERIFICACION_AUTOMATICA,
          ultimaVerificacionAt: ahora,
        },
        tx,
      );
      await this.cerrarIntentoAbierto(t.id, status, tx);
      await this.repo.crearEvento(
        {
          transaccionId: t.id,
          tipo: 'reproceso',
          titulo: 'Resuelto fuera de la app',
          detalle:
            'La verificación automática encontró status S en Softland. No se pidió el reproceso desde el tablero.',
        },
        tx,
      );
      await this.registrarMetrica(t, TipoMetrica.RESOLUCION, tx, {
        origenCierre: OrigenCierre.VERIFICACION_AUTOMATICA,
      });
    });

    return {
      ok: true,
      estadoApp: EstadoApp.RESUELTO,
      statusSoftland: status,
      cerrado: true,
      reabierto: false,
      mensaje: 'Resuelto en Softland: se cerró por verificación automática.',
    };
  }

  // ==========================================================================
  //  LECTURA (la consume el front)
  // ==========================================================================

  /** Bandeja plana: lista de errores (tipo `ErrorTransaccion` del front). */
  async listar(query: QueryErroresDto): Promise<ErrorTransaccionDto[]> {
    const items = await this.repo.listar(this.buildWhere(query));
    return items.map(toErrorTransaccion);
  }

  /** Errores separados por empresa y, dentro de cada una, por módulo. */
  async agrupadoPorEmpresa(query: QueryErroresDto) {
    const items = await this.repo.listar(this.buildWhere(query));

    const porEmpresa = new Map<
      string,
      {
        empresa: { id: string; nombre: string };
        modulos: Map<Modulo, ErrorTransaccionDto[]>;
      }
    >();

    for (const t of items) {
      if (!porEmpresa.has(t.empresaCodigo)) {
        porEmpresa.set(t.empresaCodigo, {
          empresa: {
            id: t.empresaCodigo,
            nombre: t.empresa?.nombre ?? t.empresaCodigo,
          },
          modulos: new Map(),
        });
      }
      const grupo = porEmpresa.get(t.empresaCodigo)!;
      const lista = grupo.modulos.get(t.modulo) ?? [];
      lista.push(toErrorTransaccion(t));
      grupo.modulos.set(t.modulo, lista);
    }

    return [...porEmpresa.values()]
      .map((grupo) => {
        const totalesPorModulo = Object.fromEntries(
          ORDEN_MODULOS.map((m) => [m, grupo.modulos.get(m)?.length ?? 0]),
        ) as Record<Modulo, number>;

        return {
          empresa: grupo.empresa,
          totalErrores: [...grupo.modulos.values()].reduce(
            (acc, l) => acc + l.length,
            0,
          ),
          totalesPorModulo,
          modulos: ORDEN_MODULOS.filter((m) => grupo.modulos.has(m)).map(
            (m) => ({
              modulo: m,
              label: MODULO_LABEL[m],
              totalErrores: grupo.modulos.get(m)!.length,
              errores: grupo.modulos.get(m)!,
            }),
          ),
        };
      })
      .sort((a, b) => a.empresa.nombre.localeCompare(b.empresa.nombre));
  }

  async detalle(id: string) {
    const t = await this.repo.obtener(id);
    if (!t) throw new NotFoundException(`No existe el error ${id}`);
    return {
      ...toErrorTransaccion(t),
      observaciones: t.observaciones.map((o) => ({
        id: o.id,
        autor: o.autor,
        iniciales: o.autorIniciales,
        hace: o.createdAt.toISOString(),
        texto: o.texto,
      })),
      trazabilidad: t.eventos.map((e) => ({
        id: e.id,
        hora: e.createdAt.toISOString(),
        titulo: e.titulo,
        detalle: e.detalle ?? '',
        tipo: e.tipo,
      })),
      // `intentos` (número) viene de toErrorTransaccion; acá el detalle de cada uno:
      intentosReproceso: t.intentosReproceso.map((i) => ({
        id: i.id,
        numeroIntento: i.numeroIntento,
        statusAntes: i.statusAntes,
        statusDespues: i.statusDespues,
        usuarioId: i.usuarioId,
        usuario: i.usuarioNombre,
        observacion: i.observacion,
        fecha: i.createdAt.toISOString(),
        cerradoAt: i.cerradoAt ? i.cerradoAt.toISOString() : null,
      })),
    };
  }

  async empresas(): Promise<{ id: string; nombre: string }[]> {
    const empresas = await this.repo.listarEmpresasConErrores();
    return empresas.map((e) => ({ id: e.codigo, nombre: e.nombre }));
  }

  /** Lo que se llevaría `borrarEmpresa`, para revisarlo antes de borrar. */
  async resumenEmpresa(codigo: string) {
    const empresa = await this.repo.buscarEmpresa(codigo);
    if (!empresa)
      throw new NotFoundException(`No existe la empresa ${codigo}.`);
    const errores = await this.repo.contar({ empresaCodigo: codigo });
    return { codigo: empresa.codigo, nombre: empresa.nombre, errores };
  }

  /**
   * Borra una empresa con todos sus errores (y en cascada sus observaciones,
   * intentos y trazabilidad). Es para empresas de prueba que entraron por el
   * sync: si el integrador la vuelve a mandar, se crea de nuevo, así que
   * primero hay que excluirla en el flujo.
   */
  async borrarEmpresa(codigo: string) {
    const empresa = await this.repo.buscarEmpresa(codigo);
    if (!empresa)
      throw new NotFoundException(`No existe la empresa ${codigo}.`);
    const erroresBorrados = await this.repo.transaction(async (tx) => {
      const { count } = await this.repo.borrarErroresDeEmpresa(codigo, tx);
      await this.repo.borrarEmpresa(codigo, tx);
      return count;
    });
    this.logger.warn(
      `Empresa ${codigo} (${empresa.nombre}) borrada con ${erroresBorrados} errores.`,
    );
    return { codigo, nombre: empresa.nombre, erroresBorrados };
  }

  // ==========================================================================
  //  MUTACIONES (desde la app: se guardan en la DB, no vienen de n8n)
  // ==========================================================================

  /**
   * Errores que requieren atención inmediata (tabla del dashboard):
   * abiertos sin responsable o abiertos hace más de 2 horas.
   */
  async prioritarios(): Promise<ErrorTransaccionDto[]> {
    const items = await this.repo.prioritarios();
    return items.map(toErrorTransaccion);
  }

  /**
   * Historial de los últimos `dias` días: contadores del período, los errores
   * resueltos o corregidos (con el gráfico por día) y los eventos de
   * trazabilidad agrupados por día.
   */
  async historial(dias = 7): Promise<HistorialResumenDto> {
    const desde = inicioPeriodo(dias);

    const [
      eventos,
      resueltos,
      reprocesos,
      observaciones,
      reasignaciones,
      cerrados,
    ] = await Promise.all([
      // Con períodos largos hay más eventos: se sube el tope para no cortar.
      this.repo.eventosDesde(desde, Math.min(2000, Math.max(300, dias * 60))),
      this.repo.contar({
        estadoApp: EstadoApp.RESUELTO,
        fechaResolucion: { gte: desde },
      }),
      this.repo.contarIntentos({ createdAt: { gte: desde } }),
      this.repo.contarObservaciones({ createdAt: { gte: desde } }),
      this.repo.contarEventos({
        tipo: 'asignacion',
        createdAt: { gte: desde },
      }),
      this.repo.cierresDesde(desde),
    ]);

    const cierres = ordenarCierres(
      cerrados.map((t) => toErrorCierre(t, desde)),
    );
    const corregidos = fechasDeCorreccion(cerrados, desde);

    const porDia = new Map<string, HistorialDiaDto>();

    for (const e of eventos) {
      const clave = claveDia(e.createdAt);
      if (!porDia.has(clave)) {
        porDia.set(clave, {
          id: clave,
          etiqueta: etiquetaDia(e.createdAt),
          fecha: formatoFecha(e.createdAt),
          eventos: [],
        });
      }
      porDia.get(clave)!.eventos.push({
        id: e.id,
        hora: e.createdAt.toISOString(),
        tipo: e.tipo,
        titulo: e.titulo,
        detalle: e.detalle ?? '',
        transaccionId: e.transaccionId,
        codigo: e.transaccion.identi,
        empresa: e.transaccion.empresa?.nombre ?? e.transaccion.empresaCodigo,
      });
    }

    return {
      periodo: etiquetaPeriodo(dias),
      desde: desde.toISOString(),
      resueltos,
      reprocesos,
      observaciones,
      reasignaciones,
      corregidos: corregidos.length,
      tiempoPromedioResolucionMinutos: promedioResolucion(cierres),
      cierres,
      serie: armarSerie(desde, {
        resueltos: fechasDeResolucion(cierres),
        corregidos,
      }),
      dias: [...porDia.values()],
    };
  }

  /**
   * "Mi espacio": lo asignado al usuario, lo que corrigió en el período y sus
   * métricas. Lo que cerró la verificación automática no cuenta como propio
   * aunque el usuario lo haya mandado a reprocesar antes.
   */
  async miEspacio(usuarioId: string, dias = 30): Promise<MiEspacioDto> {
    const desde = inicioPeriodo(dias);

    const [abiertos, cerrados, intentos] = await Promise.all([
      this.repo.listar({
        responsableId: usuarioId,
        estadoApp: { in: ESTADOS_ABIERTOS },
      }),
      this.repo.cierresDesde(desde, { corregidoPorId: usuarioId }),
      this.repo.intentosDeUsuario(usuarioId, desde),
    ]);

    // `listar` trae el más nuevo primero; acá importa el que más espera.
    const asignados = abiertos.map(toErrorTransaccion).reverse();
    const propios = cerrados.filter(
      (t) => toErrorCierre(t, desde).cerradoPor !== null,
    );
    const corregidos = ordenarCierres(
      propios.map((t) => toErrorCierre(t, desde)),
    );
    const resueltos = corregidos.filter((c) => c.tipoCierre === 'resuelto');
    const fechasCorreccion = fechasDeCorreccion(propios, desde);

    const conResultado = intentos.filter((i) => i.cerradoAt !== null);
    const exitosos = conResultado.filter((i) => i.statusDespues === 'S');
    const masViejo = asignados[0];

    return {
      periodo: etiquetaPeriodo(dias),
      desde: desde.toISOString(),
      metricas: {
        asignados: asignados.length,
        asignadoMasViejoMinutos: masViejo
          ? Math.round(
              (Date.now() - new Date(masViejo.abiertoDesde).getTime()) / 60000,
            )
          : null,
        corregidos: fechasCorreccion.length,
        resueltos: resueltos.length,
        esperandoResultado: intentos.length - conResultado.length,
        fallidos: conResultado.length - exitosos.length,
        efectividad: conResultado.length
          ? Math.round((exitosos.length * 100) / conResultado.length)
          : null,
        tiempoPromedioResolucionMinutos: promedioResolucion(resueltos),
      },
      asignados,
      corregidos,
      porModulo: ORDEN_MODULOS.map((modulo) => ({
        modulo,
        label: MODULO_LABEL[modulo],
        asignados: asignados.filter((t) => t.moduloCodigo === modulo).length,
        corregidos: corregidos.filter((c) => c.moduloCodigo === modulo).length,
      })),
      serie: armarSerie(desde, {
        resueltos: fechasDeResolucion(resueltos),
        corregidos: fechasCorreccion,
      }),
    };
  }

  /**
   * Métricas del período a partir de los hitos (`EventoMetrica`): cuánto
   * llegó, se asignó, se corrigió y se resolvió, contra el período anterior
   * del mismo largo. Los tiempos cuentan sólo la primera asignación y la
   * primera corrección de cada error: las reasignaciones no los inflan.
   */
  async metricas(dias = 30): Promise<MetricasDto> {
    const desde = inicioPeriodo(dias);
    const desdeAnterior = new Date(desde);
    desdeAnterior.setDate(desdeAnterior.getDate() - dias);
    const abiertoWhere: Prisma.TransaccionErrorWhereInput = {
      estadoApp: { in: ESTADOS_ABIERTOS },
      statusSoftland: { notIn: STATUS_FUERA_DE_CONTADORES },
    };

    const [
      todos,
      todosAnteriores,
      empresas,
      abiertos,
      sinResponsable,
      reprocesando,
      diferenciasAbiertas,
      excluidasAbiertas,
    ] = await Promise.all([
      this.repo.metricasEntre(desde),
      this.repo.metricasEntre(desdeAnterior, desde),
      this.repo.listarEmpresas(),
      this.repo.contar(abiertoWhere),
      this.repo.contar({ ...abiertoWhere, responsableId: null }),
      this.repo.contar({ estadoApp: EstadoApp.REPROCESANDO }),
      this.repo.contar({
        estadoApp: { in: ESTADOS_ABIERTOS },
        statusSoftland: 'D',
      }),
      this.repo.contar({
        estadoApp: { in: ESTADOS_ABIERTOS },
        statusSoftland: 'X',
      }),
    ]);

    // El rendimiento se mide con los errores; las diferencias (D) y las
    // excluidas (X) se informan aparte, sin mezclarse.
    const esError = (e: EventoMetrica) => e.clase === ClaseMetrica.ERROR;
    const eventos = todos.filter(esError);
    const eventosAnteriores = todosAnteriores.filter(esError);
    const aparte = (clase: ClaseMetrica, abiertas: number) => {
      const lista = todos.filter((e) => e.clase === clase);
      return {
        llegadas: lista.filter((e) => e.tipo === TipoMetrica.LLEGADA).length,
        resoluciones: lista.filter((e) => e.tipo === TipoMetrica.RESOLUCION)
          .length,
        abiertas,
      };
    };

    const de = (tipo: TipoMetrica) => eventos.filter((e) => e.tipo === tipo);
    const resolucionesManuales = de(TipoMetrica.RESOLUCION).filter(
      (e) => e.origenCierre === OrigenCierre.MANUAL,
    ).length;
    const fallos = de(TipoMetrica.FALLO_REPROCESO).length;
    const nombreEmpresa = new Map(empresas.map((e) => [e.codigo, e.nombre]));

    const grupo = (id: string, label: string, lista: EventoMetrica[]) => ({
      id,
      label,
      llegadas: lista.filter((e) => e.tipo === TipoMetrica.LLEGADA).length,
      resoluciones: lista.filter((e) => e.tipo === TipoMetrica.RESOLUCION)
        .length,
    });

    const porEmpresa = [...agrupar(eventos, (e) => e.empresaCodigo)]
      .map(([codigo, lista]) =>
        grupo(codigo, nombreEmpresa.get(codigo) ?? codigo, lista),
      )
      .sort(
        (a, b) => b.llegadas - a.llegadas || b.resoluciones - a.resoluciones,
      )
      .slice(0, 6);

    // A cada persona se le cuenta lo que se le asignó, lo que corrigió y los
    // reprocesos suyos que terminaron en S.
    const porPersona = [
      ...agrupar(
        eventos.filter((e) => e.usuarioId),
        (e) => e.usuarioId!,
      ),
    ]
      .map(([usuarioId, lista]) => ({
        usuarioId,
        nombre: lista[lista.length - 1].usuarioNombre ?? 'Sin nombre',
        asignaciones: lista.filter((e) => e.tipo === TipoMetrica.ASIGNACION)
          .length,
        correcciones: lista.filter((e) => e.tipo === TipoMetrica.CORRECCION)
          .length,
        resoluciones: lista.filter((e) => e.tipo === TipoMetrica.RESOLUCION)
          .length,
      }))
      .filter((p) => p.asignaciones + p.correcciones + p.resoluciones > 0)
      .sort(
        (a, b) =>
          b.correcciones +
          b.resoluciones +
          b.asignaciones -
          (a.correcciones + a.resoluciones + a.asignaciones),
      );

    return {
      periodo: etiquetaPeriodo(dias),
      desde: desde.toISOString(),
      totales: totalesMetricas(eventos),
      anteriores: totalesMetricas(eventosAnteriores),
      tiempos: {
        asignacion: promedioONull(primerosMinutos(de(TipoMetrica.ASIGNACION))),
        correccion: promedioONull(primerosMinutos(de(TipoMetrica.CORRECCION))),
        resolucion: promedioONull(
          de(TipoMetrica.RESOLUCION).flatMap((e) =>
            e.minutosDesdeDeteccion === null ? [] : [e.minutosDesdeDeteccion],
          ),
        ),
      },
      efectividad:
        resolucionesManuales + fallos
          ? Math.round(
              (resolucionesManuales * 100) / (resolucionesManuales + fallos),
            )
          : null,
      serie: armarSerie(desde, {
        llegadas: fechasDe(de(TipoMetrica.LLEGADA)),
        asignaciones: fechasDe(de(TipoMetrica.ASIGNACION)),
        correcciones: fechasDe(de(TipoMetrica.CORRECCION)),
        resoluciones: fechasDe(de(TipoMetrica.RESOLUCION)),
      }),
      porModulo: ORDEN_MODULOS.map((modulo) =>
        grupo(
          modulo,
          MODULO_LABEL[modulo],
          eventos.filter((e) => e.modulo === modulo),
        ),
      ),
      porEmpresa,
      porPersona,
      ahora: { abiertos, sinResponsable, reprocesando },
      aparte: {
        diferencias: aparte(ClaseMetrica.DIFERENCIA, diferenciasAbiertas),
        excluidas: aparte(ClaseMetrica.EXCLUIDA, excluidasAbiertas),
      },
    };
  }

  async asignar(id: string, dto: AsignarDto, autorId?: string) {
    const t = await this.requerir(id);
    const autor = await this.resolverAutor(autorId);
    const responsable = dto.responsableId
      ? await this.repo.buscarUsuario(dto.responsableId)
      : null;
    if (dto.responsableId && !responsable) {
      throw new NotFoundException(`No existe el usuario ${dto.responsableId}`);
    }

    const nuevoResponsable =
      responsable !== null && responsable.id !== t.responsableId;

    await this.repo.transaction(async (tx) => {
      await this.repo.actualizarTransaccion(
        id,
        {
          responsable: responsable
            ? { connect: { id: responsable.id } }
            : { disconnect: true },
          ...(responsable && t.estadoApp === EstadoApp.ERROR
            ? { estadoApp: EstadoApp.ASIGNADO }
            : {}),
          ...(!responsable && t.estadoApp === EstadoApp.ASIGNADO
            ? { estadoApp: EstadoApp.ERROR }
            : {}),
        },
        tx,
      );
      await this.repo.crearEvento(
        {
          transaccionId: id,
          tipo: 'asignacion',
          titulo: responsable
            ? `Asignado a ${responsable.nombre}`
            : 'Se quitó el responsable',
          detalle: `Por ${autor.nombre}`,
        },
        tx,
      );
      if (responsable && nuevoResponsable) {
        await this.registrarMetrica(t, TipoMetrica.ASIGNACION, tx, {
          usuarioId: responsable.id,
          usuarioNombre: responsable.nombre,
        });
      }
    });

    return this.detalle(id);
  }

  async cambiarEstado(id: string, dto: CambiarEstadoDto, autorId?: string) {
    const t = await this.requerir(id);

    // Un sin CAE se marca como corregido a mano: sólo cambia el estado en
    // IRIS, no se reprocesa ni se toca nada en Softland.
    if (
      dto.estado === EstadoApp.RESUELTO &&
      t.tipo === TipoTransaccion.SIN_CAE
    ) {
      return this.marcarSinCaeCorregido(t, dto, autorId);
    }

    if (resueltoPorReproceso(t)) {
      throw new BadRequestException(
        'Se resolvió con un reproceso que Softland confirmó (status S): no se puede reabrir.',
      );
    }

    if (!ESTADOS_MANUALES.includes(dto.estado)) {
      throw new BadRequestException(
        `El estado ${dto.estado} lo controla el flujo de reproceso, no se setea a mano. ` +
          `Manuales: ${ESTADOS_MANUALES.join(', ')}.`,
      );
    }

    const autor = await this.resolverAutor(autorId);

    const data: Prisma.TransaccionErrorUpdateInput = { estadoApp: dto.estado };
    // Reabrir un RESUELTO a mano (p. ej. a EN_PROGRESO) limpia la resolución.
    if (t.estadoApp === EstadoApp.RESUELTO) {
      data.fechaResolucion = null;
      data.origenCierre = null;
    }
    const reabre =
      t.estadoApp === EstadoApp.DESCARTADO &&
      dto.estado !== EstadoApp.DESCARTADO;

    await this.repo.transaction(async (tx) => {
      await this.repo.actualizarTransaccion(id, data, tx);
      await this.repo.crearEvento(
        {
          transaccionId: id,
          tipo: tipoEventoPorEstado(dto.estado),
          titulo: `${reabre ? 'Reabierto' : 'Estado'}: ${ESTADO_LABEL[dto.estado]}`,
          detalle: [dto.nota, `Por ${autor.nombre}`]
            .filter(Boolean)
            .join(' · '),
        },
        tx,
      );
      if (
        dto.estado === EstadoApp.DESCARTADO &&
        t.estadoApp !== EstadoApp.DESCARTADO
      ) {
        await this.registrarMetrica(t, TipoMetrica.DESCARTE, tx, {
          usuarioId: autor.id,
          usuarioNombre: autor.nombre,
        });
      }
    });

    return this.detalle(id);
  }

  /**
   * Cierre manual de un sin CAE. Queda RESUELTO con origen MANUAL y el sync
   * no lo reabre aunque Softland lo siga mostrando sin CAE: quien lo marcó ya
   * decidió que está resuelto. Se puede reabrir desde la app.
   */
  private async marcarSinCaeCorregido(
    t: TransaccionError,
    dto: CambiarEstadoDto,
    autorId?: string,
  ) {
    if (t.estadoApp === EstadoApp.RESUELTO) return this.detalle(t.id);
    const autor = await this.resolverAutor(autorId);
    const ahora = new Date();

    await this.repo.transaction(async (tx) => {
      await this.repo.actualizarTransaccion(
        t.id,
        {
          estadoApp: EstadoApp.RESUELTO,
          fechaResolucion: ahora,
          origenCierre: OrigenCierre.MANUAL,
          fechaCorreccion: ahora,
          ...(autor.id
            ? { corregidoPor: { connect: { id: autor.id } } }
            : { corregidoPor: { disconnect: true } }),
          corregidoPorNombre: autor.nombre,
        },
        tx,
      );
      await this.repo.crearEvento(
        {
          transaccionId: t.id,
          tipo: 'reproceso',
          titulo: 'Marcado como corregido',
          detalle: [
            dto.nota,
            `Por ${autor.nombre}`,
            'Sólo se cerró en IRIS: no se tocó Softland',
          ]
            .filter(Boolean)
            .join(' · '),
        },
        tx,
      );
    });

    return this.detalle(t.id);
  }

  async agregarObservacion(
    id: string,
    dto: CrearObservacionDto,
    autorId?: string,
  ) {
    await this.requerir(id);
    const autor = await this.resolverAutor(autorId);

    await this.repo.transaction(async (tx) => {
      await this.repo.crearObservacion(
        {
          transaccionId: id,
          autor: autor.nombre,
          autorIniciales: autor.iniciales,
          texto: dto.texto,
        },
        tx,
      );
      await this.repo.crearEvento(
        {
          transaccionId: id,
          tipo: 'observacion',
          titulo: 'Observación agregada',
          detalle: `Por ${autor.nombre}`,
        },
        tx,
      );
    });

    return this.detalle(id);
  }

  // ==========================================================================
  //  SIN CAE — comprobantes de VTRMVH sin CAE de ARCA (workflow de Studio)
  // ==========================================================================
  /**
   * Upsert por (empresa, "CODFOR NROFOR"). Un comprobante se cierra sólo
   * cuando llega con `nroCae`, nunca porque dejó de venir: la consulta de
   * Studio tiene una ventana de días y un comprobante puede salir de ella sin
   * haber obtenido el CAE. Si es la foto completa (`parcial` = false), los
   * abiertos que no vinieron quedan con `presenteEnUltimaSync` = false, que la
   * pantalla muestra como "Ya no figura en Softland".
   */
  async syncCae(
    comprobantes: SyncCaeComprobanteDto[],
    empresasConsultadas: string[] = [],
    { parcial = false }: { parcial?: boolean } = {},
  ): Promise<SyncCaeResultadoDto> {
    // El nombre sólo se actualiza si viene: sin él, una empresa que ya existe
    // (la crea el sync de errores) conserva el suyo en vez de pasar a llamarse
    // como su código. Sólo hace falta para los sin CAE: los que ya traen CAE
    // sirven para cerrar y no deben dar de alta una empresa.
    const empresas = new Map<string, string | null>();
    for (const c of comprobantes) {
      if (!c.nroCae) empresas.set(c.empresa, c.empresaNombre ?? null);
    }
    const empresaCodigos = [
      ...new Set([
        ...empresasConsultadas.map((codigo) => codigo.trim()).filter(Boolean),
        ...empresas.keys(),
      ]),
    ];

    let creados = 0;
    let actualizados = 0;
    let cerrados = 0;
    let ignorados = 0;

    await this.repo.transaction(async (tx) => {
      for (const [codigo, nombre] of empresas) {
        await this.repo.asegurarEmpresa(codigo, nombre, tx);
      }
      if (!parcial) await this.repo.marcarSinCaeNoPresentes(empresaCodigos, tx);

      for (const c of comprobantes) {
        const ahora = new Date();
        const identi = identiSinCae(c.codfor, c.nrofor);
        const existente = await this.repo.buscarSinCae(c.empresa, identi, tx);
        const datos = {
          fechaMovimiento: fechaDia(c.fechaComprobante),
          errorMensaje: c.mensajeArca ?? null,
          claseCae: claseCae(c.codfor),
          fechaAltaSoftland: fechaSql(c.fechaAlta),
          usuarioAltaSoftland: c.usuario ?? null,
          ultimoEnvioArca: fechaSql(c.ultimoEnvio),
          ultimoAutorizadoNro: c.ultimoAutorizadoNro ?? null,
          ultimoAutorizadoFecha: fechaDia(c.ultimoAutorizadoFecha),
          ultimaDeteccion: ahora,
          presenteEnUltimaSync: true,
        };

        if (!existente) {
          // Ya tiene CAE y IRIS nunca lo vio sin él: no hay nada que seguir.
          if (c.nroCae) {
            ignorados++;
            continue;
          }
          const creado = await this.repo.crearTransaccion(
            {
              ...datos,
              tipo: TipoTransaccion.SIN_CAE,
              empresa: { connect: { codigo: c.empresa } },
              modulo: Modulo.FACTURACION,
              moduloOrigen: 'Sin CAE',
              identi,
              statusSoftland: 'SIN_CAE',
              fechaDeteccion: ahora,
            },
            tx,
          );
          await this.repo.crearEvento(
            {
              transaccionId: creado.id,
              tipo: 'error',
              titulo: 'Comprobante sin CAE',
              detalle: c.usuario
                ? `Cargado en Softland por ${c.usuario}.`
                : 'Llegó desde Softland sin CAE.',
            },
            tx,
          );
          creados++;
          continue;
        }

        const abierto = ESTADOS_ABIERTOS.includes(existente.estadoApp);
        if (c.nroCae) {
          await this.repo.actualizarTransaccion(
            existente.id,
            {
              ...datos,
              nroCae: c.nroCae,
              statusSoftland: 'CAE',
              ...(abierto
                ? {
                    estadoApp: EstadoApp.RESUELTO,
                    fechaResolucion: ahora,
                    origenCierre: OrigenCierre.VERIFICACION_AUTOMATICA,
                  }
                : {}),
            },
            tx,
          );
          if (abierto) {
            await this.repo.crearEvento(
              {
                transaccionId: existente.id,
                tipo: 'reproceso',
                titulo: 'Obtuvo CAE',
                detalle: `CAE ${c.nroCae}. Se cerró solo.`,
              },
              tx,
            );
            cerrados++;
          } else {
            actualizados++;
          }
          continue;
        }

        // Sigue sin CAE. Si estaba cerrado con CAE, se reabre; si alguien lo
        // marcó como corregido a mano (o lo descartó), queda como está.
        const reabrir =
          existente.estadoApp === EstadoApp.RESUELTO &&
          existente.origenCierre !== OrigenCierre.MANUAL;
        await this.repo.actualizarTransaccion(
          existente.id,
          {
            ...datos,
            nroCae: null,
            statusSoftland: 'SIN_CAE',
            ...(reabrir
              ? {
                  estadoApp: EstadoApp.ERROR,
                  fechaResolucion: null,
                  origenCierre: null,
                }
              : {}),
          },
          tx,
        );
        if (reabrir) {
          await this.repo.crearEvento(
            {
              transaccionId: existente.id,
              tipo: 'error',
              titulo: 'Volvió a figurar sin CAE',
              detalle: 'Estaba cerrado y Softland lo muestra otra vez sin CAE.',
            },
            tx,
          );
        }
        actualizados++;
      }
    });

    const yaNoFiguran = parcial
      ? 0
      : await this.repo.contarSinCae({
          empresaCodigo: { in: empresaCodigos },
          estadoApp: { in: ESTADOS_ABIERTOS },
          presenteEnUltimaSync: false,
        });

    this.logger.log(
      `Sync sin CAE: ${comprobantes.length} recibidos · ${creados} nuevos · ${actualizados} act. · ${cerrados} cerrados · ${ignorados} ignorados · ${yaNoFiguran} ya no figuran`,
    );

    return {
      recibidos: comprobantes.length,
      creados,
      actualizados,
      cerrados,
      ignorados,
      yaNoFiguran,
      procesadoEn: new Date().toISOString(),
    };
  }

  /**
   * Lista de la pantalla Sin CAE: los que traban un punto de venta primero y
   * después los que llevan más días. Los indicadores cuentan sólo abiertos.
   */
  async sinCae(soloAbiertos = true): Promise<SinCaeListaDto> {
    const items = (
      await this.repo.listarSinCae(
        soloAbiertos ? { estadoApp: { in: ESTADOS_ABIERTOS } } : {},
      )
    )
      .map(toErrorTransaccion)
      .sort(
        (a, b) =>
          Number(b.sinCae!.trabaPv) - Number(a.sinCae!.trabaPv) ||
          b.sinCae!.diasSinCae - a.sinCae!.diasSinCae,
      );
    const abiertos = items.filter((i) => ESTADOS_ABIERTOS.includes(i.estado));
    return {
      items,
      indicadores: {
        total: abiertos.length,
        trabanPv: abiertos.filter((i) => i.sinCae!.trabaPv).length,
        masDe2Dias: abiertos.filter((i) => i.sinCae!.diasSinCae > 2).length,
        sinAsignar: abiertos.filter((i) => i.responsableId === null).length,
      },
    };
  }

  /** El contador del menú: los abiertos y cuántos traban un punto de venta. */
  async resumenSinCae(): Promise<{ abiertos: number; trabanPv: number }> {
    const { indicadores } = await this.sinCae(true);
    return { abiertos: indicadores.total, trabanPv: indicadores.trabanPv };
  }

  // ==========================================================================
  //  DASHBOARD
  // ==========================================================================
  async dashboard() {
    const abiertoWhere: Prisma.TransaccionErrorWhereInput = {
      estadoApp: { in: ESTADOS_ABIERTOS },
    };
    // Status X (excluida) y D (diferencia) no son errores a resolver, así que
    // no inflan los indicadores y se informan aparte.
    const erroresWhere: Prisma.TransaccionErrorWhereInput = {
      ...abiertoWhere,
      statusSoftland: { notIn: STATUS_FUERA_DE_CONTADORES },
    };
    const hace24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const inicioHoy = new Date();
    inicioHoy.setHours(0, 0, 0, 0);

    const [
      porEstado,
      erroresAbiertos,
      sinResponsable,
      nuevos24h,
      excluidasAbiertas,
      diferenciasAbiertas,
      resueltosHoy,
      resueltosPromedio,
    ] = await Promise.all([
      this.repo.contarPorEstado(),
      this.repo.contar(erroresWhere),
      this.repo.contar({ ...erroresWhere, responsableId: null }),
      this.repo.contar({ ...erroresWhere, fechaDeteccion: { gte: hace24h } }),
      this.repo.contar({ ...abiertoWhere, statusSoftland: 'X' }),
      this.repo.contar({ ...abiertoWhere, statusSoftland: 'D' }),
      this.repo.resueltosDesde(inicioHoy),
      this.repo.resueltosParaPromedio(),
    ]);

    const conteo = (estado: EstadoApp) =>
      porEstado.find((p) => p.estadoApp === estado)?._count._all ?? 0;

    const promedioMin = resueltosPromedio.length
      ? Math.round(
          resueltosPromedio.reduce(
            (acc, r) =>
              acc +
              (r.fechaResolucion!.getTime() - r.fechaDeteccion.getTime()) /
                60000,
            0,
          ) / resueltosPromedio.length,
        )
      : 0;

    return {
      erroresAbiertos,
      erroresAbiertosDelta: nuevos24h,
      excluidasAbiertas,
      diferenciasAbiertas,
      pendientesReproceso: conteo(EstadoApp.REPROCESANDO),
      resueltosHoy: resueltosHoy.length,
      resueltosHoyDelta: 0,
      sinResponsable,
      tiempoPromedioResolucionMinutos: promedioMin,
      tiempoPromedioResolucionDeltaMinutos: 0,
      bandejaPendientes: sinResponsable,
    };
  }

  // ==========================================================================

  /**
   * Deja un hito para la pantalla de Métricas, en la misma transacción. La
   * clase sale del status que tenía la transacción (o de `extra.status` si el
   * hito es por un status nuevo, como una reaparición).
   */
  private registrarMetrica(
    t: Pick<
      TransaccionError,
      | 'id'
      | 'empresaCodigo'
      | 'modulo'
      | 'fechaDeteccion'
      | 'statusSoftland'
      | 'tipo'
    >,
    tipo: TipoMetrica,
    tx: Prisma.TransactionClient,
    extra: {
      usuarioId?: string | null;
      usuarioNombre?: string | null;
      origenCierre?: OrigenCierre;
      status?: string;
    } = {},
  ) {
    // Rendimiento y Objetivos miden la bandeja de errores: los sin CAE no
    // dejan hitos.
    if (t.tipo === TipoTransaccion.SIN_CAE) return Promise.resolve(null);
    const ahora = new Date();
    return this.repo.crearMetrica(
      {
        tipo,
        clase: claseMetrica(extra.status ?? t.statusSoftland),
        transaccionId: t.id,
        empresaCodigo: t.empresaCodigo,
        modulo: t.modulo,
        usuarioId: extra.usuarioId ?? null,
        usuarioNombre: extra.usuarioNombre ?? null,
        origenCierre: extra.origenCierre ?? null,
        minutosDesdeDeteccion: minutosEntre(t.fechaDeteccion, ahora),
        createdAt: ahora,
      },
      tx,
    );
  }

  private async cerrarIntentoAbierto(
    errorId: string,
    statusDespues: string,
    tx: Prisma.TransactionClient,
  ) {
    const intento = await this.repo.intentoAbierto(errorId, tx);
    if (intento) {
      await this.repo.cerrarIntento(
        intento.id,
        { statusDespues, cerradoAt: new Date() },
        tx,
      );
    }
  }

  /**
   * Avisa al integrador que hay un reproceso. Con IFLOW_REPROCESO_EXECUTION_KEY
   * dispara directamente el flujo de iFlow Studio (POST a
   * /api/v1/spOrchestrator/execute con el código del primer nodo, que pasa a N,
   * consulta el resultado y lo informa). Sin ella manda el body histórico.
   */
  private async notificarN8nReproceso(t: TransaccionError): Promise<boolean> {
    const url = process.env.N8N_REPROCESO_WEBHOOK_URL?.trim();
    if (!url) {
      this.logger.warn(
        'N8N_REPROCESO_WEBHOOK_URL no configurada: el reproceso queda para que el integrador lo levante por GET /errores/integracion/reproceso-pendientes.',
      );
      return false;
    }
    const executionKey = process.env.IFLOW_REPROCESO_EXECUTION_KEY?.trim();
    // Token Bearer de un "Usuario API" de iFlow (rol API_EXECUTOR). Sin él,
    // spOrchestrator/execute responde 403.
    const iflowToken = process.env.IFLOW_API_TOKEN?.trim();
    const apiKey = process.env.INGEST_API_KEY?.trim();
    // `modulo` va como el código del enum (FACTURACION...), igual que lo
    // devolvía GET reproceso-pendiente, que es lo que el SQL del flujo espera.
    const body = executionKey
      ? {
          executionKey,
          parameters: {
            empresa: t.empresaCodigo,
            modulo: t.modulo,
            identi: t.identi,
          },
          isFile: false,
        }
      : {
          empresa: t.empresaCodigo,
          modulo: t.moduloOrigen,
          moduloCodigo: t.modulo,
          identi: t.identi,
        };
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          // La clave de ingesta es nuestra: no se le manda a iFlow.
          ...(apiKey && !executionKey ? { 'x-api-key': apiKey } : {}),
          ...(iflowToken && executionKey
            ? { authorization: `Bearer ${iflowToken}` }
            : {}),
        },
        body: JSON.stringify(body),
        // iFlow puede correr la cadena entera (UPDATE, consulta e informe)
        // antes de responder.
        signal: AbortSignal.timeout(executionKey ? 60_000 : 8000),
      });
      if (!res.ok) {
        this.logger.error(
          `n8n respondió ${res.status} al reproceso de ${t.identi}.`,
        );
        return false;
      }
      return true;
    } catch (e) {
      this.logger.error(
        `No se pudo avisar a n8n el reproceso de ${t.identi}: ${String(e)}`,
      );
      return false;
    }
  }

  /**
   * Ejecuta un nodo de iFlow Studio por spOrchestrator/execute. Devuelve null
   * si salió bien o un texto corto con qué falló.
   */
  private async ejecutarIflow(
    executionKey: string,
    parameters: Record<string, string>,
  ): Promise<string | null> {
    const url = process.env.IFLOW_EXECUTE_URL?.trim() || IFLOW_EXECUTE_URL;
    // Token Bearer del "Usuario API" de iFlow, asociado al servicio que se
    // dispara. Sin él, spOrchestrator/execute responde 403.
    const iflowToken = process.env.IFLOW_API_TOKEN?.trim();
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(iflowToken ? { authorization: `Bearer ${iflowToken}` } : {}),
        },
        body: JSON.stringify({ executionKey, parameters, isFile: false }),
        // iFlow puede correr la cadena entera antes de responder.
        signal: AbortSignal.timeout(60_000),
      });
      return res.ok ? null : `iFlow respondió ${res.status}`;
    } catch (e) {
      return e instanceof Error && e.name === 'TimeoutError'
        ? 'iFlow no respondió a tiempo'
        : `no se pudo conectar con iFlow: ${String(e)}`;
    }
  }

  private async requerir(id: string) {
    const t = await this.repo.obtenerBasico(id);
    if (!t) throw new NotFoundException(`No existe el error ${id}`);
    return t;
  }

  /** Un sin CAE no se reprocesa: no hay nada que pasar a N en Softland. */
  private rechazarSinCae(t: Pick<TransaccionError, 'tipo'>) {
    if (t.tipo === TipoTransaccion.SIN_CAE) {
      throw new BadRequestException(
        'Un comprobante sin CAE no se reprocesa desde IRIS: se cierra solo cuando obtiene el CAE.',
      );
    }
  }

  private async resolverAutor(autorId?: string) {
    if (autorId) {
      const u = await this.repo.buscarUsuario(autorId);
      if (u) {
        return {
          id: u.id as string | null,
          nombre: u.nombre,
          iniciales: u.avatarIniciales,
        };
      }
    }
    return { id: null as string | null, nombre: 'Sistema', iniciales: 'SYS' };
  }

  private buildWhere(
    query: QueryErroresDto,
  ): Prisma.TransaccionErrorWhereInput {
    const where: Prisma.TransaccionErrorWhereInput = {};

    if (query.empresa) where.empresaCodigo = query.empresa;
    if (query.modulo) where.modulo = query.modulo;

    if (query.estado) {
      where.estadoApp = query.estado;
    } else if (query.soloAbiertos !== 'false') {
      where.estadoApp = { in: ESTADOS_ABIERTOS };
    }

    if (query.responsableId === 'sin-asignar') {
      where.responsableId = null;
    } else if (query.responsableId) {
      where.responsableId = query.responsableId;
    }

    return where;
  }
}
