import { Router, type IRouter, type RequestHandler } from "express";
import { requireAdminRole, requireSameOrigin, getAdminActor, getAdminSessionFromLocals } from "../services/adminWalletAuth";
import { getGroupCallerByProfileId } from "../services/callerGroupService";
import { platformIdentity } from "../services/callerWalletEvidence";
import { scannyAccess } from "../services/scannyAccess";

const router: IRouter = Router();
const path = "/admin/callers/:id/access";
const handle: RequestHandler = async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647) {
    res.status(400).json({ error: "Invalid profile ID" });
    return;
  }
  const caller = await getGroupCallerByProfileId(id);
  if (!caller || !platformIdentity(caller.discordUserId)) {
    res.status(404).json({ error: "No platform account found" });
    return;
  }
  const account = { sender: caller.discordUserId };
  if (req.method !== "POST") {
    res.json(await scannyAccess(account));
    return;
  }
  const actor = getAdminActor(getAdminSessionFromLocals(res));
  if (!actor) {
    res.status(403).json({ error: "Team account required" });
    return;
  }
  const { action, reason } = req.body ?? {};
  if ((action !== "ban" && action !== "unban") || typeof reason !== "string" ||
      reason.trim().length < 3 || reason.trim().length > 500) {
    res.status(400).json({ error: "Choose ban or unban and provide a reason (3–500 characters)." });
    return;
  }
  res.json(await scannyAccess(account, { banned: action === "ban", actor, reason: reason.trim() }));
};
router.get(path, requireAdminRole("team"), handle);
router.post(path, requireSameOrigin, requireAdminRole("team"), handle);
export default router;
