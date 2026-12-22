import { getStandingsHistory } from "./helpers/stadistics";
import { getClubReferee, getReferees } from "./helpers/referee-matches";
import { getHistoryFMF, getTournamentGames } from "./helpers/referee-history";
import { enrichRefereeProfile, cacheMatchLoader, extractRefereeIncidents } from "./helpers/referee-incidents";
import { createProfileDiscipline } from "./helpers/profile-discipline";

const VAQUEROS_TEAM_ID = 14291;

function addPlayerPhotos(players: Player[], squad: SquadPlayer[]): Player[] {
  const squadMap = new Map(squad.map(player => [player.id, player.photo]));

  return players.map(player => ({
    ...player,
    photo: squadMap.get(player.player_id) ?? null,
  }));
}

function addStaffPhotos(
  staff: TechnicalStaff[],
  clubStaff: ClubTechnicalStaff[]
): (TechnicalStaff & {
  photo: string | null;
  age?: number;
  birthdate?: string;
})[] {
  const staffMap = new Map(
    clubStaff.map(person => [
      person.id,
      {
        photo: person.photo,
        age: person.age,
        birthdate: person.birthdate,
      },
    ])
  );

  return staff.map(person => {
    const info = staffMap.get(person.technical_staff_id);

    return {
      ...person,
      photo: info?.photo ?? null,
      age: info?.age,
      birthdate: info?.birthdate,
    };
  });
}

async function getVaquerosMatches(timeoutMs?: number): Promise<Match[]> {
  const apiKey = process.env.LIGA_PREMIER_API_KEY;
  const LA_LIGA_URL = process.env.LA_LIGA_URL;

  if (!apiKey) {
    throw new Error("Falta LIGA_PREMIER_API_KEY");
  }

  const params = new URLSearchParams({
    tournament: "15",
    division: "15",
    season: "77",
    club: String(VAQUEROS_TEAM_ID),
  });

  const response = await fetch(`${LA_LIGA_URL}/matches?${params}`, {
    ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
    headers: {
      "X-API-Key": apiKey,
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    throw new Error(
      `Error obteniendo partidos de Vaqueros: ${response.status}`
    );
  }

  return response.json();
}

async function getMatch(type: MatchType): Promise<MatchLandingResponse | null> {
  const apiKey = process.env.LIGA_PREMIER_API_KEY;
  const LA_LIGA_URL = process.env.LA_LIGA_URL;

  if (!apiKey) {
    throw new Error("Falta LIGA_PREMIER_API_KEY");
  }

  const result = await fetch(
    `${LA_LIGA_URL}/clubs/${VAQUEROS_TEAM_ID}/matches/${type}?tournament=15&division=15&season=77`,
    {
      headers: {
        "X-API-Key": apiKey,
        Accept: "application/json",
      },
    }
  );

  if (!result.ok) {
    throw new Error(`Error Liga Premier: ${result.status}`);
  }

  return result.json();
}

async function getClubs(): Promise<Club[]> {
  const apiKey = process.env.LIGA_PREMIER_API_KEY;
  const LA_LIGA_URL = process.env.LA_LIGA_URL;

  if (!apiKey) {
    throw new Error("Falta LIGA_PREMIER_API_KEY");
  }

  const response = await fetch(`${LA_LIGA_URL}/clubs/?division=15`, {
    headers: {
      "X-API-Key": apiKey,
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    throw new Error(`Error Liga Premier: ${response.status}`);
  }

  return response.json();
}

function normalizeName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]/g, "")
    .toLowerCase();
}

function addClubInfo(team: MatchLandingTeam, clubs: Club[]): MatchLandingClub {
  const club = clubs.find(
    club => normalizeName(club.name) === normalizeName(team.name)
  );

  return {
    ...team,
    id: club?.id ?? (team.code === "VAC" ? VAQUEROS_TEAM_ID : null),
    logo: club?.logo ?? null,
    category: club?.category ?? "",
    subCategory: club?.subCategory ?? "",
  };
}

async function getMatchLineups(
  matchId: number,
  teamId: number,
  substitute: number
): Promise<Player[]> {
  const apiKey = process.env.LIGA_PREMIER_API_KEY;
  const LA_LIGA_URL = process.env.LA_LIGA_URL;

  if (!apiKey) {
    throw new Error("Falta LIGA_PREMIER_API_KEY");
  }

  const params = new URLSearchParams({
    team_id: String(teamId),
    ...(substitute === 1 ? { substitute: String(substitute) } : {}),
  });

  const response = await fetch(
    `${LA_LIGA_URL}/matches/${matchId}/lineups?${params}`,
    {
      headers: {
        "X-API-Key": apiKey,
        Accept: "application/json",
      },
    }
  );

  if (!response.ok) {
    throw new Error(
      `Error obteniendo alineación del equipo ${teamId}: ${response.status}`
    );
  }

  return response.json();
}

async function getMatchTechnicalStaff(
  matchId: number,
  teamId: number
): Promise<TechnicalStaff[]> {
  const apiKey = process.env.LIGA_PREMIER_API_KEY;
  const LA_LIGA_URL = process.env.LA_LIGA_URL;

  if (!apiKey) {
    throw new Error("Falta LIGA_PREMIER_API_KEY");
  }

  const params = new URLSearchParams({
    team_id: String(teamId),
  });

  const response = await fetch(
    `${LA_LIGA_URL}/matches/${matchId}/technical-staff?${params}`,
    {
      headers: {
        "X-API-Key": apiKey,
        Accept: "application/json",
      },
    }
  );

  if (!response.ok) {
    throw new Error(
      `Error obteniendo cuerpo técnico del equipo ${teamId}: ${response.status}`
    );
  }

  return response.json();
}

async function getMatchTimeline(
  matchId: number,
  localTeamId: number,
  awayTeamId: number,
  timeoutMs?: number
): Promise<MatchEvent[]> {
  const apiKey = process.env.LIGA_PREMIER_API_KEY;
  const LA_LIGA_URL = process.env.LA_LIGA_URL;

  if (!apiKey) {
    throw new Error("Falta LIGA_PREMIER_API_KEY");
  }

  const params = new URLSearchParams({
    id_local: String(localTeamId),
    id_visita: String(awayTeamId),
  });

  const response = await fetch(
    `${LA_LIGA_URL}/matches/${matchId}/timeline?${params}`,
    {
      headers: {
        "X-API-Key": apiKey,
        Accept: "application/json",
      },
      ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
    }
  );

  if (!response.ok) {
    throw new Error(
      `Error obteniendo timeline del partido ${matchId}: ${response.status}`
    );
  }

  return response.json();
}


// Usa el mismo endpoint de la página de partidos. Solo designaciones finalizadas.
const loadRefereeTimeline = cacheMatchLoader(
  async ({ matchId, localTeamId, awayTeamId }) => ({
    timeline: await getMatchTimeline(matchId, localTeamId, awayTeamId, 7000),
  })
);

async function getMatchInfo(matchId: number, timeoutMs?: number): Promise<MatchInfo> {
  const apiKey = process.env.LIGA_PREMIER_API_KEY;
  const LA_LIGA_URL = process.env.LA_LIGA_URL;

  if (!apiKey) {
    throw new Error("Falta LIGA_PREMIER_API_KEY");
  }

  const response = await fetch(`${LA_LIGA_URL}/matches/${matchId}`, {
    ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
    headers: {
      "X-API-Key": apiKey,
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    throw new Error(
      `Error obteniendo información del partido ${matchId}: ${response.status}`
    );
  }

  return response.json();
}

async function getTeamSquad(teamId: number): Promise<SquadPlayer[]> {
  const apiKey = process.env.LIGA_PREMIER_API_KEY;
  const LA_LIGA_URL = process.env.LA_LIGA_URL;

  if (!apiKey) {
    throw new Error("Falta LIGA_PREMIER_API_KEY");
  }

  const params = new URLSearchParams({
    tournament: "1",
    division: "15",
    season: "77",
    club_id: String(teamId),
  });

  const response = await fetch(
    `${LA_LIGA_URL}/clubs/${teamId}/squad?${params}`,
    {
      headers: {
        "X-API-Key": apiKey,
        Accept: "application/json",
      },
    }
  );

  if (!response.ok) {
    throw new Error(
      `Error obteniendo plantilla del equipo ${teamId}: ${response.status}`
    );
  }

  return response.json();
}

async function getClubTechnicalStaff(
  teamId: number
): Promise<ClubTechnicalStaff[]> {
  const apiKey = process.env.LIGA_PREMIER_API_KEY;
  const LA_LIGA_URL = process.env.LA_LIGA_URL;

  if (!apiKey) {
    throw new Error("Falta LIGA_PREMIER_API_KEY");
  }

  const params = new URLSearchParams({
    tournament: "1",
    division: "15",
    season: "77",
    club_id: String(teamId),
  });

  const response = await fetch(
    `${LA_LIGA_URL}/clubs/${teamId}/technical-staff?${params}`,
    {
      headers: {
        "X-API-Key": apiKey,
        Accept: "application/json",
      },
    }
  );

  if (!response.ok) {
    throw new Error(
      `Error obteniendo cuerpo técnico del equipo ${teamId}: ${response.status}`
    );
  }

  return response.json();
}

const SIID_URL = "https://wstdp.ligamx.net/api_siid-v1/srvslct23";

export interface SiidInfo {
  [campo: string]: unknown;
  idJugador?: string;
  nombreJugador?: string;
  idClub?: string;
  nombreClub?: string;
  posicion?: string;
  urlFoto?: string;
  Edad?: string;
  nacionalidad?: string;
  lugarDeNacimiento?: string;
  diaNacimiento?: string;
  mesNacimiento?: string;
  anioNacimiento?: string;
  peso?: string;
  estatura?: string;
  numero?: string;
  torneosContratado?: string;
  PartidoDebut?: string;
  PartidoDebutAscenso?: string;
  PartidoDebutCopa?: string;
  PartidoDebutLFMX?: string;
}

export interface SiidTournament {
  [campo: string]: unknown;
  Fase?: string;
  Division?: string;
  Torneo?: string;
  Temporada?: string;
  DSC_Club?: string;
  IMC_Club?: string;
  LNK_IDDivision?: string;
  WS_JJ?: string;
  WS_MJ?: string;
  WS_JT?: string;
  WS_G?: string;
  WS_AG?: string;
  WS_TA?: string;
  WS_TR?: string;
  WS_PD?: string;
  WS_PG?: string;
  WS_PE?: string;
  WS_PP?: string;
}

export interface SiidProfile {
  info: SiidInfo;
  regularSeason: SiidTournament[];
  playoffs: SiidTournament[];
}

async function getSiidRows<T extends object>(
  params: Record<string, string>
): Promise<T[]> {
  const url = new URL(SIID_URL);
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(12000),
  });

  if (!response.ok) {
    throw new Error(`SIID ${params.psWidget}: HTTP ${response.status}`);
  }

  const data = (await response.json()) as { DatosJSON?: unknown } | null;
  const rows = data?.DatosJSON;
  if (
    !Array.isArray(rows) ||
    rows.some(row => !row || typeof row !== "object" || Array.isArray(row))
  ) {
    throw new Error(`Respuesta inesperada de SIID en ${params.psWidget}`);
  }
  return rows as T[];
}

async function getSiidProfile(
  id: number,
  role: "player" | "staff"
): Promise<SiidProfile | null> {
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error("El ID debe ser un entero positivo");
  }

  const player = role === "player";
  const [info] = await getSiidRows<SiidInfo>({
    psWidget: "PRTL_Afiliado",
    psNmbrNodo: player ? "jugadores" : "cuerpoTecnico",
    psNmbrSubNodo: player ? "jugador" : "cuerpoTecnico",
    [player ? "objidJugador" : "objIdJugador"]: String(id),
  });
  if (!info) return null;

  function getHistory(phase: 0 | 1) {
    return getSiidRows<SiidTournament>({
      psWidget: player ? "PRTL_HstrTrnsJgdr_LTDP" : "PRTL_HstrTrnsCrpoTcnc",
      psNmbrNodo: "torneosJugados",
      psNmbrSubNodo: "torneoJugado",
      [player ? "objidJugador" : "objidCuerpoTecnico"]: String(id),
      r: "2",
      objFase: String(phase),
      objIDDivision: "15",
    });
  }

  // Conservamos la trayectoria en otras divisiones además de Liga Premier.
  const [regularSeason, playoffs] = await Promise.all([
    getHistory(1),
    getHistory(0),
  ]);
  return { info, regularSeason, playoffs };
}

const discipline = createProfileDiscipline({
  calendar: () => getVaquerosMatches(10000),
  timeline: loadRefereeTimeline,
  detail: id => getMatchInfo(id, 7000),
});

export async function getPlayerInfo(playerId: number) {
  const profile = await getSiidProfile(playerId, "player");
  if (!profile) return null;
  return { ...profile, discipline: await discipline.player(playerId) };
}

export function getTechnicalStaffInfo(staffId: number) {
  return getSiidProfile(staffId, "staff");
}

async function loadReferee(id: number) {
  const [profileResult, localResult] = await Promise.allSettled([
    getSiidRows<SiidInfo>({
      psWidget: "PRTL_Afiliado",
      psNmbrNodo: "jugadores",
      psNmbrSubNodo: "jugador",
      objidJugador: String(id),
    }),
    getClubReferee(id),
  ]);
  const local = localResult.status === "fulfilled" ? localResult.value : null;
  const raw =
    profileResult.status === "fulfilled"
      ? profileResult.value.find(r => Number(r.idJugador) === id)
      : undefined;
  const isOfficial =
    raw &&
    (String(raw.categoriaArbitro ?? "").trim() ||
      /árbitr|arbitr|asistente|cuarto oficial/i.test(raw.posicion ?? ""));
  if (!local && !isOfficial) {
    if (
      profileResult.status === "rejected" ||
      localResult.status === "rejected"
    )
      throw Error("Ficha no verificable");
    return null;
  }
  const source = isOfficial ? raw : undefined;
  const {
    rows: history,
    url: _sourceUrl,
    ...historySource
  } = await getHistoryFMF(String(source?.idNui ?? "").trim(), id);
  const photo = source?.urlFoto?.startsWith("https://") ? source.urlFoto : null;
  const name = source?.nombreJugador || local?.referee.name || "Árbitro";
  const info = source
    ? {
        idJugador: String(id),
        nombreJugador: name,
        posicion: source.posicion,
        categoriaArbitro: source.categoriaArbitro,
        nacionalidad: source.nacionalidad,
        lugarDeNacimiento: source.lugarDeNacimiento,
        Edad: source.Edad,
        diaNacimiento: source.diaNacimiento,
        mesNacimiento: source.mesNacimiento,
        anioNacimiento: source.anioNacimiento,
        peso: source.peso,
        estatura: source.estatura,
        modalidad: source.modalidad,
        urlFoto: photo,
      }
    : null;
  const totals = history
    ? history.reduce(
        (a, r) => ({
          TP: a.TP + r.TP,
          PAC: a.PAC + r.PAC,
          PAA1: a.PAA1 + r.PAA1,
          PAA2: a.PAA2 + r.PAA2,
          PCA: a.PCA + r.PCA,
          TA: a.TA + r.TA,
          TACT: a.TACT + r.TACT,
          TR: a.TR + r.TR,
          TRCT: a.TRCT + r.TRCT,
        }),
        {
          TP: 0,
          PAC: 0,
          PAA1: 0,
          PAA2: 0,
          PCA: 0,
          TA: 0,
          TACT: 0,
          TR: 0,
          TRCT: 0,
        }
      )
    : null;
  return {
    info,
    history,
    historySource,
    // El NUI sólo se utiliza internamente para consultar la FMF.
    _nui: String(source?.idNui ?? "").trim(),
    totals,
    referee: {
      id,
      name,
      photo,
      total: local?.referee.total ?? 0,
      counts: local?.referee.counts ?? {
        center_referee: 0,
        assistant_referee_1: 0,
        assistant_referee_2: 0,
        fourth_official: 0,
      },
    },
    assignments: local?.assignments ?? [],
    clubStatus:
      localResult.status === "rejected"
        ? "unavailable"
        : local
          ? "available"
          : "no_assignments",
    coverage: local?.coverage ?? {
      clubId: VAQUEROS_TEAM_ID,
      seasonId: 77,
      tournamentId: 15,
      matches: 0,
      failed: 0,
      unassigned: 0,
      updated: new Date().toISOString(),
    },
  };
}

const refereeCache = new Map<
  number,
  { expires: number; request: ReturnType<typeof loadReferee> }
>();
function cachedReferee(id: number) {
  if (!Number.isSafeInteger(id) || id <= 0) throw Error("ID inválido");
  const hit = refereeCache.get(id);
  if (hit && hit.expires > Date.now()) return hit.request;
  if (refereeCache.size >= 500)
    refereeCache.delete(refereeCache.keys().next().value!);
  const request = loadReferee(id).catch(error => {
    refereeCache.delete(id);
    throw error;
  });
  refereeCache.set(id, { expires: Date.now() + 300000, request });
  return request;
}

export async function getRefereeInfo(id: number) {
  const result = await cachedReferee(id);
  if (!result) return null;
  const { _nui, ...profile } = result;
  const enriched = await enrichRefereeProfile(profile, loadRefereeTimeline, { concurrency: 3 });
  return { ...enriched, assignments: await discipline.referee(enriched.assignments) };
}

export class TeamService {
  public getPlayerInfo(playerId: number) {
    return getPlayerInfo(playerId);
  }

  public getTechnicalStaffInfo(staffId: number) {
    return getTechnicalStaffInfo(staffId);
  }

  public async getVaquerosMatches() {
    try {
      const matches = await getVaquerosMatches();

      return matches;
    } catch (error) {
      console.error("Error al obtener los partidos de Vaqueros:", error);
    }
  }

  public async getMatchesLanding() {
    try {
      const [nextMatch, lastMatch, clubs] = await Promise.all([
        getMatch("next"),
        getMatch("last"),
        getClubs(),
      ]);

      const enrichMatch = (match: MatchLandingResponse | null) => {
        if (!match) return null;

        return {
          ...match,
          home: addClubInfo(match.home, clubs),
          away: addClubInfo(match.away, clubs),
        };
      };

      return {
        next: enrichMatch(nextMatch),
        last: enrichMatch(lastMatch),
      };
    } catch (error) {
      console.error("Error al obtener los partidos de Vaqueros:", error);
      throw error;
    }
  }

  public async getMatchData(
    matchId: number,
    localTeamId: number,
    awayTeamId: number
  ) {
    try {
      // El detalle oficial determina los clubes; permite abrir /partidos/:id
      // directamente y evita consultar alineaciones de otro equipo por error.
      const match = await getMatchInfo(matchId);
      localTeamId = Number(match.home_team_id);
      awayTeamId = Number(match.away_team_id);
      if (Number(match.id) !== matchId ||
          !Number.isSafeInteger(localTeamId) || localTeamId <= 0 ||
          !Number.isSafeInteger(awayTeamId) || awayTeamId <= 0 ||
          localTeamId === awayTeamId) throw new Error("Identidad del partido no válida");
      const [
        startingLocal,
        startingAway,
        substitutesLocal,
        substitutesAway,
        staffLocal,
        staffAway,
        timeline,
        localSquad,
        awaySquad,
        localClubStaff,
        awayClubStaff,
      ] = await Promise.all([
        getMatchLineups(matchId, localTeamId, 0),
        getMatchLineups(matchId, awayTeamId, 0),
        getMatchLineups(matchId, localTeamId, 1),
        getMatchLineups(matchId, awayTeamId, 1),
        getMatchTechnicalStaff(matchId, localTeamId),
        getMatchTechnicalStaff(matchId, awayTeamId),
        getMatchTimeline(matchId, localTeamId, awayTeamId),
        getTeamSquad(localTeamId),
        getTeamSquad(awayTeamId),
        getClubTechnicalStaff(localTeamId),
        getClubTechnicalStaff(awayTeamId),
      ]);

      // Mismo adaptador y caché que los perfiles de jugadores y árbitros.
      // No consulta /suspendidos. Un fallo FMF no invalida el partido.
      let matchDiscipline: Awaited<ReturnType<typeof discipline.match>> | null = null;
      if (localTeamId === VAQUEROS_TEAM_ID || awayTeamId === VAQUEROS_TEAM_ID) {
        const context = {
          id: matchId, homeId: localTeamId, awayId: awayTeamId,
          home: match.home_team, away: match.away_team,
          round: match.matchday_name, date: match.match_date,
          finished: String(match.match_status ?? "").trim().toLowerCase() === "finalizado",
        };
        try {
          matchDiscipline = await discipline.match(
            context, extractRefereeIncidents({ timeline }, context)
          );
        } catch (error) {
          console.warn("Disciplina FMF no disponible para el partido", matchId, error);
        }
      }

      const disciplineStatus = {
        version: "4.1",
        state: matchDiscipline ? "received" : localTeamId === VAQUEROS_TEAM_ID || awayTeamId === VAQUEROS_TEAM_ID ? "unavailable" : "outside_scope",
        diagnostic: matchDiscipline?.diagnostic ?? null,
        local: matchDiscipline ? (matchDiscipline.vaqueros.clubId === localTeamId ? matchDiscipline.vaqueros.status : matchDiscipline.rival.status) : null,
        visitor: matchDiscipline ? (matchDiscipline.vaqueros.clubId === awayTeamId ? matchDiscipline.vaqueros.status : matchDiscipline.rival.status) : null,
      };
      console.info("[MATCH FMF]", matchId, disciplineStatus,
        "registros:", matchDiscipline ? matchDiscipline.vaqueros.records.length + matchDiscipline.rival.records.length : null);

      return {
        // Compatibilidad con transformResponse antiguos que solo conservan
        // los objetos match, home, away y timeline. No son registros adicionales.
        match: { ...match, discipline: matchDiscipline, disciplineStatus },
        home: {
          id: localTeamId,
          starters: addPlayerPhotos(startingLocal, localSquad),
          substitutes: addPlayerPhotos(substitutesLocal, localSquad),
          staff: addStaffPhotos(staffLocal, localClubStaff),
        },
        away: {
          id: awayTeamId,
          starters: addPlayerPhotos(startingAway, awaySquad),
          substitutes: addPlayerPhotos(substitutesAway, awaySquad),
          staff: addStaffPhotos(staffAway, awayClubStaff),
        },
        timeline,
        discipline: matchDiscipline,
        disciplineStatus,
      };
    } catch (error) {
      console.error("Error al obtener los partidos de Vaqueros:", error);
      throw error;
    }
  }

  public async getSquad() {
    try {
      const [players, technicalStaff] = await Promise.all([
        getTeamSquad(VAQUEROS_TEAM_ID),
        getClubTechnicalStaff(VAQUEROS_TEAM_ID),
      ]);

      return {
        players,
        technicalStaff,
      };
    } catch (error) {
      console.error("Error al obtener plantilla de Vaqueros:", error);
      throw error;
    }
  }

  public async getHistoricalStandings() {
    try {
      return await getStandingsHistory();
    } catch (error) {
      console.error("Error al obtener el historial de posiciones:", error);

      throw error;
    }
  }

  public async getRefereeMatches(
    id: number,
    season: number,
    tournament: number,
    division: number
  ) {
    const profile = await cachedReferee(id);
    if (!profile) return null;
    if (!profile.history) throw Error("Historial no disponible");
    const row = profile.history.find(
      t =>
        t.idTemporada === season &&
        t.idTorneo === tournament &&
        t.idDivision === division
    );
    if (!row) return null;
    const matches = await getTournamentGames(
      profile._nui,
      season,
      tournament,
      division
    );
    return {
      tournament: row,
      matches,
      expected: row.TP,
      complete: matches.length === row.TP,
    };
  }
  public getReferees() {
    return getReferees();
  }
  public async getRefereeInfo(id: number) {
    return getRefereeInfo(id);
  }
}
