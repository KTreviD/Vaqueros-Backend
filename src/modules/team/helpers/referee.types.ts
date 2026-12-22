export const roles = {
  center_referee: "Central",
  assistant_referee_1: "Asistente 1",
  assistant_referee_2: "Asistente 2",
  fourth_official: "Cuarto oficial",
} as const;
export type Role = keyof typeof roles;
export interface Assignment {
  id: number;
  role: Role;
  homeId: number;
  awayId: number;
  home: string;
  away: string;
  date: string;
  round: string;
  stadium: string;
  status: string;
  homeGoals: number | null;
  awayGoals: number | null;
  finished: boolean;
  // El índice del club no consulta el timeline; el perfil lo enriquece.
  incidents?: import("./referee-incidents").MatchIncidents;
  discipline?: import("./profile-discipline").FmfMatchDiscipline;
}
export interface Official {
  id: number;
  name: string;
  counts: Record<Role, number>;
  total: number;
}
export interface Coverage {
  clubId: number;
  seasonId: number;
  tournamentId: number;
  updated: string;
  matches: number;
  failed: number;
  unassigned: number;
}
export interface Directory {
  coverage: Coverage;
  referees: Official[];
}
export interface Profile {
  coverage: Coverage;
  referee: Official;
  assignments: Assignment[];
}
