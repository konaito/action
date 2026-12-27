// 01.access の後ろに置く。古い道でも、Access の検査と別のサイトからの要求の検査を先に通す
import { defineMiddleware } from "void";
import { movedLink } from "../lib/legacy-names";

export default defineMiddleware(async (c, next) => {
  const to = movedLink(c.req.raw);
  return to === null ? next() : c.redirect(to, 302);
});
