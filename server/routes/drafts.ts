// Builder drafts (4.0). The only write surface the release adds: the Builder
// autosaves its document per node × owner. It never touches a crontab — a
// draft is rendered to text and downloaded/copied by the operator (B3), or
// thrown away.
import express from "express";
import { DRAFT_NODE_RE, DRAFT_OWNERS, draftPutSchema } from "@shared/schema";
import { isAuthenticated } from "../middleware/authMiddleware";
import { storage } from "../storage";
import { wrapWith } from "./http";

const router = express.Router();
router.use(isAuthenticated);
// The body is parsed here, behind the auth check: 2000 rows x 4000 chars of
// JSON-escaped text (app.ts skips its 1mb parser for this router).
router.use(express.json({ limit: "20mb" }));

const wrap = wrapWith("drafts");

const validTarget = (node: string, owner: string): boolean =>
  DRAFT_NODE_RE.test(node) && (DRAFT_OWNERS as readonly string[]).includes(owner);

router.get(
  "/:node/:owner",
  wrap(async (req, res) => {
    const node = String(req.params.node);
    const owner = String(req.params.owner);
    if (!validTarget(node, owner)) return res.status(404).json({ error: "unknown node/owner" });
    const draft = await storage.getDraft(node, owner);
    if (!draft) return res.status(404).json({ error: "no draft" });
    res.json({ node: draft.node, owner: draft.owner, baseHash: draft.baseHash, doc: draft.doc, updatedAt: draft.updatedAt });
  }),
);

router.put(
  "/:node/:owner",
  wrap(async (req, res) => {
    const node = String(req.params.node);
    const owner = String(req.params.owner);
    if (!validTarget(node, owner)) return res.status(404).json({ error: "unknown node/owner" });
    const parsed = draftPutSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid draft", issues: parsed.error.issues });
    const draft = await storage.saveDraft(node, owner, parsed.data.baseHash, parsed.data.doc);
    res.json({ node: draft.node, owner: draft.owner, baseHash: draft.baseHash, updatedAt: draft.updatedAt });
  }),
);

router.delete(
  "/:node/:owner",
  wrap(async (req, res) => {
    const node = String(req.params.node);
    const owner = String(req.params.owner);
    if (!validTarget(node, owner)) return res.status(404).json({ error: "unknown node/owner" });
    const deleted = await storage.deleteDraft(node, owner);
    res.status(deleted ? 200 : 404).json({ deleted });
  }),
);

export default router;
