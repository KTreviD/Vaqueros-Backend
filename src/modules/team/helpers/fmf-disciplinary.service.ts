/**
 * Comisión Disciplinaria FMF + calendario oficial Liga Premier.
 * Temporada 2026-2027, Vaqueros Reynosa FC.
 * Sin dependencias nuevas: fetch y módulos de Node.
 * Ejecutar getVaquerosDisciplinaryData() manualmente para generar el TXT.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";

const CLUB_ID = 14291;
const FMF = "https://fmf.mx/api/fmf/disciplinaria";
const SEASON = "2026-2027";
const SCOPE = {
  id_temporada: 77,
  id_division: 15,
  id_torneo: 15,
  id_grupo: 64,
  id_jornada: 0,
  show_grupos: true,
};

type Row = Record<string, unknown>;
type Options = {
  /** Calendario obtenido por getVaquerosMatches(), si ya se tiene. */
  matches?: unknown;
  /** Payload real capturado en el portal para /suspendidos. */
  suspendedPayload?: Row;
  /** Carpeta de salida opcional. */
  outputDir?: string;
};

type ErrorEntry = {
  stage: string;
  matchdayId?: number;
  clubId?: number;
  message: string;
};

type Fixture = {
  id: number;
  matchdayId: number;
  homeId: number;
  awayId: number;
  home: string;
  away: string;
  rivalId: number;
  rivalName: string;
  date: string;
  status: string;
  finished: boolean;
  raw: Row;
};

function obj(value: unknown): value is Row {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function str(value: unknown): string {
  return String(value ?? "").trim().replace(/\s+/g, " ");
}

function integer(value: unknown): number | null {
  const s = str(value);
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

function positive(value: unknown): number | null {
  const n = integer(value);
  return n !== null && n > 0 ? n : null;
}

function norm(value: unknown): string {
  return str(value).normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

// Únicamente normalizaciones conservadoras de nombres de clubes.
function clubKey(value: unknown): string {
  let s = norm(value).replace(/(?:futbolclub|footballclub|fc)$/, "");
  if (s === "latribadecdjuarez" || s === "latribudecdjuarez") s = "latribu";
  return s;
}

function err(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function asRows(value: unknown, label: string): Row[] {
  if (!Array.isArray(value) || !value.every(obj)) {
    throw new Error(label + ": se esperaba un arreglo de objetos JSON");
  }
  return value;
}

async function jsonRequest(url: string, init: RequestInit, label: string) {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(20000),
    redirect: "error",
  });
  if (!response.ok) {
    throw new Error(label + ": HTTP " + response.status);
  }
  const data: unknown = await response.json();
  console.log("[FMF]", label, response.status,
    Array.isArray(data) ? data.length + " registros" : "JSON");
  return data;
}

async function fmf(path: string, payload?: Row): Promise<unknown> {
  return jsonRequest(FMF + path, {
    method: payload === undefined ? "GET" : "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Referer: "https://fmf.mx/justicia-deportiva/comision-disciplinaria",
    },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  }, path);
}

export async function getFmfSeasons() {
  return asRows(await fmf("/temporadas"), "temporadas");
}

export async function getFmfDivisions() {
  return asRows(await fmf("/divisiones"), "divisiones");
}

export async function getFmfTournaments() {
  return asRows(await fmf("/torneos", {
    id_temporada: SCOPE.id_temporada, id_division: SCOPE.id_division,
  }), "torneos");
}

export async function getFmfGroups() {
  return asRows(await fmf("/grupos", {
    id_temporada: SCOPE.id_temporada, id_division: SCOPE.id_division,
    id_torneo: SCOPE.id_torneo,
  }), "grupos");
}

export async function getFmfMatchdays() {
  return asRows(await fmf("/jornadas", SCOPE), "jornadas");
}

export async function getFmfClubs(matchdayId: number) {
  if (!positive(matchdayId)) throw new Error("Jornada inválida");
  return asRows(await fmf("/clubes", {
    ...SCOPE, id_jornada: matchdayId,
  }), "clubes");
}

export async function getFmfReport(clubId: number, reportId: number) {
  if (!positive(clubId) || !positive(reportId)) throw new Error("Reporte inválido");
  return asRows(await fmf(`/club/${clubId}/reporte/${reportId}`), "reporte");
}

async function loadCalendar(): Promise<unknown> {
  const base = process.env.LA_LIGA_URL?.replace(/\/+$/, "");
  const key = process.env.LIGA_PREMIER_API_KEY;
  if (!base || !key) {
    throw new Error("Configura LA_LIGA_URL y LIGA_PREMIER_API_KEY, o pasa matches");
  }
  const query = new URLSearchParams({
    tournament: String(SCOPE.id_torneo),
    division: String(SCOPE.id_division),
    season: String(SCOPE.id_temporada),
    club: String(CLUB_ID),
  });
  return jsonRequest(base + "/matches?" + query.toString(), {
    headers: { "X-API-Key": key, Accept: "application/json" },
  }, "calendario Liga Premier");
}

function parseCalendar(data: unknown, errors: ErrorEntry[]): Fixture[] {
  const rows = asRows(data, "calendario");
  const fixtures = new Map<number, Fixture>();
  for (const row of rows) {
    const id = positive(row.id);
    const homeId = positive(row.home_team_id);
    const awayId = positive(row.away_team_id);
    const nameMatch = str(row.matchday_name).match(/^jornada\s+(\d+)$/i);
    const numberFromName = nameMatch ? positive(nameMatch[1]) : null;
    const numberFromField = positive(row.matchday_number);
    const matchdayId = numberFromField ?? numberFromName;
    if (homeId !== CLUB_ID && awayId !== CLUB_ID) continue;
    if (!id || !homeId || !awayId || homeId === awayId || !matchdayId ||
      (numberFromField && numberFromName && numberFromField !== numberFromName)) {
      errors.push({ stage: "calendar_match", message: "Partido sin jornada/equipos válidos: " + str(row.id) });
      continue;
    }
    const home = str(row.home_team), away = str(row.away_team);
    const local = homeId === CLUB_ID;
    const status = str(row.match_status);
    fixtures.set(id, {
      id, matchdayId, homeId, awayId, home, away,
      rivalId: local ? awayId : homeId,
      rivalName: local ? away : home,
      date: str(row.match_date), status,
      finished: norm(status) === "finalizado",
      raw: row,
    });
  }
  return [...fixtures.values()].sort((a,b) => a.matchdayId - b.matchdayId);
}

function findRival(clubs: Row[], fixture: Fixture) {
  const byId = clubs.filter(c => positive(c.id_club) === fixture.rivalId);
  if (byId.length === 1) return { club: byId[0], method: "id" as const };
  if (byId.length > 1) return { club: null, method: "ambiguous_id" as const };
  const key = clubKey(fixture.rivalName);
  const byName = key ? clubs.filter(c =>
    positive(c.id_club) !== CLUB_ID && clubKey(c.club) === key) : [];
  if (byName.length === 1) {
    // IDs diferentes: conservar ambos y señalar para revisión.
    return { club: byName[0], method: "unique_name_review" as const };
  }
  return { club: null, method: byName.length > 1 ? "ambiguous_name" as const : "not_found" as const };
}

function normalizeSanction(row: Row, context: {
  reportId: number; clubId: number; matchdayId: number; matchId: number | null;
  matchday: string; club: string; side: "vaqueros" | "rival";
  association: string;
}) {
  const description = str(row.falta);
  const cardType = integer(row.tipo_tarjeta);
  const isYellow = cardType === 1;
  const isExpulsion = cardType === 2;
  const secondYellow = isExpulsion &&
    /segundaamonestacion|dobleamonestacion/.test(norm(description));
  const causal = description.match(/causal\s+(\d+)/i);
  return {
    ...context,
    id: str(row.id_detalle),
    playerId: positive(row.id_afiliado),
    playerName: str(row.nombre),
    type: isYellow ? "yellow_card" : isExpulsion ? "expulsion" : "other",
    cardType, isYellow, isExpulsion, secondYellow,
    causal: causal ? integer(causal[1]) : null,
    description,
    descriptionEnglish: str(row.falta_eng),
    suspensionGames: integer(row.juegos_suspendidos),
    act: row.act ?? null,
    raw: row,
  };
}

type Sanction = ReturnType<typeof normalizeSanction>;
type Report = {
  side: "vaqueros" | "rival";
  matchdayId: number;
  matchday: string;
  matchId: number | null;
  clubId: number | null;
  club: string;
  reportId: number | null;
  status: "available" | "partial" | "not_listed" | "not_published" | "failed" | "rival_unresolved";
  association: string;
  reportedCards: number | null;
  published: boolean;
  reportStatus: unknown;
  metadata: Row | null;
  sanctions: Sanction[];
  raw: Row[];
  message?: string;
};

function summarize(sanctions: Sanction[]) {
  return {
    sanctions: sanctions.length,
    sanctionedAffiliates: new Set(sanctions.map(s => s.playerId).filter(id => id !== null)).size,
    yellowCards: sanctions.filter(s => s.isYellow).length,
    expulsions: sanctions.filter(s => s.isExpulsion).length,
    secondYellowExpulsions: sanctions.filter(s => s.secondYellow).length,
    otherExpulsions: sanctions.filter(s => s.isExpulsion && !s.secondYellow).length,
    otherRecords: sanctions.filter(s => !s.isYellow && !s.isExpulsion).length,
    suspensionGames: sanctions.reduce((sum, s) => sum + (s.suspensionGames ?? 0), 0),
    unknownSuspensionRecords: sanctions.filter(s => s.suspensionGames === null).length,
  };
}

function unique(records: Sanction[]): Sanction[] {
  const map = new Map<string, Sanction>();
  for (const s of records) {
    const key = s.id ? `${s.clubId}:${s.reportId}:${s.id}` :
      `${s.clubId}:${s.reportId}:${JSON.stringify(s.raw)}`;
    if (!map.has(key)) map.set(key, s);
  }
  return [...map.values()];
}

function groupPlayers(records: Sanction[]) {
  const map = new Map<string, Sanction[]>();
  for (const s of records) {
    if (!s.playerId) continue;
    const key = `${s.clubId}:${s.playerId}`;
    const history = map.get(key) ?? [];
    history.push(s);
    map.set(key, history);
  }
  return [...map.values()].map(history => {
    const causals = new Map<string, {
      type: string; causal: number | null; description: string; total: number;
    }>();
    for (const s of history) {
      const key = `${s.type}:${s.causal}:${norm(s.description)}`;
      const c = causals.get(key) ?? { type: s.type, causal: s.causal, description: s.description, total: 0 };
      c.total++;
      causals.set(key,c);
    }
    return {
      id: history[0].playerId,
      name: history[0].playerName,
      clubId: history[0].clubId,
      club: history[0].club,
      ...summarize(history),
      totalSanctions: history.length,
      causals: [...causals.values()],
      history: history.sort((a,b) => a.matchdayId - b.matchdayId),
    };
  }).sort((a,b) => b.totalSanctions - a.totalSanctions);
}

/**
 * Diagnóstico de /suspendidos.
 * El portal todavía no ha proporcionado un payload capturado para esta ruta.
 * Son 3 pruebas controladas (o solo la captura real si se suministra).
 * No equivale a una verificación de disponibilidad para el próximo partido.
 */
export async function getFmfSuspended(confirmedPayload?: Row) {
  const candidates = confirmedPayload
    ? [{ label: "payload_portal", payload: confirmedPayload }]
    : [
        { label: "grupo_completo", payload: { ...SCOPE } },
        { label: "grupo_y_club", payload: { ...SCOPE, id_club: CLUB_ID } },
        { label: "temporada_division_torneo", payload: {
          id_temporada: SCOPE.id_temporada, id_division: SCOPE.id_division,
          id_torneo: SCOPE.id_torneo,
        }},
      ];
  const attempts: Row[] = [];
  const identified = new Map<string, Row>();
  function extract(value: unknown, inheritedClub: number | null = null) {
    if (Array.isArray(value)) {
      for (const item of value) extract(item, inheritedClub);
      return;
    }
    if (!obj(value)) return;
    const clubObject = obj(value.club) ? value.club : null;
    const explicitClub = positive(value.id_club ?? value.club_id ?? value.clubId ??
      clubObject?.id_club ?? clubObject?.id);
    const clubName = str(value.nombre_club ?? (typeof value.club === "string" ? value.club : clubObject?.nombre));
    const resolvedClub = explicitClub ??
      (norm(clubName) === norm("Vaqueros Reynosa FC") ? CLUB_ID : clubName ? null : inheritedClub);
    // Se aceptan registros de afiliados identificados; el resto queda en raw.
    if (resolvedClub === CLUB_ID && positive(value.id_afiliado ?? value.player_id ?? value.id_jugador)) {
      identified.set(JSON.stringify(value), value);
    }
    for (const child of Object.values(value)) {
      if (Array.isArray(child) || obj(child)) extract(child, resolvedClub);
    }
  }
  for (const candidate of candidates) {
    try {
      const raw = await fmf("/suspendidos", candidate.payload);
      extract(raw);
      attempts.push({
        ...candidate,
        status: "received",
        totalReceived: Array.isArray(raw) ? raw.length : null,
        raw,
      });
    } catch (error) {
      attempts.push({ ...candidate, status: "failed", message: err(error) });
    }
  }
  const players = [...identified.values()];
  const successful = attempts.filter(a => a.status === "received");
  const status = !successful.length ? "failed" :
    players.length ? "records_identified_semantics_unverified" :
    "unverified_empty_or_unidentified";
  return {
    status,
    payloadConfirmed: !!confirmedPayload,
    players,
    attempts,
    note: "Los registros devueltos todavía no acreditan suspensiones vigentes; verificar el significado de los campos.",
  };
}

async function delay(ms: number) {
  await new Promise<void>(resolve => setTimeout(resolve, ms));
}

export async function getVaquerosDisciplinaryData(options: Options = {}) {
  const startedAt = new Date().toISOString();
  const errors: ErrorEntry[] = [];
  const warnings: Row[] = [];
  const reports: Report[] = [];
  const jornadas: Row[] = [];
  const reportCache = new Map<string, Row[]>();

  let calendarRaw: unknown = null;
  let calendar: Fixture[] = [];
  let matchdays: Row[] = [];
  let calendarStatus = "available";

  try {
    calendarRaw = options.matches ?? await loadCalendar();
    calendar = parseCalendar(calendarRaw, errors);
    if (!calendar.length) throw new Error("No se identificaron partidos de Vaqueros");
  } catch (error) {
    calendarStatus = "failed";
    errors.push({ stage: "calendar", message: err(error) });
  }

  try {
    matchdays = await getFmfMatchdays();
    if (!matchdays.length) throw new Error("No se devolvieron jornadas");
  } catch (error) {
    errors.push({ stage: "matchdays", message: err(error) });
  }

  const coverage = {
    matchdays: matchdays.length,
    consultedMatchdays: 0,
    calendarMatches: calendar.length,
    finishedMatches: calendar.filter(m => m.finished).length,
    uniqueLinkedMatchdays: 0,
    reportsFound: 0,
    reportsDownloaded: 0,
    availableVaqueros: 0,
    availableRivals: 0,
    availableRivalsVerified: 0,
    availableRivalsForReview: 0,
    bothReportsAvailable: 0,
    withoutPublishedReport: 0,
    rivalUnresolved: 0,
    failed: 0,
  };

  async function download(
    matchdayId: number, matchday: string, club: Row | null,
    fixture: Fixture | null, side: "vaqueros" | "rival",
    association: string,
  ): Promise<Report> {
    const clubId = positive(club?.id_club);
    const reportId = positive(club?.id_reporte);
    const published = integer(club?.publicado) === 1;
    const report: Report = {
      side, matchdayId, matchday, matchId: fixture?.id ?? null,
      clubId, club: str(club?.club) || (side === "vaqueros" ? "Vaqueros Reynosa FC" : fixture?.rivalName ?? ""),
      reportId, status: "not_listed", association,
      reportedCards: integer(club?.tarjetas),
      published, reportStatus: club?.estatus_reporte ?? null,
      metadata: club, sanctions: [], raw: [],
    };
    if (!club || !clubId) return report;
    if (!published || !reportId) {
      report.status = "not_published";
      return report;
    }
    coverage.reportsFound++;
    try {
      const key = `${clubId}:${reportId}`;
      let raw = reportCache.get(key);
      if (!raw) {
        raw = await getFmfReport(clubId, reportId);
        reportCache.set(key, raw);
        coverage.reportsDownloaded++;
      }
      report.raw = raw;
      const matching = raw.filter(row => positive(row.id_club) === clubId);
      report.sanctions = matching.map(row => normalizeSanction(row, {
        reportId, clubId, matchdayId, matchday, club: report.club, side,
        matchId: fixture?.id ?? null, association,
      }));
      const wrongClub = matching.length !== raw.length;
      const unexpectedlyEmpty = !raw.length && (report.reportedCards ?? 0) > 0;
      report.status = wrongClub || unexpectedlyEmpty ? "partial" : "available";
      if (report.status === "partial") {
        warnings.push({ stage: "report_validation", matchdayId, clubId, reportId,
          received: raw.length, matched: matching.length, reportedCards: report.reportedCards });
      }
      // El catálogo cuenta tarjetas, no necesariamente todos los registros.
      const cardRows = report.sanctions.filter(s => s.isYellow || s.isExpulsion).length;
      if (report.reportedCards !== null && report.reportedCards !== cardRows) {
        warnings.push({ stage: "reported_cards_difference", matchdayId, clubId,
          reportId, declaredCards: report.reportedCards, cardRows });
      }
      return report;
    } catch (error) {
      report.status = "failed";
      report.message = err(error);
      errors.push({ stage: "report", matchdayId, clubId, message: report.message });
      return report;
    }
  }

  const seenMatchdays = new Set<number>();
  for (const row of matchdays) {
    const matchdayId = positive(row.id);
    if (!matchdayId || seenMatchdays.has(matchdayId)) continue;
    seenMatchdays.add(matchdayId);
    const matchday = str(row.descripcion) || "Jornada " + matchdayId;
    const candidates = calendar.filter(m => m.matchdayId === matchdayId);
    const fixture = candidates.length === 1 ? candidates[0] : null;
    if (fixture) coverage.uniqueLinkedMatchdays++;
    try {
      const clubs = await getFmfClubs(matchdayId);
      coverage.consultedMatchdays++;
      const ownCandidates = clubs.filter(c => positive(c.id_club) === CLUB_ID);
      const own = ownCandidates.length === 1 ? ownCandidates[0] : null;
      if (ownCandidates.length > 1) warnings.push({ stage: "duplicate_club", matchdayId, clubId: CLUB_ID });
      const vaqueros = await download(matchdayId, matchday, own, fixture,
        "vaqueros", fixture ? "club_and_matchday" : "club_and_matchday_only");
      reports.push(vaqueros);
      if (vaqueros.status === "available") coverage.availableVaqueros++;
      if (vaqueros.status === "not_published" || vaqueros.status === "not_listed") coverage.withoutPublishedReport++;

      let rival: Report | null = null;
      let rivalMatchMethod = candidates.length > 1 ? "ambiguous_calendar" : "no_calendar_match";
      if (fixture) {
        const found = findRival(clubs, fixture);
        rivalMatchMethod = found.method;
        if (found.club) {
          if (found.method !== "id") warnings.push({
            stage: "rival_id_review", matchdayId, matchId: fixture.id,
            ligaPremierClubId: fixture.rivalId, fmfClubId: found.club.id_club,
            ligaPremierName: fixture.rivalName, fmfName: found.club.club,
          });
          rival = await download(matchdayId, matchday, found.club, fixture, "rival", found.method);
          reports.push(rival);
          if (rival.status === "available") {
            coverage.availableRivals++;
            if (found.method === "id") coverage.availableRivalsVerified++;
            else coverage.availableRivalsForReview++;
          }
        }
      }
      if (!rival) coverage.rivalUnresolved++;
      if (vaqueros.status === "available" && rival?.status === "available" && rival.association === "id") coverage.bothReportsAvailable++;
      if (vaqueros.status === "failed" || rival?.status === "failed") coverage.failed++;
      jornadas.push({
        matchdayId, matchday, match: fixture,
        calendarCandidates: candidates.map(m => m.id),
        vaqueros, rival, rivalMatchMethod,
        // El catálogo completo se conserva para revisar cruces, pero no se
        // descargan los detalles de otros clubes ajenos al partido.
        clubsCatalog: clubs,
      });
      console.log(`[J${matchdayId}] Vaqueros: ${vaqueros.status} (${vaqueros.sanctions.length}) | Rival: ${rival?.club ?? fixture?.rivalName ?? "-"} ${rival?.status ?? "unresolved"} (${rival?.sanctions.length ?? 0})`);
    } catch (error) {
      coverage.failed++;
      errors.push({ stage: "matchday", matchdayId, message: err(error) });
      jornadas.push({ matchdayId, matchday, match: fixture, status: "failed", message: err(error) });
    }
    // Mantener una frecuencia moderada; no hay solicitudes masivas paralelas.
    await delay(150);
  }

  const suspended = await getFmfSuspended(options.suspendedPayload);
  if (suspended.status === "failed") errors.push({
    stage: "suspended", message: "Todas las consultas de suspendidos fallaron",
  });

  const ownReports = reports.filter(r => r.side === "vaqueros");
  const rivalReports = reports.filter(r => r.side === "rival");
  const ownSanctions = unique(ownReports.flatMap(r => r.sanctions));
  // Las coincidencias solo por nombre quedan separadas de los totales verificados por ID.
  const rivalSanctions = unique(rivalReports.filter(r => r.association === "id").flatMap(r => r.sanctions));
  const rivalSanctionsForReview = unique(rivalReports.filter(r => r.association !== "id").flatMap(r => r.sanctions));
  const result = {
    source: "Comisión Disciplinaria FMF + Liga Premier",
    club: { id: CLUB_ID, name: "Vaqueros Reynosa FC" },
    season: SEASON,
    scope: SCOPE,
    coverage,
    totals: { reports: coverage.availableVaqueros, ...summarize(ownSanctions) },
    rivalTotals: { reports: rivalReports.filter(r => r.status === "available" && r.association === "id").length, ...summarize(rivalSanctions) },
    rivalTotalsForReview: summarize(rivalSanctionsForReview),
    jornadas,
    reports: ownReports,
    rivalReports,
    players: groupPlayers(ownSanctions),
    rivalPlayers: groupPlayers(rivalSanctions),
    rivalPlayersForReview: groupPlayers(rivalSanctionsForReview),
    historicalSuspensions: ownSanctions.filter(s => (s.suspensionGames ?? 0) > 0),
    suspended,
    calendarStatus,
    calendarRaw,
    calendar,
    matchdaysRaw: matchdays,
    errors, warnings,
    notes: [
      "Sin reporte publicado no significa ausencia de tarjetas.",
      "Los totales son registros oficiales obtenidos, no una cobertura completa garantizada.",
      "Las sanciones se asocian por jornada y club, no se atribuyen individualmente a un árbitro.",
      "Suspensiones históricas impuestas y vigencia actual son conceptos distintos.",
      "Rivales identificados solo por nombre quedan pendientes de revisión de IDs.",
    ],
    startedAt,
    updatedAt: new Date().toISOString(),
  };

  const outputDir = resolve(options.outputDir ?? join(process.cwd(), "reports", "disciplinary"));
  await mkdir(outputDir, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outputPath = join(outputDir, `vaqueros-disciplinary-rivals-${timestamp}.txt`);
  await writeFile(outputPath, JSON.stringify(result, null, 2), "utf8");

  console.log("\n========== COBERTURA ==========");
  console.table(coverage);
  console.log("\n========== VAQUEROS ==========");
  console.table(result.totals);
  console.log("\n========== RIVALES (ID CONFIRMADO) ==========");
  console.table(result.rivalTotals);
  console.log("Suspendidos:", suspended.status, "| Registros identificados:", suspended.players.length);
  console.log("Errores:", errors.length, "| Advertencias:", warnings.length);
  console.log("Reporte completo:", outputPath);

  return { ...result, outputPath };
}
