/** Reportes públicos FMF, compartidos entre perfiles. No consulta /suspendidos ni escribe archivos. */
import { getFmfClubs, getFmfReport } from "./fmf-disciplinary.service";
import type {
  MatchIncidents,
  MatchLoader,
  RefereeIncident,
} from "./referee-incidents";
import { extractRefereeIncidents } from "./referee-incidents";

const CLUB = 14291;
const SCOPE = {
  clubId: CLUB,
  seasonId: 77,
  tournamentId: 15,
  divisionId: 15,
  groupId: 64,
};
type Row = Record<string, unknown>;
const text = (v: unknown) =>
  String(v ?? "")
    .trim()
    .replace(/\s+/g, " ");
const norm = (v: unknown) =>
  text(v)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
function number(v: unknown, positive = false) {
  if (!/^\d+$/.test(text(v))) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= (positive ? 1 : 0) ? n : null;
}
function roundOf(v: unknown) {
  const m = /^(?:jornada\s+|j-)(\d+)$/i.exec(text(v));
  return m ? number(m[1], true) : null;
}
function row(v: unknown): v is Row {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
export interface DisciplineMatch {
  id: number;
  homeId: number;
  awayId: number;
  home: string;
  away: string;
  round: string;
  date: string;
  finished: boolean;
}
export interface FmfRecord {
  id: string;
  playerId: number | null;
  playerName: string;
  clubId: number;
  reportId: number;
  cardType: number | null;
  type: "yellow_card" | "expulsion" | "other";
  secondYellow: boolean;
  causal: number | null;
  description: string;
  descriptionEnglish: string;
  suspensionGames: number | null;
  act: unknown;
  incident?: {
    id: string;
    minute: number | null;
    extraTime: number | null;
    description: string | null;
    matchBy: "name_club_type";
  };
}
export interface FmfReport {
  clubId: number;
  club: string;
  reportId: number | null;
  reportedCards: number | null;
  reportStatus: unknown;
  published: boolean;
  status:
    | "available"
    | "partial"
    | "not_published"
    | "not_listed"
    | "unavailable"
    | "pending"
    | "unverified";
  records: FmfRecord[];
}
export interface FmfMatchDiscipline {
  source: "Comisión Disciplinaria FMF";
  scope: typeof SCOPE;
  matchId: number;
  jornadaId: number | null;
  vaqueros: FmfReport;
  rival: FmfReport;
  diagnostic?:
    | "pending"
    | "outside_scope"
    | "calendar_unavailable"
    | "match_not_in_calendar"
    | "round_conflict"
    | "round_ambiguous"
    | "catalog_unavailable";
}
export interface PlayerDisciplineRecord extends FmfRecord {
  match: DisciplineMatch;
  referee: { id: number | null; name: string } | null;
}
export interface PlayerDiscipline {
  source: "Comisión Disciplinaria FMF";
  scope: typeof SCOPE;
  status: "available" | "partial" | "unavailable" | "no_finished_matches";
  coverage: {
    finished: number;
    available: number;
    partial: number;
    missing: number;
    updated: string;
  };
  records: PlayerDisciplineRecord[];
}
type Dependencies = {
  calendar: () => Promise<unknown>;
  timeline: MatchLoader;
  detail: (id: number) => Promise<unknown>;
  clubs?: typeof getFmfClubs;
  report?: typeof getFmfReport;
};
type CacheEntry<T> = { expires: number; promise: Promise<T> };
function memo<K, T>(fetcher: (key: K) => Promise<T>, ttl: (data: T) => number) {
  const cache = new Map<K, CacheEntry<T>>();
  return (key: K) => {
    const hit = cache.get(key);
    if (hit && hit.expires > Date.now()) return hit.promise;
    const entry = {
      expires: Infinity,
      promise: Promise.resolve().then(() => fetcher(key)),
    };
    cache.set(key, entry);
    entry.promise = entry.promise.then(
      value => {
        entry.expires = Date.now() + ttl(value);
        return value;
      },
      error => {
        if (cache.get(key) === entry) cache.delete(key);
        throw error;
      }
    );
    return entry.promise;
  };
}
async function mapLimit<T, R>(
  items: readonly T[],
  fn: (v: T) => Promise<R>,
  limit = 3
): Promise<R[]> {
  const result: R[] = new Array(items.length);
  let next = 0;
  async function work() {
    while (next < items.length) {
      const i = next++;
      result[i] = await fn(items[i]);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, work)
  );
  return result;
}
function emptyReport(
  clubId: number,
  club: string,
  status: FmfReport["status"]
): FmfReport {
  return {
    clubId,
    club,
    status,
    reportId: null,
    reportedCards: null,
    reportStatus: null,
    published: false,
    records: [],
  };
}
function parseRecord(r: Row, clubId: number, reportId: number): FmfRecord {
  const description = text(r.falta),
    cardType = number(r.tipo_tarjeta),
    m = /causal\s+(\d+)/i.exec(description);
  return {
    id: text(r.id_detalle),
    playerId: number(r.id_afiliado, true),
    playerName: text(r.nombre),
    clubId,
    reportId,
    cardType,
    type:
      cardType === 1 ? "yellow_card" : cardType === 2 ? "expulsion" : "other",
    secondYellow:
      cardType === 2 &&
      /segundaamonestacion|dobleamonestacion/.test(norm(description)),
    causal: m ? number(m[1]) : null,
    description,
    descriptionEnglish: text(r.falta_eng),
    suspensionGames: number(r.juegos_suspendidos),
    act: r.act ?? null,
  };
}
function comparableKey(r: FmfRecord) {
  return r.clubId + ":" + norm(r.playerName) + ":" + r.type;
}
function eventKey(e: RefereeIncident) {
  const t =
    e.kind === "yellow_card"
      ? "yellow_card"
      : e.kind === "red_card" || e.kind === "second_yellow_card"
        ? "expulsion"
        : null;
  return t && e.teamId && e.person
    ? e.teamId + ":" + norm(e.person) + ":" + t
    : null;
}
/** Coincidencia sugerida, única en partido + club + nombre + tipo; nunca por minuto ni ID inventado. */
function attachEvidence(
  report: FmfReport,
  incidents?: MatchIncidents
): FmfReport {
  if (!incidents || !["available", "partial"].includes(incidents.status))
    return report;
  return {
    ...report,
    records: report.records.map(r => {
      if (!r.playerName || r.type === "other") return r;
      const key = comparableKey(r),
        events = incidents.events.filter(e => eventKey(e) === key);
      if (
        events.length !== 1 ||
        report.records.filter(s => comparableKey(s) === key).length !== 1
      )
        return r;
      const e = events[0];
      return {
        ...r,
        incident: {
          id: e.id,
          minute: e.minute,
          extraTime: e.extraTime,
          description: e.description,
          matchBy: "name_club_type",
        },
      };
    }),
  };
}
export function createProfileDiscipline(deps: Dependencies) {
  // Límite global; no multiplicar peticiones cuando abren varios perfiles.
  let running = 0;
  const queue: Array<() => void> = [];
  async function limited<T>(job: () => Promise<T>): Promise<T> {
    if (running >= 4) await new Promise<void>(resolve => queue.push(resolve));
    else running++;
    try {
      return await job();
    } finally {
      const next = queue.shift();
      if (next) next();
      else running--;
    }
  }
  const clubs = memo(
    (round: number) => limited(() => (deps.clubs ?? getFmfClubs)(round)),
    r => (r.length ? 3600000 : 300000)
  );
  const records = memo(
    (key: string) =>
      limited(() => {
        const [clubId, reportId] = key.split(":").map(Number);
        return (deps.report ?? getFmfReport)(clubId, reportId);
      }),
    r => (r.length ? 21600000 : 300000)
  );
  const calendar = memo(
    async (_: string) => {
      const raw = await deps.calendar();
      if (!Array.isArray(raw) || !raw.length)
        throw Error("Calendario no disponible");
      const items: DisciplineMatch[] = [];
      for (const v of raw) {
        if (!row(v)) continue;
        const id = number(v.id, true),
          homeId = number(v.home_team_id, true),
          awayId = number(v.away_team_id, true);
        if (
          !id ||
          !homeId ||
          !awayId ||
          homeId === awayId ||
          !(homeId === CLUB || awayId === CLUB)
        )
          continue;
        const namedRound = roundOf(v.matchday_name),
          numericRound = number(v.matchday_number, true);
        const round =
          namedRound && numericRound && namedRound !== numericRound
            ? ""
            : namedRound
              ? "Jornada " + namedRound
              : numericRound
                ? "Jornada " + numericRound
                : text(v.matchday_name);
        items.push({
          id,
          homeId,
          awayId,
          home: text(v.home_team),
          away: text(v.away_team),
          round,
          date: text(v.match_date),
          finished: norm(v.match_status) === "finalizado",
        });
      }
      if (!items.length) throw Error("Calendario sin partidos de Vaqueros");
      return [...new Map(items.map(m => [m.id, m])).values()];
    },
    () => 300000
  );
  const detail = memo(
    (id: number) => limited(() => deps.detail(id)),
    () => 21600000
  );
  async function reportFor(
    m: DisciplineMatch,
    clubId: number,
    name: string,
    list: Row[]
  ): Promise<FmfReport> {
    const candidates = list.filter(c => number(c.id_club, true) === clubId);
    const out = emptyReport(clubId, name, "not_listed");
    if (candidates.length !== 1)
      return {
        ...out,
        status: candidates.length ? "unverified" : "not_listed",
      };
    const c = candidates[0],
      reportId = number(c.id_reporte, true),
      published = number(c.publicado) === 1;
    const metadata = {
      ...out,
      club: text(c.club) || name,
      reportId,
      published,
      reportedCards: number(c.tarjetas),
      reportStatus: c.estatus_reporte ?? null,
    };
    if (!published || !reportId)
      return { ...metadata, status: "not_published" };
    try {
      const raw = await records(clubId + ":" + reportId);
      const matching = raw.filter(r => number(r.id_club, true) === clubId);
      const seen = new Set<string>(),
        parsed: FmfRecord[] = [];
      matching.forEach((r, i) => {
        const item = parseRecord(r, clubId, reportId),
          key = item.id || "row:" + i;
        if (seen.has(key)) return;
        seen.add(key);
        parsed.push(item);
      });
      const cardRows = parsed.filter(r => r.type !== "other").length;
      const partial =
        matching.length !== raw.length ||
        parsed.length !== matching.length ||
        (metadata.reportedCards !== null &&
          metadata.reportedCards !== cardRows);
      return {
        ...metadata,
        status: partial ? "partial" : "available",
        records: parsed,
      };
    } catch {
      return { ...metadata, status: "unavailable" };
    }
  }
  async function match(
    m: DisciplineMatch,
    incidents?: MatchIncidents,
    ownOnly = false
  ): Promise<FmfMatchDiscipline> {
    const local = m.homeId === CLUB;
    const rivalId = local ? m.awayId : m.homeId;
    const ownName = local ? m.home : m.away,
      rivalName = local ? m.away : m.home;
    const base = {
      source: "Comisión Disciplinaria FMF" as const,
      scope: SCOPE,
      matchId: m.id,
      jornadaId: roundOf(m.round),
    };
    const empty = (
      s: FmfReport["status"],
      diagnostic: FmfMatchDiscipline["diagnostic"]
    ): FmfMatchDiscipline => ({
      ...base,
      diagnostic,
      vaqueros: emptyReport(CLUB, ownName, s),
      rival: emptyReport(rivalId, rivalName, s),
    });
    if (!(local || m.awayId === CLUB))
      return empty("unverified", "outside_scope");
    if (!m.finished) return empty("pending", "pending");
    let listCalendar: DisciplineMatch[];
    try {
      listCalendar = await calendar("current");
    } catch {
      return empty("unavailable", "calendar_unavailable");
    }
    // Se verifica la identidad primero por partido + ambos clubes. El calendario
    // establece la jornada incluso si el detalle omite o abrevia matchday_name.
    const game = listCalendar.find(
      g => g.id === m.id && g.homeId === m.homeId && g.awayId === m.awayId
    );
    if (!game) return empty("unverified", "match_not_in_calendar");
    const j = roundOf(game.round);
    if (!j) return empty("unverified", "round_ambiguous");
    if (base.jornadaId !== null && base.jornadaId !== j)
      return empty("unverified", "round_conflict");
    base.jornadaId = j;
    if (listCalendar.filter(g => roundOf(g.round) === j).length !== 1)
      return empty("unverified", "round_ambiguous");
    try {
      const list = await clubs(j);
      const [vaqueros, rival] = await Promise.all([
        reportFor(m, CLUB, ownName, list),
        ownOnly
          ? Promise.resolve(emptyReport(rivalId, rivalName, "unverified"))
          : reportFor(m, rivalId, rivalName, list),
      ]);
      return {
        ...base,
        vaqueros: attachEvidence(vaqueros, incidents),
        rival: attachEvidence(rival, incidents),
      };
    } catch {
      return empty("unavailable", "catalog_unavailable");
    }
  }
  async function referee<
    T extends DisciplineMatch & { incidents?: MatchIncidents },
  >(assignments: readonly T[]) {
    return mapLimit(assignments, async m => ({
      ...m,
      discipline: await match(m, m.incidents),
    }));
  }
  async function player(id: number): Promise<PlayerDiscipline> {
    const base = {
      source: "Comisión Disciplinaria FMF" as const,
      scope: SCOPE,
    };
    const coverage = {
      finished: 0,
      available: 0,
      partial: 0,
      missing: 0,
      updated: new Date().toISOString(),
    };
    try {
      const games = (await calendar("current")).filter(m => m.finished);
      coverage.finished = games.length;
      const reports = await mapLimit(games, async m => ({
        m,
        report: (await match(m, undefined, true)).vaqueros,
      }));
      for (const { report } of reports) {
        if (report.status === "available") coverage.available++;
        else if (report.status === "partial") coverage.partial++;
        else coverage.missing++;
      }
      const sanctioned = reports.filter(({ report }) =>
        report.records.some(r => r.playerId === id)
      );
      const groups = await mapLimit(sanctioned, async ({ m, report }) => {
        const [time, info] = await Promise.allSettled([
          deps.timeline({
            matchId: m.id,
            localTeamId: m.homeId,
            awayTeamId: m.awayId,
          }),
          detail(m.id),
        ]);
        const timeline =
          time.status === "fulfilled"
            ? extractRefereeIncidents(time.value, m)
            : undefined;
        const linked = attachEvidence(report, timeline);
        let referee: PlayerDisciplineRecord["referee"] = null;
        if (
          info.status === "fulfilled" &&
          row(info.value) &&
          number(info.value.id, true) === m.id
        ) {
          const name = text(info.value.center_referee),
            rid = number(info.value.center_referee_id, true);
          if (name && norm(name) !== "nd") referee = { id: rid, name };
        }
        return linked.records
          .filter(r => r.playerId === id)
          .map(r => ({ ...r, match: m, referee }));
      });
      return {
        ...base,
        status: !games.length
          ? "no_finished_matches"
          : coverage.available === games.length
            ? "available"
            : coverage.available + coverage.partial
              ? "partial"
              : "unavailable",
        coverage,
        records: groups
          .flat()
          .sort(
            (a, b) =>
              (roundOf(b.match.round) ?? 0) - (roundOf(a.match.round) ?? 0)
          ),
      };
    } catch {
      return { ...base, status: "unavailable", coverage, records: [] };
    }
  }
  return { match, referee, player };
}
