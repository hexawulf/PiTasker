// Helpers shared by the route modules.
import type { NextFunction, Request, Response } from "express";
import type { HttpError } from "../errors";

type Handler = (req: Request, res: Response) => Promise<unknown>;

/**
 * Wrap an async handler: an error with a 4xx/5xx `status` (or one `toStatus`
 * maps) becomes `{ message }` with that status; anything else is logged under
 * `[tag]` and passed on to the app's error handler (500).
 */
export function wrapWith(tag: string, toStatus?: (e: unknown) => number | undefined) {
  return (fn: Handler) => (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch((e: unknown) => {
      const err = e as HttpError;
      const status = toStatus?.(e) ?? err?.status;
      if (status && status >= 400 && status < 600) return res.status(status).json({ message: err.message });
      console.error(`[${tag}] ${req.method} ${req.path}:`, e);
      next(e);
    });
}
