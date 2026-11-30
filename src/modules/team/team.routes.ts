import { Router } from "express";
import { teamController } from "./team.module";

const teamRoutes = Router();

teamRoutes.get("/matches/matchesLanding", teamController.getMatchesLanding);
teamRoutes.get("/matches", teamController.getAllMatches);
teamRoutes.get("/matches/:id", teamController.getMatchData);

export default teamRoutes;
