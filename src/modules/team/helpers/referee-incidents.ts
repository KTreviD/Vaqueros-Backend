/**
 * Adaptador para el timeline YA normalizado del servicio de partidos
 * (el que consume useGetMatchDataQuery). No llama endpoints nuevos.
 */

export type IncidentKind =
  | "yellow_card" | "red_card" | "second_yellow_card"
  | "penalty_awarded" | "penalty_goal" | "foul" | "offside" | "other";

export type DisciplineReason =
  | "reckless_entry_kick" | "strike" | "excessive_force"
  | "stop_attack" | "provocation" | "holding" | "verbal"
  | "dogso" | "repeat_offenses" | "incident_reference" | "other" | "missing";

export type PenaltyEvidence = "converted_regular_time" | "award_mentioned" | "award_event";

export interface RefereeIncident {
  id: string;
  kind: IncidentKind;
  sourceType: string;
  minute: number | null;
  extraTime: number | null;
  teamId: number | null;
  teamName: string | null;
  person: string | null;
  description: string | null;
  officialId: number | null;
  reason: DisciplineReason | null;
  penaltyEvidence: PenaltyEvidence | null;
}

export interface MatchIncidents {
  status: "available" | "partial" | "unavailable" | "pending";
  events: RefereeIncident[];
  source: "match-timeline";
  unmappedTypes: string[];
  analysisVersion: 2;
}

export interface AssignmentLike {
  id: number;
  homeId: number;
  awayId: number;
  home: string;
  away: string;
  finished: boolean;
}

export interface MatchArgs {
  matchId: number;
  localTeamId: number;
  awayTeamId: number;
}

export type MatchLoader = (args: MatchArgs) => Promise<unknown>;

// yellow_card y red_card: confirmados por el frontend original de partidos.
// Se reconocen los tipos explícitos. Solo los goles con descripción exacta
// "Penal Tiempo Regular" se conservan como goles de penal; no se incluyen tandas.
const kinds: Record<string, IncidentKind> = {
  yellow_card: "yellow_card",
  red_card: "red_card",
  second_yellow_card: "second_yellow_card",
  penalty_awarded: "penalty_awarded",
  foul: "foul",
  offside: "offside",
};

type Row = Record<string, unknown>;

function object(value: unknown): Row | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Row
    : null;
}

function string(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function nonnegative(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !/^\d+$/.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function empty(status: MatchIncidents["status"]): MatchIncidents {
  return { status, events: [], source: "match-timeline", unmappedTypes: [], analysisVersion: 2 };
}

/** Normalización de variantes ortográficas, sin alterar el texto original. */
export function normalizeDescription(value: string | null | undefined): string {
  return (value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Categorías analíticas propias, no códigos oficiales de la FMF. */
export function classifyDisciplineReason(description: string | null | undefined): DisciplineReason {
  const d = normalizeDescription(description);
  if (!d || d === "sin descripcion") return "missing";
  if (/\bver incidente\s+\d+\b/.test(d)) return "incident_reference";
  if (d.includes("ocasion manifiesta de gol")) return "dogso";
  if (d.includes("fuerza excesiva")) return "excessive_force";
  if (d.includes("evitando un ataque") || d.includes("evitar un ataque")) return "stop_attack";
  if (d.includes("provocacion") || /\bprovocar\b/.test(d)) return "provocation";
  if (/\bsujetar\b/.test(d)) return "holding";
  if (d === "con palabras") return "verbal";
  if (d.includes("infringir reiteradamente")) return "repeat_offenses";
  if (/\b(golpe|golpear)\b/.test(d) && d.includes("temeraria")) return "strike";
  if (/\b(entrada|patada)\b/.test(d) && d.includes("temeraria")) return "reckless_entry_kick";
  return "other";
}

function isCardKind(kind: IncidentKind): boolean {
  return kind === "yellow_card" || kind === "red_card" || kind === "second_yellow_card";
}

/** La tarjeta y el gol pueden describir el mismo penal. No se fusionan ni se suman. */
function getPenaltyEvidence(kind: IncidentKind, description: string | null): PenaltyEvidence | null {
  if (kind === "penalty_goal") return "converted_regular_time";
  if (kind === "penalty_awarded") return "award_event";
  if (isCardKind(kind) && /\b(?:el )?arbitro senala (?:un )?tiro penal\b/.test(normalizeDescription(description))) return "award_mentioned";
  return null;
}

/**
 * Por ahora la fuente observada identifica equipo y jugador, NO al oficial
 * responsable. El callback es opcional y debe usarse únicamente cuando
 * hayas verificado un identificador explícito del oficial en el evento.
 */
export type OfficialResolver = (event: Readonly<Row>) => number | null;

export function extractRefereeIncidents(
  matchData: unknown,
  assignment: AssignmentLike,
  officialResolver?: OfficialResolver
): MatchIncidents {
  const data = object(matchData);
  if (!data || !Array.isArray(data.timeline)) return empty("unavailable");

  const events: RefereeIncident[] = [];
  const seen = new Set<string>();
  const unmappedTypes = new Set<string>();
  let malformed = false;

  for (const [index, raw] of data.timeline.entries()) {
    const row = object(raw);
    if (!row) {
      malformed = true;
      continue;
    }
    const sourceType = string(row.type);
    if (!sourceType) {
      malformed = true;
      continue;
    }
    const normalized = sourceType.toLowerCase().trim();
    const description = string(row.description);
    // Solo goles de penal con la descripción verificada en el catálogo real.
    const kind: IncidentKind | null = normalized === "goal" && normalizeDescription(description) === "penal tiempo regular"
      ? "penalty_goal"
      : Object.prototype.hasOwnProperty.call(kinds, normalized)
        ? kinds[normalized]
        : null;
    if (!kind) {
      if (normalized !== "goal" && normalized !== "substitution") unmappedTypes.add(sourceType);
      continue;
    }

    const team = string(row.team);
    const home = team === "local";
    const away = team === "visita" || team === "visitante" || team === "away";
    const providerId = typeof row.id === "number" || typeof row.id === "string"
      ? String(row.id) : null;
    const id = providerId !== null
      ? `${assignment.id}:${providerId}:${kind}`
      : `${assignment.id}:row-${index}`;
    if (seen.has(id)) continue;
    seen.add(id);

    const officialId = officialResolver ? nonnegative(officialResolver(row)) : null;
    events.push({
      id,
      kind,
      sourceType,
      minute: nonnegative(row.minute),
      extraTime: nonnegative(row.extraTime),
      teamId: home ? assignment.homeId : away ? assignment.awayId : null,
      teamName: home ? assignment.home : away ? assignment.away : null,
      person: string(row.playerName),
      description,
      reason: isCardKind(kind) ? classifyDisciplineReason(description) : null,
      penaltyEvidence: getPenaltyEvidence(kind, description),
      officialId: officialId && officialId > 0 ? officialId : null,
    });
  }
  events.sort((a, b) =>
    (a.minute ?? Infinity) - (b.minute ?? Infinity) ||
    (a.extraTime ?? 0) - (b.extraTime ?? 0)
  );
  return {
    ...empty(malformed ? "partial" : "available"),
    events,
    unmappedTypes: [...unmappedTypes].sort(),
  };
}

/** Enriquecimiento paralelo limitado. Un fallo no rompe el perfil completo. */
export async function attachRefereeIncidents<T extends AssignmentLike>(
  assignments: readonly T[],
  loadMatch: MatchLoader,
  options: { concurrency?: number; officialResolver?: OfficialResolver } = {},
): Promise<Array<T & { incidents: MatchIncidents }>> {
  const requested = options.concurrency ?? 3;
  const concurrency = Number.isFinite(requested)
    ? Math.max(1, Math.min(6, Math.trunc(requested)))
    : 3;

  const result = assignments.map(assignment => ({
    ...assignment,
    incidents: empty(assignment.finished ? "unavailable" : "pending"),
  }));
  const groups = new Map<string, number[]>();
  assignments.forEach((assignment, index) => {
    if (!assignment.finished) return;
    const key = `${assignment.id}:${assignment.homeId}:${assignment.awayId}`;
    const indices = groups.get(key) ?? [];
    indices.push(index);
    groups.set(key, indices);
  });

  const jobs = [...groups.values()];
  let cursor = 0;
  async function worker() {
    while (cursor < jobs.length) {
      const indices = jobs[cursor++];
      const assignment = assignments[indices[0]];
      let incidents: MatchIncidents;
      try {
        const data = await loadMatch({
          matchId: assignment.id,
          localTeamId: assignment.homeId,
          awayTeamId: assignment.awayId,
        });
        incidents = extractRefereeIncidents(data, assignment, options.officialResolver);
      } catch {
        incidents = empty("unavailable");
      }
      for (const index of indices) {
        result[index].incidents = incidents;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
  return result;
}

export async function enrichRefereeProfile<P extends { assignments: readonly AssignmentLike[] }>(
  profile: P, loadMatch: MatchLoader, options?: Parameters<typeof attachRefereeIncidents>[2]
) {
  const assignments = await attachRefereeIncidents<P["assignments"][number]>(profile.assignments, loadMatch, options);
  return { ...profile, assignments };
}

/** Caché compartida por partido finalizado; no conserva errores. */
export function cacheMatchLoader(load: MatchLoader): MatchLoader {
  const cache = new Map<string, { expires: number; request: Promise<unknown> }>();
  return async args => {
    const key = `${args.matchId}:${args.localTeamId}:${args.awayTeamId}`;
    const previous = cache.get(key);
    if (previous && previous.expires > Date.now()) return previous.request;
    if (cache.size >= 300) cache.delete(cache.keys().next().value!);
    const entry = { expires: Infinity, request: Promise.resolve() as Promise<unknown> };
    entry.request = Promise.resolve().then(() => load(args)).then(data => {
      const timeline = object(data)?.timeline;
      if (!Array.isArray(timeline)) {
        if (cache.get(key) === entry) cache.delete(key);
      } else {
        entry.expires = Date.now() + (timeline.length ? 21600000 : 300000);
      }
      return data;
    }).catch(error => {
      if (cache.get(key) === entry) cache.delete(key);
      throw error;
    });
    cache.set(key, entry);
    return entry.request;
  };
}
